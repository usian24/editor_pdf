use crate::pdf_engine::text_reflow::ensure_clean_overlay_stream;
use crate::pdf_engine::types::{
    AnnotationDto, InkStrokeRequest, InsertImageFileRequest, InsertImageRequest,
    MarkupAnnotationRequest, NormalizedRect, PageImageDto, PdfError, RectPt, ShapeRequest,
    StickyNoteRequest, UpdateImageTransformRequest,
};
use image::DynamicImage;
use pdfium_render::prelude::*;

fn strip_white_and_checkerboard_bg(rgba: &mut image::RgbaImage) {
    let w = rgba.width() as usize;
    let h = rgba.height() as usize;
    if w == 0 || h == 0 {
        return;
    }

    let is_pure_white = |p: &[u8]| p[0] >= 232 && p[1] >= 232 && p[2] >= 232;
    let is_neutral_bg = |p: &[u8]| -> bool {
        let max_c = p[0].max(p[1]).max(p[2]);
        let min_c = p[0].min(p[1]).min(p[2]);
        min_c >= 176 && (max_c - min_c) <= 18
    };

    let mut border_gray = 0usize;
    let mut border_white = 0usize;
    let raw = rgba.as_raw();
    for x in 0..w {
        for y in [0usize, h.saturating_sub(1)] {
            let off = (y * w + x) * 4;
            let p = &raw[off..off + 4];
            if is_pure_white(p) {
                border_white += 1;
            } else if is_neutral_bg(p) {
                border_gray += 1;
            }
        }
    }
    let has_checkerboard = border_gray >= 4 && border_white >= 4;

    if has_checkerboard {
        for px in rgba.pixels_mut() {
            if is_neutral_bg(&px.0) {
                px.0[3] = 0;
            }
        }
        return;
    }

    let mut visited = vec![false; w * h];
    let mut queue = std::collections::VecDeque::new();
    for x in 0..w {
        for y in [0usize, h - 1] {
            let idx = y * w + x;
            if !visited[idx] {
                visited[idx] = true;
                queue.push_back((x, y));
            }
        }
    }
    for y in 0..h {
        for x in [0usize, w - 1] {
            let idx = y * w + x;
            if !visited[idx] {
                visited[idx] = true;
                queue.push_back((x, y));
            }
        }
    }

    while let Some((cx, cy)) = queue.pop_front() {
        let px = rgba.get_pixel_mut(cx as u32, cy as u32);
        if px.0[3] == 0 || is_neutral_bg(&px.0) {
            px.0[3] = 0;
            let neighbors = [
                (cx.wrapping_sub(1), cy, cx > 0),
                (cx + 1, cy, cx + 1 < w),
                (cx, cy.wrapping_sub(1), cy > 0),
                (cx, cy + 1, cy + 1 < h),
            ];
            for (nx, ny, valid) in neighbors {
                if valid {
                    let nidx = ny * w + nx;
                    if !visited[nidx] {
                        visited[nidx] = true;
                        queue.push_back((nx, ny));
                    }
                }
            }
        }
    }

    for px in rgba.pixels_mut() {
        if is_pure_white(&px.0) {
            px.0[3] = 0;
        }
    }
}

fn parse_color_with_alpha(hex: &str, alpha: u8) -> PdfColor {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() >= 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&clean[0..2], 16),
            u8::from_str_radix(&clean[2..4], 16),
            u8::from_str_radix(&clean[4..6], 16),
        ) {
            return PdfColor::new(r, g, b, alpha);
        }
    }
    PdfColor::new(250, 204, 21, alpha)
}

fn color_to_hex(c: PdfColor) -> String {
    format!("#{:02x}{:02x}{:02x}", c.red(), c.green(), c.blue())
}

fn annot_type_label(t: PdfPageAnnotationType) -> &'static str {
    match t {
        PdfPageAnnotationType::Highlight => "highlight",
        PdfPageAnnotationType::Underline => "underline",
        PdfPageAnnotationType::Strikeout => "strikeout",
        PdfPageAnnotationType::Ink => "ink",
        PdfPageAnnotationType::Square => "square",
        PdfPageAnnotationType::Circle => "circle",
        PdfPageAnnotationType::Text => "text",
        PdfPageAnnotationType::FreeText => "free_text",
        PdfPageAnnotationType::Stamp => "stamp",
        _ => "other",
    }
}

pub fn list_annotations_on_page(page: &PdfPage<'_>) -> Vec<AnnotationDto> {
    let pw = page.width().value.max(1.0);
    let ph = page.height().value.max(1.0);
    let mut out = Vec::new();

    for (idx, annot) in page.annotations().iter().enumerate() {
        let Ok(rect) = annot.bounds() else {
            continue;
        };

        // Note: pdfium-render 0.8.37's `annot.fill_color()` / `annot.stroke_color()`
        // cast `FPDF_ANNOTATION` to `FPDF_PAGEOBJECT` on fallback and segfault when `/IC`
        // or `/C` isn't returned by `FPDFAnnot_GetColor`. Reading from embedded
        // `PdfPageObject`s first (or type defaults) avoids that upstream UB completely.
        let obj_color = annot
            .objects()
            .iter()
            .next()
            .and_then(|obj| obj.stroke_color().ok().or_else(|| obj.fill_color().ok()));

        let default_hex = match annot.annotation_type() {
            PdfPageAnnotationType::Text => "#f59e0b",
            PdfPageAnnotationType::Ink => "#ef4444",
            PdfPageAnnotationType::Underline | PdfPageAnnotationType::Strikeout => "#ef4444",
            _ => "#facc15",
        };
        let color_hex = obj_color.map(color_to_hex).unwrap_or_else(|| default_hex.to_string());
        let contents = annot.contents().unwrap_or_default();

        let left = rect.left().value;
        let right = rect.right().value;
        let top = rect.top().value;
        let bottom = rect.bottom().value;

        out.push(AnnotationDto {
            index: idx as u32,
            kind: annot_type_label(annot.annotation_type()).to_string(),
            norm_bounds: NormalizedRect {
                left: (left / pw).clamp(0.0, 1.0),
                right: (right / pw).clamp(0.0, 1.0),
                top: (1.0 - (top / ph)).clamp(0.0, 1.0),
                bottom: (1.0 - (bottom / ph)).clamp(0.0, 1.0),
            },
            bounds_pt: RectPt {
                left,
                top,
                right,
                bottom,
            },
            contents,
            color_hex,
        });
    }

    out
}

pub fn add_markup_annotation_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &MarkupAnnotationRequest,
) -> Result<(), PdfError> {
    if req.rects_pt.is_empty() {
        return Ok(());
    }
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let mut min_l = f32::MAX;
    let mut min_b = f32::MAX;
    let mut max_r = f32::MIN;
    let mut max_t = f32::MIN;
    for r in &req.rects_pt {
        min_l = min_l.min(r.left.min(r.right));
        max_r = max_r.max(r.left.max(r.right));
        min_b = min_b.min(r.bottom.min(r.top));
        max_t = max_t.max(r.bottom.max(r.top));
    }
    let union_rect = PdfRect::new(
        PdfPoints::new(min_b),
        PdfPoints::new(min_l),
        PdfPoints::new(max_t),
        PdfPoints::new(max_r),
    );

    match req.kind.as_str() {
        "underline" => {
            let color = parse_color_with_alpha(&req.color_hex, 230);
            let mut annot = page
                .annotations_mut()
                .create_underline_annotation()
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            annot.set_bounds(union_rect).map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            let _ = annot.set_stroke_color(color);
            for r in &req.rects_pt {
                let pr = PdfRect::new(
                    PdfPoints::new(r.bottom.min(r.top)),
                    PdfPoints::new(r.left.min(r.right)),
                    PdfPoints::new(r.bottom.max(r.top)),
                    PdfPoints::new(r.left.max(r.right)),
                );
                let _ = annot
                    .attachment_points_mut()
                    .create_attachment_point_at_end(pr.to_quad_points());
            }
        }
        "strikeout" => {
            let color = parse_color_with_alpha(&req.color_hex, 230);
            let mut annot = page
                .annotations_mut()
                .create_strikeout_annotation()
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            annot.set_bounds(union_rect).map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            let _ = annot.set_stroke_color(color);
            for r in &req.rects_pt {
                let pr = PdfRect::new(
                    PdfPoints::new(r.bottom.min(r.top)),
                    PdfPoints::new(r.left.min(r.right)),
                    PdfPoints::new(r.bottom.max(r.top)),
                    PdfPoints::new(r.left.max(r.right)),
                );
                let _ = annot
                    .attachment_points_mut()
                    .create_attachment_point_at_end(pr.to_quad_points());
            }
        }
        _ => {
            let color = parse_color_with_alpha(&req.color_hex, 120);
            let mut annot = page
                .annotations_mut()
                .create_highlight_annotation()
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            annot.set_bounds(union_rect).map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            let _ = annot.set_stroke_color(color);
            for r in &req.rects_pt {
                let pr = PdfRect::new(
                    PdfPoints::new(r.bottom.min(r.top)),
                    PdfPoints::new(r.left.min(r.right)),
                    PdfPoints::new(r.bottom.max(r.top)),
                    PdfPoints::new(r.left.max(r.right)),
                );
                let _ = annot
                    .attachment_points_mut()
                    .create_attachment_point_at_end(pr.to_quad_points());
            }
        }
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn add_ink_stroke_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &InkStrokeRequest,
) -> Result<(), PdfError> {
    if req.points_pt.len() < 2 {
        return Ok(());
    }
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let alpha = (req.opacity.clamp(0.1, 1.0) * 255.0).round() as u8;
    let stroke_color = parse_color_with_alpha(&req.color_hex, alpha);
    let width = PdfPoints::new(req.stroke_width_pt.clamp(0.5, 24.0));

    let p0 = req.points_pt[0];
    let mut path_obj = PdfPagePathObject::new(
        doc,
        PdfPoints::new(p0.x),
        PdfPoints::new(p0.y),
        Some(stroke_color),
        Some(width),
        None,
    )
    .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    let mut min_x = p0.x;
    let mut max_x = p0.x;
    let mut min_y = p0.y;
    let mut max_y = p0.y;

    for pt in &req.points_pt[1..] {
        let _ = path_obj.line_to(PdfPoints::new(pt.x), PdfPoints::new(pt.y));
        min_x = min_x.min(pt.x);
        max_x = max_x.max(pt.x);
        min_y = min_y.min(pt.y);
        max_y = max_y.max(pt.y);
    }

    let pad = req.stroke_width_pt.max(2.0);
    let bounds = PdfRect::new(
        PdfPoints::new(min_y - pad),
        PdfPoints::new(min_x - pad),
        PdfPoints::new(max_y + pad),
        PdfPoints::new(max_x + pad),
    );

    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let mut annot = page
        .annotations_mut()
        .create_ink_annotation()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    let _ = annot.set_bounds(bounds);
    let _ = annot.set_stroke_color(stroke_color);
    annot
        .objects_mut()
        .add_path_object(path_obj)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn add_shape_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &ShapeRequest,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let alpha = (req.opacity.clamp(0.1, 1.0) * 255.0).round() as u8;
    let stroke_c = parse_color_with_alpha(&req.stroke_color, alpha);
    let fill_c = req
        .fill_color
        .as_deref()
        .filter(|s| !s.is_empty() && *s != "none")
        .map(|s| parse_color_with_alpha(s, (alpha as f32 * 0.35) as u8));
    let stroke_w = PdfPoints::new(req.stroke_width_pt.clamp(0.5, 20.0));

    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let left = req.start_pt.x.min(req.end_pt.x);
    let right = req.start_pt.x.max(req.end_pt.x);
    let bottom = req.start_pt.y.min(req.end_pt.y);
    let top = req.start_pt.y.max(req.end_pt.y);
    let mid_x = (left + right) * 0.5;
    let mid_y = (bottom + top) * 0.5;

    match req.shape.as_str() {
        "ellipse" => {
            let rect = PdfRect::new(
                PdfPoints::new(bottom),
                PdfPoints::new(left),
                PdfPoints::new(top),
                PdfPoints::new(right),
            );
            page.objects_mut()
                .create_path_object_ellipse(rect, Some(stroke_c), Some(stroke_w), fill_c)
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        }
        "triangle" | "diamond" | "star" => {
            let vertices: Vec<(f32, f32)> = match req.shape.as_str() {
                "triangle" => vec![(mid_x, top), (right, bottom), (left, bottom)],
                "diamond" => vec![(mid_x, top), (right, mid_y), (mid_x, bottom), (left, mid_y)],
                _ => {
                    // 5-point star scaled cleanly inside [left..right, bottom..top]
                    let rx = (right - left) * 0.5;
                    let ry = (top - bottom) * 0.5;
                    let mut pts = Vec::with_capacity(10);
                    for i in 0..10 {
                        let angle = std::f32::consts::FRAC_PI_2
                            + (i as f32) * (std::f32::consts::PI / 5.0);
                        let factor = if i % 2 == 0 { 1.0 } else { 0.42 };
                        pts.push((
                            mid_x + rx * factor * angle.cos(),
                            mid_y + ry * factor * angle.sin(),
                        ));
                    }
                    pts
                }
            };
            drop(page);
            let p0 = vertices[0];
            let mut poly = PdfPagePathObject::new(
                doc,
                PdfPoints::new(p0.0),
                PdfPoints::new(p0.1),
                Some(stroke_c),
                Some(stroke_w),
                fill_c,
            )
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            for &(vx, vy) in &vertices[1..] {
                let _ = poly.line_to(PdfPoints::new(vx), PdfPoints::new(vy));
            }
            let _ = poly.close_path();

            let mut page_re = doc
                .pages()
                .get(idx)
                .map_err(|_| PdfError::InvalidPage(page_index))?;
            page_re
                .objects_mut()
                .add_path_object(poly)
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            page_re
                .regenerate_content()
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            return Ok(());
        }
        "line" | "arrow" => {
            page.objects_mut()
                .create_path_object_line(
                    PdfPoints::new(req.start_pt.x),
                    PdfPoints::new(req.start_pt.y),
                    PdfPoints::new(req.end_pt.x),
                    PdfPoints::new(req.end_pt.y),
                    stroke_c,
                    stroke_w,
                )
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

            if req.shape == "arrow" {
                let dx = req.end_pt.x - req.start_pt.x;
                let dy = req.end_pt.y - req.start_pt.y;
                let len = (dx * dx + dy * dy).sqrt().max(1.0);
                let head_len = (req.stroke_width_pt * 4.5).clamp(8.0, 22.0);
                let angle = dy.atan2(dx);
                let spread = 0.45f32;
                if len > 4.0 {
                    for sign in [-1.0f32, 1.0f32] {
                        let a = angle + std::f32::consts::PI + sign * spread;
                        let hx = req.end_pt.x + head_len * a.cos();
                        let hy = req.end_pt.y + head_len * a.sin();
                        let _ = page.objects_mut().create_path_object_line(
                            PdfPoints::new(req.end_pt.x),
                            PdfPoints::new(req.end_pt.y),
                            PdfPoints::new(hx),
                            PdfPoints::new(hy),
                            stroke_c,
                            stroke_w,
                        );
                    }
                }
            }
        }
        _ => {
            let rect = PdfRect::new(
                PdfPoints::new(bottom),
                PdfPoints::new(left),
                PdfPoints::new(top),
                PdfPoints::new(right),
            );
            page.objects_mut()
                .create_path_object_rect(rect, Some(stroke_c), Some(stroke_w), fill_c)
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        }
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn add_sticky_note_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &StickyNoteRequest,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let mut annot = page
        .annotations_mut()
        .create_text_annotation(&req.contents)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    let rect = PdfRect::new(
        PdfPoints::new(req.y_pt - 18.0),
        PdfPoints::new(req.x_pt),
        PdfPoints::new(req.y_pt),
        PdfPoints::new(req.x_pt + 18.0),
    );
    annot
        .set_bounds(rect)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    let _ = annot.set_stroke_color(parse_color_with_alpha(&req.color_hex, 230));

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn update_sticky_note_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    annot_index: u32,
    contents: &str,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut annot = page
        .annotations_mut()
        .get(annot_index as usize)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    annot
        .set_contents(contents)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn delete_annotation_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    annot_index: u32,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;
    let annot = page
        .annotations()
        .get(annot_index as usize)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    page.annotations_mut()
        .delete_annotation(annot)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn insert_image_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &InsertImageRequest,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let decoded = image::load_from_memory(&req.image_bytes)
        .map_err(|e| PdfError::ImageEncode(format!("Imagen inválida: {e}")))?;

    let final_img: DynamicImage = if req.remove_white_bg {
        let mut rgba = decoded.to_rgba8();
        strip_white_and_checkerboard_bg(&mut rgba);
        DynamicImage::ImageRgba8(rgba)
    } else {
        decoded
    };

    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;
    ensure_clean_overlay_stream(&mut page)?;
    let pw = page.width().value.max(100.0);
    let ph = page.height().value.max(100.0);

    let iw = final_img.width().max(1) as f32;
    let ih = final_img.height().max(1) as f32;
    let (target_w, target_h) = if req.width_pt <= 0.0 {
        let mut w = (iw * 72.0 / 96.0).clamp(72.0, pw * 0.55);
        let mut h = w * (ih / iw);
        if h > ph * 0.65 {
            h = ph * 0.65;
            w = (h * (iw / ih)).max(24.0);
        }
        (w, h)
    } else {
        let w = req.width_pt.max(12.0);
        let h = req.height_pt.unwrap_or_else(|| w * (ih / iw)).max(12.0);
        (w, h)
    };

    let x_pt = if req.x_pt < 0.0 {
        (pw - target_w) * 0.5
    } else {
        req.x_pt
    };
    let y_bottom_pt = if req.y_bottom_pt < 0.0 {
        (ph - target_h) * 0.5
    } else {
        req.y_bottom_pt
    };

    page.objects_mut()
        .create_image_object(
            PdfPoints::new(x_pt),
            PdfPoints::new(y_bottom_pt),
            &final_img,
            Some(PdfPoints::new(target_w)),
            Some(PdfPoints::new(target_h)),
        )
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn insert_image_file_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &InsertImageFileRequest,
) -> Result<(), PdfError> {
    let bytes = std::fs::read(&req.path).map_err(PdfError::Io)?;
    insert_image_on_doc(
        doc,
        page_index,
        &InsertImageRequest {
            x_pt: req.x_pt.unwrap_or(-1.0),
            y_bottom_pt: req.y_bottom_pt.unwrap_or(-1.0),
            width_pt: req.width_pt.unwrap_or(-1.0),
            height_pt: None,
            image_bytes: bytes,
            remove_white_bg: req.remove_white_bg,
        },
    )
}

pub fn list_page_images_on_page(page: &PdfPage<'_>) -> Vec<PageImageDto> {
    let pw = page.width().value.max(1.0);
    let ph = page.height().value.max(1.0);
    let mut out = Vec::new();

    for (idx, obj) in page.objects().iter().enumerate() {
        if obj.object_type() != PdfPageObjectType::Image {
            continue;
        }
        let Ok(quad) = obj.bounds() else {
            continue;
        };
        let rect = quad.to_rect();
        let left = rect.left().value;
        let right = rect.right().value;
        let top = rect.top().value;
        let bottom = rect.bottom().value;
        if (right - left).abs() <= 2.0 || (top - bottom).abs() <= 2.0 {
            continue;
        }

        out.push(PageImageDto {
            object_index: idx as u32,
            norm_bounds: NormalizedRect {
                left: (left / pw).clamp(0.0, 1.0),
                right: (right / pw).clamp(0.0, 1.0),
                top: (1.0 - (top / ph)).clamp(0.0, 1.0),
                bottom: (1.0 - (bottom / ph)).clamp(0.0, 1.0),
            },
            bounds_pt: RectPt {
                left,
                top,
                right,
                bottom,
            },
        });
    }

    out
}

pub fn update_image_transform_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &UpdateImageTransformRequest,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let mut obj = page
        .objects()
        .get(req.object_index as usize)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    if obj.object_type() != PdfPageObjectType::Image {
        return Err(PdfError::ImageEncode(
            "El objeto seleccionado no es una imagen".to_string(),
        ));
    }

    let quad = obj.bounds().map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    let rect = quad.to_rect();
    let old_left = rect.left().value;
    let old_bottom = rect.bottom().value;
    let old_w = (rect.right().value - old_left).abs().max(1.0);
    let old_h = (rect.top().value - old_bottom).abs().max(1.0);

    let target_w = req.width_pt.max(8.0);
    let target_h = req.height_pt.max(8.0);
    let sx = target_w / old_w;
    let sy = target_h / old_h;
    let dx = req.x_pt - sx * old_left;
    let dy = req.y_bottom_pt - sy * old_bottom;

    obj.transform(sx, 0.0, 0.0, sy, dx, dy)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    ensure_clean_overlay_stream(&mut page)?;
    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn delete_page_object_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    object_index: u32,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;
    let count = page.objects().len();
    let target = object_index as usize;
    if target >= count {
        return Err(PdfError::Pdfium("Índice de imagen fuera de rango".to_string()));
    }
    let removed = page
        .objects_mut()
        .remove_object_at_index(target)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    std::mem::forget(removed);
    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn set_image_z_order_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    object_index: u32,
    to_front: bool,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;
    let count = page.objects().len();
    let target = object_index as usize;
    if target >= count {
        return Err(PdfError::Pdfium("Índice de imagen fuera de rango".to_string()));
    }
    if count <= 1 {
        return Ok(());
    }

    // Detach every top-level object into our target Z-order, regenerate once on the empty page
    // so PDFium discards any stale per-stream bucket ordering, then re-attach in exact order.
    let mut all_objs = Vec::with_capacity(count);
    for _ in 0..count {
        let mut obj = page
            .objects_mut()
            .remove_object_at_index(0)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        let _ = obj.transform(1.0, 0.0, 0.0, 1.0, 0.0, 0.0);
        all_objs.push(obj);
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    let item = all_objs.remove(target);
    if to_front {
        all_objs.push(item);
    } else {
        all_objs.insert(0, item);
    }

    for obj in all_objs {
        page.objects_mut()
            .add_object(obj)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn remove_image_white_bg_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    object_index: u32,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let (cleaned, orig_left, orig_bottom, orig_w, orig_h): (DynamicImage, f32, f32, f32, f32) = {
        let page = doc
            .pages()
            .get(idx)
            .map_err(|_| PdfError::InvalidPage(page_index))?;
        let obj = page
            .objects()
            .get(object_index as usize)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        let rect = obj
            .bounds()
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?
            .to_rect();
        let orig_left = rect.left().value;
        let orig_bottom = rect.bottom().value;
        let orig_w = (rect.right().value - orig_left).abs().max(1.0);
        let orig_h = (rect.top().value - orig_bottom).abs().max(1.0);

        let Some(img_obj) = obj.as_image_object() else {
            return Err(PdfError::ImageEncode(
                "El objeto seleccionado no es una imagen".to_string(),
            ));
        };
        let decoded = img_obj
            .get_raw_image()
            .or_else(|_| img_obj.get_processed_image(doc))
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        let mut rgba = decoded.to_rgba8();
        strip_white_and_checkerboard_bg(&mut rgba);
        (DynamicImage::ImageRgba8(rgba), orig_left, orig_bottom, orig_w, orig_h)
    };

    let target = object_index as usize;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;
    let count = page.objects().len();
    if target >= count {
        return Err(PdfError::Pdfium("Índice de imagen fuera de rango".to_string()));
    }

    // Replace the image object via create_image_object at exact Z-order and bounds
    // (avoiding FPDFImageObj_SetBitmap matrix shrinkage bugs on regenerate_content).
    let mut all_objs = Vec::with_capacity(count);
    for _ in 0..count {
        let mut obj = page
            .objects_mut()
            .remove_object_at_index(0)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        let _ = obj.transform(1.0, 0.0, 0.0, 1.0, 0.0, 0.0);
        all_objs.push(obj);
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    for (i, obj) in all_objs.into_iter().enumerate() {
        if i == target {
            std::mem::forget(obj);
            page.objects_mut()
                .create_image_object(
                    PdfPoints::new(orig_left),
                    PdfPoints::new(orig_bottom),
                    &cleaned,
                    Some(PdfPoints::new(orig_w)),
                    Some(PdfPoints::new(orig_h)),
                )
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        } else {
            page.objects_mut()
                .add_object(obj)
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
        }
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    Ok(())
}

pub fn extract_image_rgba_frame(
    doc: &PdfDocument<'static>,
    page_index: u32,
    object_index: u32,
) -> Result<Vec<u8>, PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;
    let obj = page
        .objects()
        .get(object_index as usize)
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    let Some(img_obj) = obj.as_image_object() else {
        return Err(PdfError::ImageEncode(
            "El objeto seleccionado no es una imagen".to_string(),
        ));
    };
    let decoded = img_obj
        .get_raw_image()
        .or_else(|_| img_obj.get_processed_image(doc))
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    let max_dim = decoded.width().max(decoded.height());
    let resized = if max_dim > 900 {
        let scale = 900.0 / max_dim as f32;
        let nw = (decoded.width() as f32 * scale).round().max(1.0) as u32;
        let nh = (decoded.height() as f32 * scale).round().max(1.0) as u32;
        decoded.resize(nw, nh, image::imageops::FilterType::Triangle)
    } else {
        decoded
    };
    let rgba_img = resized.to_rgba8();
    let w = rgba_img.width();
    let h = rgba_img.height();
    let raw = rgba_img.into_raw();
    let mut frame = Vec::with_capacity(8 + raw.len());
    frame.extend_from_slice(&w.to_le_bytes());
    frame.extend_from_slice(&h.to_le_bytes());
    frame.extend_from_slice(&raw);
    Ok(frame)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf_engine::types::PointPt;
    use image::{ImageBuffer, Rgba};
    use std::io::Cursor;

    #[test]
    fn creates_annotations_shapes_and_signature_image_in_pdf() {
        crate::pdf_engine::run_with_test_pdfium(|pdfium| {
            let mut doc = pdfium.create_new_pdf().expect("create pdf");
            {
                doc.pages_mut()
                    .create_page_at_start(PdfPagePaperSize::a4())
                    .expect("create page");
            }

            // 1. Highlight
            add_markup_annotation_on_doc(
                &mut doc,
                0,
                &MarkupAnnotationRequest {
                    kind: "highlight".to_string(),
                    rects_pt: vec![RectPt {
                        left: 72.0,
                        bottom: 700.0,
                        right: 220.0,
                        top: 716.0,
                    }],
                    color_hex: "#facc15".to_string(),
                },
            )
            .unwrap();

            // 2. Ink stroke
            add_ink_stroke_on_doc(
                &mut doc,
                0,
                &InkStrokeRequest {
                    points_pt: vec![
                        PointPt { x: 80.0, y: 650.0 },
                        PointPt { x: 140.0, y: 670.0 },
                        PointPt { x: 200.0, y: 640.0 },
                    ],
                    color_hex: "#ef4444".to_string(),
                    stroke_width_pt: 2.5,
                    opacity: 1.0,
                },
            )
            .unwrap();

            // 3. Shapes (arrow, rect, ellipse, triangle, diamond, star) & render check
            for shape_name in ["arrow", "rect", "ellipse", "triangle", "diamond", "star"] {
                add_shape_on_doc(
                    &mut doc,
                    0,
                    &ShapeRequest {
                        shape: shape_name.to_string(),
                        start_pt: PointPt { x: 80.0, y: 520.0 },
                        end_pt: PointPt { x: 200.0, y: 580.0 },
                        stroke_color: "#c81e32".to_string(),
                        fill_color: None,
                        stroke_width_pt: 2.5,
                        opacity: 1.0,
                    },
                )
                .unwrap();
            }
            {
                let page = doc.pages().get(0).unwrap();
                let bmp = page
                    .render_with_config(&PdfRenderConfig::new().set_target_width(300))
                    .unwrap();
                let non_white = bmp
                    .as_rgba_bytes()
                    .chunks_exact(4)
                    .filter(|px| px[0] < 245 || px[1] < 245 || px[2] < 245)
                    .count();
                assert!(non_white > 150, "Shapes must visibly draw pixels onto PDF!");
            }

            // 4. Sticky note
            add_sticky_note_on_doc(
                &mut doc,
                0,
                &StickyNoteRequest {
                    x_pt: 300.0,
                    y_pt: 700.0,
                    contents: "Revisar firma".to_string(),
                    color_hex: "#f59e0b".to_string(),
                },
            )
            .unwrap();

            // 5. Sticky note update
            update_sticky_note_on_doc(&mut doc, 0, 2, "Firma verificada").unwrap();

            let saved_before_sig = doc.save_to_bytes().unwrap();

            // 6. Image/signature PNG with white bg removal
            let mut img_buf: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::new(40, 20);
            for (x, _y, px) in img_buf.enumerate_pixels_mut() {
                *px = if x < 20 {
                    Rgba([255, 255, 255, 255])
                } else {
                    Rgba([10, 20, 80, 255])
                };
            }
            let mut png_bytes = Vec::new();
            DynamicImage::ImageRgba8(img_buf)
                .write_to(&mut Cursor::new(&mut png_bytes), image::ImageFormat::Png)
                .unwrap();
            insert_image_on_doc(
                &mut doc,
                0,
                &InsertImageRequest {
                    x_pt: 100.0,
                    y_bottom_pt: 400.0,
                    width_pt: 120.0,
                    height_pt: None,
                    image_bytes: png_bytes,
                    remove_white_bg: true,
                },
            )
            .unwrap();

            let page_obj_count_with_sig = doc.pages().get(0).unwrap().objects().len();
            let restored = pdfium.load_pdf_from_byte_vec(saved_before_sig, None).unwrap();
            assert!(restored.pages().get(0).unwrap().objects().len() < page_obj_count_with_sig);

            let annots = {
                let page = doc.pages().get(0).unwrap();
                list_annotations_on_page(&page)
            };
            assert_eq!(annots.len(), 3); // highlight + ink + sticky note
            assert!(annots.iter().any(|a| a.contents == "Firma verificada"));

            // 7. Delete highlight annotation
            delete_annotation_on_doc(&mut doc, 0, 0).unwrap();
            let annots_after = {
                let page = doc.pages().get(0).unwrap();
                list_annotations_on_page(&page)
            };
            assert_eq!(annots_after.len(), 2);

            // 8. List, transform (move + resize), Z-order, remove white bg, and delete image
            let imgs = {
                let page = doc.pages().get(0).unwrap();
                list_page_images_on_page(&page)
            };
            assert_eq!(imgs.len(), 1);
            let img_idx = imgs[0].object_index;
            assert!(img_idx > 0);

            update_image_transform_on_doc(
                &mut doc,
                0,
                &UpdateImageTransformRequest {
                    object_index: img_idx,
                    x_pt: 210.0,
                    y_bottom_pt: 320.0,
                    width_pt: 180.0,
                    height_pt: 90.0,
                },
            )
            .unwrap();

            let moved_imgs = {
                let page = doc.pages().get(0).unwrap();
                list_page_images_on_page(&page)
            };
            assert!((moved_imgs[0].bounds_pt.left - 210.0).abs() < 0.5);
            assert!((moved_imgs[0].bounds_pt.bottom - 320.0).abs() < 0.5);
            assert!((moved_imgs[0].bounds_pt.right - 390.0).abs() < 0.5);
            assert!((moved_imgs[0].bounds_pt.top - 410.0).abs() < 0.5);

            // Send to back -> object_index becomes 0; bring to front -> last index
            set_image_z_order_on_doc(&mut doc, 0, img_idx, false).unwrap();
            let back_imgs = {
                let page = doc.pages().get(0).unwrap();
                list_page_images_on_page(&page)
            };
            assert_eq!(back_imgs[0].object_index, 0);

            let total_objs = doc.pages().get(0).unwrap().objects().len() as u32;
            set_image_z_order_on_doc(&mut doc, 0, 0, true).unwrap();
            let front_imgs = {
                let page = doc.pages().get(0).unwrap();
                list_page_images_on_page(&page)
            };
            assert_eq!(front_imgs[0].object_index, total_objs - 1);

            let before_bg = list_page_images_on_page(&doc.pages().get(0).unwrap())[0].bounds_pt.clone();
            remove_image_white_bg_on_doc(&mut doc, 0, front_imgs[0].object_index).unwrap();
            let after_bg = list_page_images_on_page(&doc.pages().get(0).unwrap())[0].bounds_pt.clone();
            let img_frame = extract_image_rgba_frame(&doc, 0, front_imgs[0].object_index).unwrap();
            assert!(img_frame.len() > 8);
            let _ = crate::pdf_engine::text_reflow::render_page_excluding_objects(
                &mut doc,
                0,
                400,
                &[front_imgs[0].object_index],
            )
            .unwrap();
            let imgs_restored = {
                let page = doc.pages().get(0).unwrap();
                list_page_images_on_page(&page)
            };
            assert!(
                (imgs_restored[0].bounds_pt.left - 210.0).abs() < 0.5,
                "before_bg={before_bg:?}, after_bg={after_bg:?}, after_excl={:?}",
                imgs_restored[0].bounds_pt
            );
            assert!((imgs_restored[0].bounds_pt.bottom - 320.0).abs() < 0.5);

            // Verify fake-PNG checkerboard removal preserves colored logo pixels
            let mut checker = image::RgbaImage::new(16, 16);
            for y in 0..16u32 {
                for x in 0..16u32 {
                    let is_center = x >= 5 && x <= 10 && y >= 5 && y <= 10;
                    if is_center {
                        checker.put_pixel(x, y, image::Rgba([20, 85, 165, 255]));
                    } else if ((x / 2) + (y / 2)) % 2 == 0 {
                        checker.put_pixel(x, y, image::Rgba([255, 255, 255, 255]));
                    } else {
                        checker.put_pixel(x, y, image::Rgba([204, 204, 204, 255]));
                    }
                }
            }
            strip_white_and_checkerboard_bg(&mut checker);
            assert_eq!(checker.get_pixel(0, 0).0[3], 0);
            assert_eq!(checker.get_pixel(2, 0).0[3], 0);
            assert_eq!(checker.get_pixel(7, 7).0[3], 255);

            delete_page_object_on_doc(&mut doc, 0, front_imgs[0].object_index).unwrap();
            let imgs_empty = {
                let page = doc.pages().get(0).unwrap();
                list_page_images_on_page(&page)
            };
            assert!(imgs_empty.is_empty());

            let saved = doc.save_to_bytes().unwrap();
            assert!(!saved.is_empty());
        });
    }
}
