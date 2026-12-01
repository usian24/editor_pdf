use crate::pdf_engine::types::{
    EditableParagraph, NormalizedRect, ParagraphEditRequest, PdfError, RectPt,
};
use image::{ImageFormat, RgbaImage};
use pdfium_render::prelude::*;
use std::io::Cursor;
use std::path::PathBuf;

#[derive(Debug, Clone)]
struct HBarrier {
    y: f32,
    x_min: f32,
    x_max: f32,
}

#[derive(Debug, Clone)]
struct VBarrier {
    x: f32,
    y_min: f32,
    y_max: f32,
}

#[derive(Debug, Default)]
struct PageBarriers {
    horizontals: Vec<HBarrier>,
    verticals: Vec<VBarrier>,
}

impl PageBarriers {
    fn add_segment(&mut self, x1: f32, y1: f32, x2: f32, y2: f32) {
        let dx = (x2 - x1).abs();
        let dy = (y2 - y1).abs();
        if dy <= 2.5 && dx >= 8.0 {
            self.horizontals.push(HBarrier {
                y: (y1 + y2) * 0.5,
                x_min: x1.min(x2),
                x_max: x1.max(x2),
            });
        } else if dx <= 2.5 && dy >= 6.0 {
            self.verticals.push(VBarrier {
                x: (x1 + x2) * 0.5,
                y_min: y1.min(y2),
                y_max: y1.max(y2),
            });
        }
    }

    fn has_vertical_between(&self, x_left: f32, x_right: f32, y_low: f32, y_high: f32) -> bool {
        let min_x = x_left.min(x_right) - 0.5;
        let max_x = x_left.max(x_right) + 0.5;
        let min_y = y_low.min(y_high);
        let max_y = y_low.max(y_high);

        self.verticals.iter().any(|v| {
            v.x >= min_x && v.x <= max_x && v.y_max >= min_y && v.y_min <= max_y
        })
    }

    fn has_horizontal_between(&self, y_low: f32, y_high: f32, x_left: f32, x_right: f32) -> bool {
        let min_y = y_low.min(y_high) - 0.5;
        let max_y = y_low.max(y_high) + 0.5;
        let min_x = x_left.min(x_right);
        let max_x = x_left.max(x_right);

        self.horizontals.iter().any(|h| {
            h.y >= min_y && h.y <= max_y && h.x_max >= min_x && h.x_min <= max_x
        })
    }
}

fn is_nearly_white(c: PdfColor) -> bool {
    c.alpha() == 0 || (c.red() > 245 && c.green() > 245 && c.blue() > 245)
}

fn collect_barriers_from_object(obj: &PdfPageObject<'_>, barriers: &mut PageBarriers) {
    match obj {
        PdfPageObject::XObjectForm(form) => {
            for child in form.iter() {
                collect_barriers_from_object(&child, barriers);
            }
        }
        PdfPageObject::Path(path_obj) => {
            let is_stroked = path_obj.is_stroked().unwrap_or(false)
                && obj
                    .stroke_color()
                    .map(|c| c.alpha() > 0 && !is_nearly_white(c))
                    .unwrap_or(true);
            let is_filled_dark =
                !matches!(path_obj.fill_mode(), Ok(PdfPathFillMode::None) | Err(_))
                    && obj
                        .fill_color()
                        .map(|c| !is_nearly_white(c))
                        .unwrap_or(false);

            if !is_stroked && !is_filled_dark {
                return;
            }

            if let Ok(quad) = obj.bounds() {
                let r = quad.to_rect();
                let w = r.width().value;
                let h = r.height().value;
                if is_filled_dark && h <= 3.0 && w >= 8.0 {
                    barriers.add_segment(
                        r.left().value,
                        r.bottom().value,
                        r.right().value,
                        r.bottom().value,
                    );
                } else if is_filled_dark && w <= 3.0 && h >= 6.0 {
                    barriers.add_segment(
                        r.left().value,
                        r.bottom().value,
                        r.left().value,
                        r.top().value,
                    );
                }
            }

            let segs = match path_obj.matrix() {
                Ok(mat) => path_obj.segments().transform(mat),
                Err(_) => path_obj.segments(),
            };

            let mut cur_x = 0.0f32;
            let mut cur_y = 0.0f32;
            let mut sub_x = 0.0f32;
            let mut sub_y = 0.0f32;
            let mut has_cur = false;

            for seg in segs.iter() {
                let sx = seg.x().value;
                let sy = seg.y().value;
                match seg.segment_type() {
                    PdfPathSegmentType::MoveTo => {
                        cur_x = sx;
                        cur_y = sy;
                        sub_x = sx;
                        sub_y = sy;
                        has_cur = true;
                    }
                    PdfPathSegmentType::LineTo => {
                        if has_cur && is_stroked {
                            barriers.add_segment(cur_x, cur_y, sx, sy);
                        }
                        cur_x = sx;
                        cur_y = sy;
                    }
                    PdfPathSegmentType::BezierTo => {
                        cur_x = sx;
                        cur_y = sy;
                    }
                    PdfPathSegmentType::Unknown => {}
                }
                if seg.is_close() && has_cur && is_stroked {
                    barriers.add_segment(cur_x, cur_y, sub_x, sub_y);
                    cur_x = sub_x;
                    cur_y = sub_y;
                }
            }
        }
        _ => {}
    }
}

fn extract_page_barriers(page: &PdfPage<'_>) -> PageBarriers {
    let mut barriers = PageBarriers::default();
    for obj in page.objects().iter() {
        collect_barriers_from_object(&obj, &mut barriers);
    }
    barriers
}

#[derive(Debug, Clone)]
struct TextFrag {
    object_index: u32,
    text: String,
    left: f32,
    right: f32,
    top: f32,
    bottom: f32,
    font_size: f32,
    font_name: String,
    is_bold: bool,
    is_italic: bool,
    color_hex: String,
}

impl TextFrag {
    fn mid_y(&self) -> f32 {
        (self.top + self.bottom) * 0.5
    }
}

#[derive(Debug, Clone)]
struct TextLine {
    object_indices: Vec<u32>,
    text: String,
    left: f32,
    right: f32,
    top: f32,
    bottom: f32,
    font_size: f32,
    font_name: String,
    is_bold: bool,
    is_italic: bool,
    color_hex: String,
}

impl TextLine {
    fn mid_y(&self) -> f32 {
        (self.top + self.bottom) * 0.5
    }
}

fn color_to_hex(c: PdfColor) -> String {
    format!("#{:02x}{:02x}{:02x}", c.red(), c.green(), c.blue())
}

fn parse_hex_color(hex: &str) -> PdfColor {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() >= 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&clean[0..2], 16),
            u8::from_str_radix(&clean[2..4], 16),
            u8::from_str_radix(&clean[4..6], 16),
        ) {
            return PdfColor::new(r, g, b, 255);
        }
    }
    PdfColor::BLACK
}

fn is_bold_weight(weight: Result<PdfFontWeight, PdfiumError>) -> bool {
    matches!(
        weight,
        Ok(PdfFontWeight::Weight600
            | PdfFontWeight::Weight700Bold
            | PdfFontWeight::Weight800
            | PdfFontWeight::Weight900)
    )
}

fn starts_with_bullet(text: &str) -> bool {
    let trimmed = text.trim_start();
    trimmed.starts_with("• ")
        || trimmed.starts_with("- ")
        || trimmed.starts_with("* ")
        || trimmed.starts_with("▪ ")
}

fn base_font_family(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.contains("times") || lower.contains("serif") || lower.contains("georgia") {
        "serif"
    } else if lower.contains("courier") || lower.contains("consolas") || lower.contains("mono") {
        "mono"
    } else {
        "sans"
    }
}

/// Extracts text objects from a PDF page and reconstructs editable cells/paragraphs
/// respecting table borders (`PdfPageObject::Path`) and form layout boundaries.
pub fn extract_paragraphs_from_page(
    page: &PdfPage<'_>,
) -> Result<Vec<EditableParagraph>, PdfError> {
    let page_width = page.width().value.max(1.0);
    let page_height = page.height().value.max(1.0);
    let barriers = extract_page_barriers(page);

    let mut frags: Vec<TextFrag> = Vec::new();
    for (idx, obj) in page.objects().iter().enumerate() {
        let PdfPageObject::Text(text_obj) = &obj else {
            continue;
        };
        let raw_text = text_obj.text().replace('\u{a0}', " ");
        if raw_text.trim().is_empty() {
            continue;
        }
        let Ok(quad) = obj.bounds() else {
            continue;
        };
        let rect = quad.to_rect();
        let font = text_obj.font();
        let font_size = text_obj.scaled_font_size().value.max(4.0);
        let color = obj.fill_color().unwrap_or(PdfColor::BLACK);

        frags.push(TextFrag {
            object_index: idx as u32,
            text: raw_text,
            left: rect.left().value,
            right: rect.right().value,
            top: rect.top().value,
            bottom: rect.bottom().value,
            font_size,
            font_name: font.name(),
            is_bold: is_bold_weight(font.weight())
                || font.name().to_ascii_lowercase().contains("bold"),
            is_italic: font.is_italic()
                || font.name().to_ascii_lowercase().contains("italic")
                || font.name().to_ascii_lowercase().contains("oblique"),
            color_hex: color_to_hex(color),
        });
    }

    if frags.is_empty() {
        return Ok(Vec::new());
    }

    // Sort top-to-bottom (larger Y first in PDF space), then left-to-right
    frags.sort_by(|a, b| {
        let dy = b.mid_y() - a.mid_y();
        if dy.abs() > a.font_size.min(b.font_size) * 0.4 {
            dy.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
        } else {
            a.left
                .partial_cmp(&b.left)
                .unwrap_or(std::cmp::Ordering::Equal)
        }
    });

    // Step 1: Merge fragments into visual lines, NEVER crossing vertical table borders or wide gaps
    let mut lines: Vec<TextLine> = Vec::new();
    for frag in frags {
        let mut merged = false;
        if let Some(last) = lines.last_mut() {
            let ref_size = last.font_size.max(frag.font_size);
            let same_baseline = (last.mid_y() - frag.mid_y()).abs() <= ref_size * 0.42;
            let gap = frag.left - last.right;
            let reasonable_x = gap <= ref_size * 1.45 && frag.left >= last.left - ref_size * 0.35;
            let blocked_by_line = barriers.has_vertical_between(
                last.right,
                frag.left,
                last.bottom.min(frag.bottom),
                last.top.max(frag.top),
            );
            let label_split = last.text.trim_end().ends_with(':') && gap > ref_size * 0.9;
            let style_compatible =
                (last.font_size - frag.font_size).abs() <= ref_size * 0.25
                    && last.color_hex == frag.color_hex;

            if same_baseline && reasonable_x && !blocked_by_line && !label_split && style_compatible {
                let needs_space = gap > ref_size * 0.18
                    && !last.text.ends_with(char::is_whitespace)
                    && !frag.text.starts_with(char::is_whitespace);
                if needs_space {
                    last.text.push(' ');
                }
                last.text.push_str(&frag.text);
                last.object_indices.push(frag.object_index);
                last.left = last.left.min(frag.left);
                last.right = last.right.max(frag.right);
                last.top = last.top.max(frag.top);
                last.bottom = last.bottom.min(frag.bottom);
                merged = true;
            }
        }

        if !merged {
            lines.push(TextLine {
                object_indices: vec![frag.object_index],
                text: frag.text,
                left: frag.left,
                right: frag.right,
                top: frag.top,
                bottom: frag.bottom,
                font_size: frag.font_size,
                font_name: frag.font_name,
                is_bold: frag.is_bold,
                is_italic: frag.is_italic,
                color_hex: frag.color_hex,
            });
        }
    }

    // Step 2: Cluster lines into paragraphs ONLY when inside the same cell/region (no horizontal/vertical border between)
    struct ParagraphAcc {
        lines: Vec<TextLine>,
    }

    let mut groups: Vec<ParagraphAcc> = Vec::new();
    for line in lines {
        let mut belongs = false;
        if let Some(acc) = groups.last() {
            if let Some(prev) = acc.lines.last() {
                let size_ratio = (line.font_size - prev.font_size).abs() / prev.font_size.max(1.0);
                let vertical_step = prev.mid_y() - line.mid_y();
                let valid_step = vertical_step >= prev.font_size * 0.75
                    && vertical_step <= prev.font_size * 1.65;
                let left_aligned = (line.left - prev.left).abs() <= prev.font_size * 2.0;
                let overlap_w = line.right.min(prev.right) - line.left.max(prev.left);
                let min_w = (line.right - line.left).min(prev.right - prev.left).max(1.0);
                let centered_or_overlapping = overlap_w / min_w >= 0.5;
                let same_style = line.color_hex == prev.color_hex
                    && line.is_bold == prev.is_bold
                    && base_font_family(&line.font_name) == base_font_family(&prev.font_name);

                let blocked_h = barriers.has_horizontal_between(
                    line.mid_y(),
                    prev.mid_y(),
                    prev.left.min(line.left),
                    prev.right.max(line.right),
                );
                let blocked_v = barriers.has_vertical_between(
                    prev.left.min(line.left),
                    prev.right.max(line.right),
                    line.mid_y(),
                    prev.mid_y(),
                ) && !centered_or_overlapping;

                let both_form_labels =
                    prev.text.trim_end().ends_with(':') && line.text.trim_end().ends_with(':');
                let is_short_numeric_row = prev.text.trim().chars().all(|c| c.is_ascii_digit())
                    || line.text.trim().chars().all(|c| c.is_ascii_digit());

                if size_ratio <= 0.12
                    && valid_step
                    && (left_aligned || centered_or_overlapping)
                    && same_style
                    && !blocked_h
                    && !blocked_v
                    && !both_form_labels
                    && !is_short_numeric_row
                    && !starts_with_bullet(&line.text)
                {
                    belongs = true;
                }
            }
        }

        if belongs {
            if let Some(acc) = groups.last_mut() {
                acc.lines.push(line);
            }
        } else {
            groups.push(ParagraphAcc { lines: vec![line] });
        }
    }

    // Step 3: Build EditableParagraph DTOs
    let mut result = Vec::with_capacity(groups.len());
    for (p_idx, acc) in groups.into_iter().enumerate() {
        let first = &acc.lines[0];
        let mut object_indices = Vec::new();
        let mut left = f32::MAX;
        let mut right = f32::MIN;
        let mut top = f32::MIN;
        let mut bottom = f32::MAX;

        let mut combined_text = String::new();
        let mut step_sum = 0.0f32;
        let mut step_count = 0usize;

        for (i, line) in acc.lines.iter().enumerate() {
            object_indices.extend_from_slice(&line.object_indices);
            left = left.min(line.left);
            right = right.max(line.right);
            top = top.max(line.top);
            bottom = bottom.min(line.bottom);

            if i > 0 {
                let prev = &acc.lines[i - 1];
                let step = (prev.mid_y() - line.mid_y()).max(first.font_size * 1.05);
                step_sum += step;
                step_count += 1;

                if combined_text.ends_with('-') {
                    combined_text.pop();
                } else if !combined_text.ends_with(char::is_whitespace) {
                    combined_text.push(' ');
                }
            }
            combined_text.push_str(line.text.trim());
        }

        let line_height_pt = if step_count > 0 {
            step_sum / step_count as f32
        } else {
            first.font_size * 1.25
        };

        // Respect nearest vertical cell border to the right so inline editing never overflows into neighbor cells
        let cell_right_limit = barriers
            .verticals
            .iter()
            .filter(|v| v.x > left + 6.0 && v.y_max >= bottom && v.y_min <= top)
            .map(|v| v.x - 4.0)
            .fold(page_width - 24.0, f32::min);

        let box_width = (right - left).max(24.0);
        let max_width_pt = if acc.lines.len() == 1 {
            (cell_right_limit - left).max(box_width)
        } else {
            box_width.max(40.0)
        };

        let norm_bounds = NormalizedRect {
            left: (left / page_width).clamp(0.0, 1.0),
            right: (right / page_width).clamp(0.0, 1.0),
            top: (1.0 - (top / page_height)).clamp(0.0, 1.0),
            bottom: (1.0 - (bottom / page_height)).clamp(0.0, 1.0),
        };

        result.push(EditableParagraph {
            id: format!("p-{p_idx}"),
            object_indices,
            text: combined_text,
            bounds_pt: RectPt {
                left,
                top,
                right,
                bottom,
            },
            norm_bounds,
            max_width_pt,
            font_size_pt: first.font_size,
            line_height_pt,
            font_name: first.font_name.clone(),
            is_bold: first.is_bold,
            is_italic: first.is_italic,
            color_hex: first.color_hex.clone(),
        });
    }

    Ok(result)
}

/// Renders the page PNG while temporarily hiding `hidden_object_indices` using
/// `PdfPageTextRenderMode::Invisible`, preserving all table lines, cell borders and logos intact.
pub fn render_page_excluding_objects(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    width_px: u32,
    hidden_object_indices: &[u32],
) -> Result<Vec<u8>, PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let mut saved_states: Vec<(usize, PdfPageTextRenderMode, Option<PdfColor>)> = Vec::new();
    for &obj_idx in hidden_object_indices {
        let u = obj_idx as usize;
        if let Ok(mut obj) = page.objects().get(u) {
            let prev_fill = obj.fill_color().ok();
            let prev_mode = obj.as_text_object_mut().map(|t| t.render_mode());
            if let Some(prev) = prev_mode {
                let mut changed = false;
                if let Some(text_obj) = obj.as_text_object_mut() {
                    if text_obj
                        .set_render_mode(PdfPageTextRenderMode::Invisible)
                        .is_ok()
                    {
                        changed = true;
                    }
                }
                let _ = obj.set_fill_color(PdfColor::new(0, 0, 0, 0));
                if changed || prev_fill.is_some() {
                    saved_states.push((u, prev, prev_fill));
                }
            }
        }
    }

    if !saved_states.is_empty() {
        let _ = page.regenerate_content();
    }

    let clamped_width = width_px.clamp(64, 4096);
    let config = PdfRenderConfig::new()
        .set_target_width(clamped_width as i32)
        .render_form_data(true)
        .render_annotations(true);

    let render_data = page
        .render_with_config(&config)
        .map(|bitmap| (bitmap.width() as u32, bitmap.height() as u32, bitmap.as_rgba_bytes()))
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")));

    // Always restore original render modes and fill colors
    if !saved_states.is_empty() {
        for (u, prev_mode, prev_fill) in saved_states {
            if let Ok(mut obj) = page.objects().get(u) {
                if let Some(text_obj) = obj.as_text_object_mut() {
                    let _ = text_obj.set_render_mode(prev_mode);
                }
                if let Some(c) = prev_fill {
                    let _ = obj.set_fill_color(c);
                }
            }
        }
        let _ = page.regenerate_content();
    }

    let (w, h, rgba) = render_data?;

    let img = RgbaImage::from_raw(w, h, rgba)
        .ok_or_else(|| PdfError::ImageEncode("Buffer RGBA inválido".to_string()))?;

    let mut png_bytes = Vec::new();
    img.write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .map_err(|e| PdfError::ImageEncode(e.to_string()))?;

    Ok(png_bytes)
}

/// Resolves the best Windows TrueType Unicode font matching the original PDF font style,
/// falling back to PDFium built-in fonts if system fonts are unavailable.
fn resolve_font_token(
    doc: &mut PdfDocument<'static>,
    font_name: &str,
    is_bold: bool,
    is_italic: bool,
) -> PdfFontToken {
    let lower = font_name.to_ascii_lowercase();
    let is_serif = lower.contains("times")
        || lower.contains("serif")
        || lower.contains("georgia")
        || lower.contains("garamond")
        || lower.contains("cambria");
    let is_mono =
        lower.contains("courier") || lower.contains("consolas") || lower.contains("mono");

    let candidate_file = if is_serif {
        match (is_bold, is_italic) {
            (true, true) => "timesbi.ttf",
            (true, false) => "timesbd.ttf",
            (false, true) => "timesi.ttf",
            (false, false) => "times.ttf",
        }
    } else if is_mono {
        match (is_bold, is_italic) {
            (true, true) => "courbi.ttf",
            (true, false) => "courbd.ttf",
            (false, true) => "couri.ttf",
            (false, false) => "cour.ttf",
        }
    } else if lower.contains("calibri") {
        match (is_bold, is_italic) {
            (true, true) => "calibriz.ttf",
            (true, false) => "calibrib.ttf",
            (false, true) => "calibrii.ttf",
            (false, false) => "calibri.ttf",
        }
    } else {
        match (is_bold, is_italic) {
            (true, true) => "arialbi.ttf",
            (true, false) => "arialbd.ttf",
            (false, true) => "ariali.ttf",
            (false, false) => "arial.ttf",
        }
    };

    let win_fonts = PathBuf::from(r"C:\Windows\Fonts").join(candidate_file);
    if win_fonts.exists() {
        if let Ok(token) = doc.fonts_mut().load_true_type_from_file(&win_fonts, true) {
            return token;
        }
    }

    let fallback_arial = PathBuf::from(r"C:\Windows\Fonts\arial.ttf");
    if fallback_arial.exists() {
        if let Ok(token) = doc
            .fonts_mut()
            .load_true_type_from_file(&fallback_arial, true)
        {
            return token;
        }
    }

    if is_serif {
        doc.fonts_mut().times_roman()
    } else if is_mono {
        doc.fonts_mut().courier()
    } else {
        doc.fonts_mut().helvetica()
    }
}

fn measure_text_width(
    doc: &PdfDocument<'static>,
    text: &str,
    font: PdfFontToken,
    font_size: f32,
) -> f32 {
    if text.is_empty() {
        return 0.0;
    }
    match PdfPageTextObject::new(doc, text, font, PdfPoints::new(font_size)) {
        Ok(obj) => obj
            .bounds()
            .map(|b| b.to_rect().width().value)
            .unwrap_or_else(|_| text.chars().count() as f32 * font_size * 0.5),
        Err(_) => text.chars().count() as f32 * font_size * 0.5,
    }
}

/// Wraps text into lines fitting `max_width_pt` using PDFium's actual font metrics.
fn wrap_text_lines(
    doc: &PdfDocument<'static>,
    text: &str,
    font: PdfFontToken,
    font_size: f32,
    max_width_pt: f32,
) -> Vec<String> {
    let mut out_lines = Vec::new();
    let max_w = max_width_pt.max(font_size * 2.0);

    for raw_para in text.split('\n') {
        let trimmed = raw_para.trim_end();
        if trimmed.is_empty() {
            out_lines.push(String::new());
            continue;
        }

        let mut current = String::new();
        for word in trimmed.split_whitespace() {
            if current.is_empty() {
                current.push_str(word);
                continue;
            }
            let candidate = format!("{current} {word}");
            let w = measure_text_width(doc, &candidate, font, font_size);
            if w <= max_w {
                current = candidate;
            } else {
                out_lines.push(current);
                current = word.to_string();
            }
        }
        if !current.is_empty() {
            out_lines.push(current);
        }
    }

    out_lines
}

/// Replaces the original text objects of a paragraph/cell with newly reflowed, Unicode-safe
/// `PdfPageTextObject`s in PDFium.
pub fn apply_paragraph_edit_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &ParagraphEditRequest,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let font_token = resolve_font_token(doc, &req.font_name, req.is_bold, req.is_italic);
    let wrapped_lines = wrap_text_lines(
        doc,
        &req.new_text,
        font_token,
        req.font_size_pt,
        req.max_width_pt,
    );
    let fill_color = parse_hex_color(&req.color_hex);
    let line_widths: Vec<f32> = wrapped_lines
        .iter()
        .map(|l| measure_text_width(doc, l, font_token, req.font_size_pt))
        .collect();
    let align = req.align.as_deref().unwrap_or("left");

    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let mut indices = req.object_indices.clone();
    indices.sort_unstable();
    indices.dedup();
    indices.reverse();

    for obj_idx in indices {
        let count = page.objects().len();
        if (obj_idx as usize) < count {
            if let Ok(removed) = page.objects_mut().remove_object_at_index(obj_idx as usize) {
                std::mem::forget(removed);
            }
        }
    }

    if !req.new_text.trim().is_empty() {
        let first_baseline_y = req.bounds_pt.top - (req.font_size_pt * 0.85);
        let step_y = req.line_height_pt.max(req.font_size_pt * 1.12);

        for (line_i, line_text) in wrapped_lines.iter().enumerate() {
            if line_text.is_empty() {
                continue;
            }
            let lw = line_widths.get(line_i).copied().unwrap_or(0.0);
            let x = match align {
                "center" => req.bounds_pt.left + ((req.max_width_pt - lw) * 0.5).max(0.0),
                "right" => req.bounds_pt.left + (req.max_width_pt - lw).max(0.0),
                _ => req.bounds_pt.left,
            };
            let y = first_baseline_y - (line_i as f32 * step_y);
            let mut text_obj = page
                .objects_mut()
                .create_text_object(
                    PdfPoints::new(x),
                    PdfPoints::new(y),
                    line_text,
                    font_token,
                    PdfPoints::new(req.font_size_pt),
                )
                .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
            let _ = text_obj.set_fill_color(fill_color);
        }
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    Ok(())
}

/// Permanently removes page objects intersecting `areas` and draws black redaction bars.
pub fn apply_redactions_on_page(
    page: &mut PdfPage<'_>,
    areas: &[RectPt],
) -> Result<(), PdfError> {
    if areas.is_empty() {
        return Ok(());
    }

    let mut to_remove: Vec<usize> = Vec::new();
    for (idx, obj) in page.objects().iter().enumerate() {
        let Ok(quad) = obj.bounds() else {
            continue;
        };
        let b = quad.to_rect();
        let intersects = areas.iter().any(|area| {
            b.left().value <= area.right
                && b.right().value >= area.left
                && b.bottom().value <= area.top
                && b.top().value >= area.bottom
        });
        if intersects {
            to_remove.push(idx);
        }
    }

    to_remove.sort_unstable();
    to_remove.reverse();
    for idx in to_remove {
        if let Ok(removed) = page.objects_mut().remove_object_at_index(idx) {
            std::mem::forget(removed);
        }
    }

    for area in areas {
        let rect = PdfRect::new(
            PdfPoints::new(area.bottom),
            PdfPoints::new(area.left),
            PdfPoints::new(area.top),
            PdfPoints::new(area.right),
        );
        let _ = page
            .objects_mut()
            .create_path_object_rect(rect, None, None, Some(PdfColor::BLACK));
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn keeps_table_cells_separate_and_merges_true_paragraphs() {
        let dll = Path::new("bin/pdfium.dll");
        if !dll.exists() {
            return;
        }

        let bindings = Pdfium::bind_to_library(dll).expect("bind pdfium.dll");
        let pdfium: &'static Pdfium = Box::leak(Box::new(Pdfium::new(bindings)));
        let mut doc = pdfium.create_new_pdf().expect("create pdf");
        let font = doc.fonts_mut().helvetica();

        {
            let mut page = doc
                .pages_mut()
                .create_page_at_start(PdfPagePaperSize::a4())
                .expect("create page");

            // Draw table grid lines separating Row 1 and Row 2 and Col 1 (x=95)
            page.objects_mut()
                .create_path_object_line(
                    PdfPoints::new(95.0),
                    PdfPoints::new(660.0),
                    PdfPoints::new(95.0),
                    PdfPoints::new(720.0),
                    PdfColor::BLACK,
                    PdfPoints::new(1.0),
                )
                .unwrap();
            page.objects_mut()
                .create_path_object_line(
                    PdfPoints::new(50.0),
                    PdfPoints::new(690.0),
                    PdfPoints::new(300.0),
                    PdfPoints::new(690.0),
                    PdfColor::BLACK,
                    PdfPoints::new(1.0),
                )
                .unwrap();

            // Row 1 Col 1 & Col 2
            page.objects_mut()
                .create_text_object(PdfPoints::new(65.0), PdfPoints::new(700.0), "1", font, PdfPoints::new(10.0))
                .unwrap();
            page.objects_mut()
                .create_text_object(PdfPoints::new(105.0), PdfPoints::new(700.0), "_____ / DICIEMBRE / 2026", font, PdfPoints::new(10.0))
                .unwrap();

            // Row 2 Col 1 & Col 2
            page.objects_mut()
                .create_text_object(PdfPoints::new(65.0), PdfPoints::new(670.0), "2", font, PdfPoints::new(10.0))
                .unwrap();
            page.objects_mut()
                .create_text_object(PdfPoints::new(105.0), PdfPoints::new(670.0), "_____ / DICIEMBRE / 2026", font, PdfPoints::new(10.0))
                .unwrap();

            // Free paragraph (2 lines, no border between)
            page.objects_mut()
                .create_text_object(PdfPoints::new(72.0), PdfPoints::new(600.0), "Primera linea del parrafo", font, PdfPoints::new(12.0))
                .unwrap();
            page.objects_mut()
                .create_text_object(PdfPoints::new(72.0), PdfPoints::new(584.0), "segunda linea continua", font, PdfPoints::new(12.0))
                .unwrap();

            page.regenerate_content().unwrap();
        }

        let paras = {
            let page = doc.pages().get(0).unwrap();
            extract_paragraphs_from_page(&page).unwrap()
        };

        // Must produce 5 distinct items: "1", "_____ / DICIEMBRE / 2026", "2", "_____ / DICIEMBRE / 2026", and the 2-line paragraph!
        assert_eq!(paras.len(), 5, "Got: {:?}", paras.iter().map(|p| &p.text).collect::<Vec<_>>());
        assert_eq!(paras[0].text, "1");
        assert_eq!(paras[1].text, "_____ / DICIEMBRE / 2026");
        assert_eq!(paras[2].text, "2");
        assert_eq!(paras[3].text, "_____ / DICIEMBRE / 2026");
        assert_eq!(paras[4].text, "Primera linea del parrafo segunda linea continua");

        // Test rendering clean background excluding object index of "1"
        let png_all = render_page_excluding_objects(&mut doc, 0, 600, &[]).unwrap();
        let png_excl = render_page_excluding_objects(&mut doc, 0, 600, &paras[0].object_indices).unwrap();
        assert_ne!(png_all, png_excl, "Excluded text object MUST change rendered pixels!");
        // Also exclude ALL text objects and verify the excluded text is gone from PNG
        let all_text_indices: Vec<u32> = paras.iter().flat_map(|p| p.object_indices.iter().copied()).collect();
        let png_no_text = render_page_excluding_objects(&mut doc, 0, 600, &all_text_indices).unwrap();
        let img_all = image::load_from_memory(&png_all).unwrap().to_rgba8();
        let img_no_text = image::load_from_memory(&png_no_text).unwrap().to_rgba8();
        let dark_all = img_all.pixels().filter(|p| p[0] < 128 && p[1] < 128 && p[2] < 128).count();
        let dark_no_text = img_no_text.pixels().filter(|p| p[0] < 128 && p[1] < 128 && p[2] < 128).count();
        assert!(dark_no_text < dark_all, "Hiding text objects must remove dark text pixels while keeping grid lines!");

        // Test editing only "_____ / DICIEMBRE / 2026" in Row 1 without touching "1" or Row 2
        let edit = ParagraphEditRequest {
            object_indices: paras[1].object_indices.clone(),
            new_text: "01 / DICIEMBRE / 2026".to_string(),
            bounds_pt: paras[1].bounds_pt,
            max_width_pt: paras[1].max_width_pt,
            font_size_pt: paras[1].font_size_pt,
            line_height_pt: paras[1].line_height_pt,
            font_name: paras[1].font_name.clone(),
            is_bold: false,
            is_italic: false,
            color_hex: "#000000".to_string(),
        };
        apply_paragraph_edit_on_doc(&mut doc, 0, &edit).unwrap();

        let paras_after = {
            let page = doc.pages().get(0).unwrap();
            extract_paragraphs_from_page(&page).unwrap()
        };
        let texts: Vec<&str> = paras_after.iter().map(|p| p.text.as_str()).collect();
        assert!(texts.contains(&"1"));
        assert!(texts.contains(&"01 / DICIEMBRE / 2026"));
        assert!(texts.contains(&"2"));
    }
}
