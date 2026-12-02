use crate::pdf_engine::types::{
    AddTextBoxRequest, EditableParagraph, MoveParagraphRequest, NormalizedRect,
    ParagraphEditRequest, PdfError, RectPt,
};
use pdfium_render::prelude::*;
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
    baseline_y: f32,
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
    baseline_y: f32,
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

fn starts_with_item_prefix(text: &str) -> bool {
    let trimmed = text.trim_start();
    if trimmed.starts_with("• ")
        || trimmed.starts_with("- ")
        || trimmed.starts_with("* ")
        || trimmed.starts_with("▪ ")
        || trimmed.starts_with("– ")
    {
        return true;
    }

    let lower = trimmed.to_ascii_lowercase();
    for kw in [
        "figura ",
        "tabla ",
        "cuadro ",
        "gráfico ",
        "grafico ",
        "anexo ",
        "capítulo ",
        "capitulo ",
        "apéndice ",
        "apendice ",
    ] {
        if lower.starts_with(kw) {
            return true;
        }
    }

    // Numbered section/list markers: "1.", "2.1", "3.2.1 ", "1)", "(1)", "a)"
    let mut chars = trimmed.chars().peekable();
    if matches!(chars.peek(), Some('(')) {
        chars.next();
    }
    let mut saw_digit = false;
    let mut saw_dot = false;
    while let Some(&ch) = chars.peek() {
        if ch.is_ascii_digit() {
            saw_digit = true;
            chars.next();
        } else if ch == '.' && saw_digit {
            saw_dot = true;
            chars.next();
        } else {
            break;
        }
    }
    if saw_digit {
        match chars.peek() {
            Some(')') | Some(':') => return true,
            Some(' ') if saw_dot => return true,
            _ => {}
        }
    }

    false
}

fn has_toc_leader(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.contains("...") || trimmed.contains('…') || trimmed.contains(". . .") {
        return true;
    }
    // Check trailing separated page number after multiple spaces (e.g. "3.1 Tema      5")
    if let Some((head, tail)) = trimmed.rsplit_once("  ") {
        let t = tail.trim();
        if !head.trim().is_empty() && !t.is_empty() && t.len() <= 5 && t.chars().all(|c| c.is_ascii_digit()) {
            return true;
        }
    }
    false
}

fn strip_font_subset_prefix(name: &str) -> String {
    match name.split_once('+') {
        Some((prefix, rest))
            if prefix.len() == 6 && prefix.chars().all(|c| c.is_ascii_uppercase()) =>
        {
            rest.to_string()
        }
        _ => name.to_string(),
    }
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
        let clean_font_name = strip_font_subset_prefix(&font.name());
        let font_lower = clean_font_name.to_ascii_lowercase();
        let font_size = text_obj.scaled_font_size().value.max(4.0);
        let color = obj.fill_color().unwrap_or(PdfColor::BLACK);
        let matrix = obj.matrix().ok();
        let baseline_y = matrix
            .as_ref()
            .map(|m| m.f())
            .filter(|&fy| fy >= rect.bottom().value - font_size * 0.35 && fy <= rect.top().value + font_size * 0.35)
            .unwrap_or(rect.bottom().value + font_size * 0.21);
        let shear_italic = matrix.as_ref().map(|m| m.c().abs() > 0.08).unwrap_or(false);

        frags.push(TextFrag {
            object_index: idx as u32,
            text: raw_text,
            left: rect.left().value,
            right: rect.right().value,
            top: rect.top().value,
            bottom: rect.bottom().value,
            baseline_y,
            font_size,
            font_name: clean_font_name,
            is_bold: is_bold_weight(font.weight())
                || font_lower.contains("bold")
                || font_lower.contains("black")
                || font_lower.contains("heavy")
                || font_lower.contains("semibold")
                || font_lower.contains("demi"),
            is_italic: font.is_italic()
                || shear_italic
                || font_lower.contains("italic")
                || font_lower.contains("oblique"),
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
            let non_overlapping_x = gap >= -ref_size * 0.25;
            let reasonable_x =
                non_overlapping_x && gap <= ref_size * 1.45 && frag.left >= last.left - ref_size * 0.35;
            let blocked_by_line = barriers.has_vertical_between(
                last.right,
                frag.left,
                last.bottom.min(frag.bottom),
                last.top.max(frag.top),
            );
            let label_split = last.text.trim_end().ends_with(':') && gap > ref_size * 0.9;
            let wide_style_split = gap > ref_size * 0.85
                && (last.is_bold != frag.is_bold
                    || last.is_italic != frag.is_italic
                    || base_font_family(&last.font_name) != base_font_family(&frag.font_name));
            let style_compatible =
                (last.font_size - frag.font_size).abs() <= ref_size * 0.25
                    && last.color_hex == frag.color_hex
                    && !wide_style_split;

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
                baseline_y: frag.baseline_y,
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
                let left_aligned = (line.left - prev.left).abs() <= prev.font_size * 0.65;
                let overlap_w = line.right.min(prev.right) - line.left.max(prev.left);
                let min_w = (line.right - line.left).min(prev.right - prev.left).max(1.0);
                let centered_or_overlapping = overlap_w / min_w >= 0.5;
                let same_style = line.color_hex == prev.color_hex
                    && line.is_bold == prev.is_bold
                    && line.is_italic == prev.is_italic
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
                let is_toc_or_item = has_toc_leader(&prev.text)
                    || has_toc_leader(&line.text)
                    || starts_with_item_prefix(&line.text);

                if size_ratio <= 0.06
                    && valid_step
                    && (left_aligned || centered_or_overlapping)
                    && same_style
                    && !blocked_h
                    && !blocked_v
                    && !both_form_labels
                    && !is_short_numeric_row
                    && !is_toc_or_item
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
        let mut line_norm_rects = Vec::with_capacity(acc.lines.len());
        let mut step_sum = 0.0f32;
        let mut step_count = 0usize;

        for (i, line) in acc.lines.iter().enumerate() {
            object_indices.extend_from_slice(&line.object_indices);
            left = left.min(line.left);
            right = right.max(line.right);
            top = top.max(line.top);
            bottom = bottom.min(line.bottom);

            line_norm_rects.push(NormalizedRect {
                left: (line.left / page_width).clamp(0.0, 1.0),
                right: (line.right / page_width).clamp(0.0, 1.0),
                top: (1.0 - (line.top / page_height)).clamp(0.0, 1.0),
                bottom: (1.0 - (line.bottom / page_height)).clamp(0.0, 1.0),
            });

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

        let in_table_cell = barriers.horizontals.iter().any(|h| {
            h.y <= bottom + 1.0 && (bottom - h.y) <= first.font_size * 2.5 && h.x_max >= left && h.x_min <= right
        }) || barriers.verticals.iter().any(|v| {
            v.x > left + 6.0 && (v.x - left) <= page_width * 0.85 && v.y_max >= bottom && v.y_min <= top
        });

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
            line_norm_rects,
            baseline_y_pt: first.baseline_y,
            in_table_cell,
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

enum SavedExcludeState {
    TextMode(usize, PdfPageTextRenderMode),
    Translated(usize),
}

/// Renders the page raw RGBA frame while temporarily hiding `hidden_object_indices`
/// (both text via `PdfPageTextRenderMode::Invisible` and images/paths via temporary translation),
/// preserving all table lines, cell borders, and underlying text completely intact.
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

    let count = page.objects().len();
    let mut saved_states: Vec<SavedExcludeState> = Vec::new();
    for &obj_idx in hidden_object_indices {
        let u = obj_idx as usize;
        if u >= count {
            continue;
        }
        if let Ok(mut obj) = page.objects().get(u) {
            if let Some(text_obj) = obj.as_text_object_mut() {
                let prev_mode = text_obj.render_mode();
                if text_obj
                    .set_render_mode(PdfPageTextRenderMode::Invisible)
                    .is_ok()
                {
                    saved_states.push(SavedExcludeState::TextMode(u, prev_mode));
                }
            } else if obj
                .translate(PdfPoints::new(-50000.0), PdfPoints::new(-50000.0))
                .is_ok()
            {
                saved_states.push(SavedExcludeState::Translated(u));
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

    // Always restore original render modes or exact positions without mutating fill alpha
    if !saved_states.is_empty() {
        for state in saved_states {
            match state {
                SavedExcludeState::TextMode(u, prev_mode) => {
                    if let Ok(mut obj) = page.objects().get(u) {
                        if let Some(text_obj) = obj.as_text_object_mut() {
                            let _ = text_obj.set_render_mode(prev_mode);
                        }
                    }
                }
                SavedExcludeState::Translated(u) => {
                    if let Ok(mut obj) = page.objects().get(u) {
                        let _ = obj.translate(PdfPoints::new(50000.0), PdfPoints::new(50000.0));
                    }
                }
            }
        }
        let _ = page.regenerate_content();
    }

    let (w, h, rgba) = render_data?;
    let mut frame = Vec::with_capacity(8 + rgba.len());
    frame.extend_from_slice(&w.to_le_bytes());
    frame.extend_from_slice(&h.to_le_bytes());
    frame.extend_from_slice(&rgba);

    Ok(frame)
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

    // [regular, bold, italic, bold_italic]
    const FONT_FAMILIES: &[(&[&str], [&str; 4])] = &[
        (&["arial narrow", "arialnarrow", "arialn"], ["ARIALN.TTF", "ARIALNB.TTF", "ARIALNI.TTF", "ARIALNBI.TTF"]),
        (&["calibri light", "calibril"], ["calibril.ttf", "calibrib.ttf", "calibrili.ttf", "calibriz.ttf"]),
        (&["calibri"], ["calibri.ttf", "calibrib.ttf", "calibrii.ttf", "calibriz.ttf"]),
        (&["verdana"], ["verdana.ttf", "verdanab.ttf", "verdanai.ttf", "verdanaz.ttf"]),
        (&["tahoma"], ["tahoma.ttf", "tahomabd.ttf", "tahoma.ttf", "tahomabd.ttf"]),
        (&["segoe"], ["segoeui.ttf", "segoeuib.ttf", "segoeuii.ttf", "segoeuiz.ttf"]),
        (&["trebuchet", "trebuc"], ["trebuc.ttf", "trebucbd.ttf", "trebucit.ttf", "trebucbi.ttf"]),
        (&["georgia"], ["georgia.ttf", "georgiab.ttf", "georgiai.ttf", "georgiaz.ttf"]),
        (&["candara"], ["Candara.ttf", "Candarab.ttf", "Candarai.ttf", "Candaraz.ttf"]),
        (&["consola"], ["consola.ttf", "consolab.ttf", "consolai.ttf", "consolaz.ttf"]),
        (&["times", "serif", "garamond"], ["times.ttf", "timesbd.ttf", "timesi.ttf", "timesbi.ttf"]),
        (&["courier", "mono"], ["cour.ttf", "courbd.ttf", "couri.ttf", "courbi.ttf"]),
    ];

    let style_idx = match (is_bold, is_italic) {
        (false, false) => 0,
        (true, false) => 1,
        (false, true) => 2,
        (true, true) => 3,
    };

    let matched = FONT_FAMILIES
        .iter()
        .find(|(keys, _)| keys.iter().any(|k| lower.contains(k)))
        .map(|(_, files)| files[style_idx])
        .unwrap_or(match (is_bold, is_italic) {
            (true, true) => "arialbi.ttf",
            (true, false) => "arialbd.ttf",
            (false, true) => "ariali.ttf",
            (false, false) => "arial.ttf",
        });

    let fonts_dir = PathBuf::from(r"C:\Windows\Fonts");
    let win_font = fonts_dir.join(matched);
    if win_font.exists() {
        if let Ok(token) = doc.fonts_mut().load_true_type_from_file(&win_font, true) {
            return token;
        }
    }

    let fallback_arial = fonts_dir.join("arial.ttf");
    if fallback_arial.exists() {
        if let Ok(token) = doc.fonts_mut().load_true_type_from_file(&fallback_arial, true) {
            return token;
        }
    }

    let family = base_font_family(font_name);
    if family == "serif" {
        doc.fonts_mut().times_roman()
    } else if family == "mono" {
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
    let wrapped_lines = if req.single_line_no_wrap && !req.new_text.contains('\n') {
        vec![req.new_text.trim_end().to_string()]
    } else {
        wrap_text_lines(
            doc,
            &req.new_text,
            font_token,
            req.font_size_pt,
            req.max_width_pt,
        )
    };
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
        ensure_clean_overlay_stream(&mut page)?;
        let first_baseline_y = if req.baseline_y_pt > 0.0 {
            req.baseline_y_pt
        } else {
            req.bounds_pt.top - (req.font_size_pt * 0.85)
        };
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
            if let Some(t) = text_obj.as_text_object_mut() {
                let _ = t.set_render_mode(PdfPageTextRenderMode::FilledUnstroked);
            }
        }
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    Ok(())
}

/// Normalizes unclosed graphics/clip states in loaded PDF content streams so newly added
/// top-level text/image objects are never clipped or hidden by prior stream operators.
pub fn ensure_clean_overlay_stream(page: &mut PdfPage<'_>) -> Result<(), PdfError> {
    let count = page.objects().len();
    if count == 0 {
        return Ok(());
    }
    let mut objs = Vec::with_capacity(count);
    for _ in 0..count {
        if let Ok(mut obj) = page.objects_mut().remove_object_at_index(0) {
            let _ = obj.transform(1.0, 0.0, 0.0, 1.0, 0.0, 0.0);
            objs.push(obj);
        }
    }
    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    for obj in objs {
        page.objects_mut()
            .add_object(obj)
            .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;
    }
    Ok(())
}

/// Inserts a new Canva-style text box (Title, Subtitle, or Paragraph) onto the page.
pub fn add_text_box_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &AddTextBoxRequest,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let font_token = resolve_font_token(doc, &req.font_name, req.is_bold, req.is_italic);
    let wrapped_lines = if req.single_line_no_wrap && !req.text.contains('\n') {
        vec![req.text.trim_end().to_string()]
    } else {
        wrap_text_lines(
            doc,
            &req.text,
            font_token,
            req.font_size_pt,
            req.max_width_pt,
        )
    };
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

    ensure_clean_overlay_stream(&mut page)?;

    let first_baseline_y = req.y_top_pt - (req.font_size_pt * 0.85);
    let step_y = req
        .line_height_pt
        .filter(|&v| v > 2.0)
        .unwrap_or(req.font_size_pt * 1.25);

    for (line_i, line_text) in wrapped_lines.iter().enumerate() {
        if line_text.is_empty() {
            continue;
        }
        let lw = line_widths.get(line_i).copied().unwrap_or(0.0);
        let x = match align {
            "center" => req.x_pt + ((req.max_width_pt - lw) * 0.5).max(0.0),
            "right" => req.x_pt + (req.max_width_pt - lw).max(0.0),
            _ => req.x_pt,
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
        if let Some(t) = text_obj.as_text_object_mut() {
            let _ = t.set_render_mode(PdfPageTextRenderMode::FilledUnstroked);
        }
    }

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    Ok(())
}

/// Moves an existing paragraph or text box by `(dx_pt, dy_pt)` in PDF points.
pub fn move_paragraph_on_doc(
    doc: &mut PdfDocument<'static>,
    page_index: u32,
    req: &MoveParagraphRequest,
) -> Result<(), PdfError> {
    let idx = u16::try_from(page_index).map_err(|_| PdfError::InvalidPage(page_index))?;
    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    let count = page.objects().len();
    for &obj_idx in &req.object_indices {
        let u = obj_idx as usize;
        if u < count {
            if let Ok(mut obj) = page.objects().get(u) {
                let _ = obj.translate(PdfPoints::new(req.dx_pt), PdfPoints::new(req.dy_pt));
            }
        }
    }

    ensure_clean_overlay_stream(&mut page)?;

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

    ensure_clean_overlay_stream(page)?;

    page.regenerate_content()
        .map_err(|e| PdfError::Pdfium(format!("{e:?}")))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_table_cells_separate_and_merges_true_paragraphs() {
        crate::pdf_engine::run_with_test_pdfium(|pdfium| {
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
        let raw_all = render_page_excluding_objects(&mut doc, 0, 600, &[]).unwrap();
        let raw_excl = render_page_excluding_objects(&mut doc, 0, 600, &paras[0].object_indices).unwrap();
        assert_ne!(raw_all, raw_excl, "Excluded text object MUST change rendered pixels!");
        let all_text_indices: Vec<u32> = paras.iter().flat_map(|p| p.object_indices.iter().copied()).collect();
        let raw_no_text = render_page_excluding_objects(&mut doc, 0, 600, &all_text_indices).unwrap();
        let count_dark = |frame: &[u8]| -> usize {
            frame[8..]
                .chunks_exact(4)
                .filter(|p| p[0] < 128 && p[1] < 128 && p[2] < 128)
                .count()
        };
        assert!(
            count_dark(&raw_no_text) < count_dark(&raw_all),
            "Hiding text objects must remove dark text pixels while keeping grid lines!"
        );

        // Test editing only "_____ / DICIEMBRE / 2026" in Row 1 without touching "1" or Row 2
        let orig_baseline = paras[1].baseline_y_pt;
        let edit = ParagraphEditRequest {
            object_indices: paras[1].object_indices.clone(),
            new_text: "01 / DICIEMBRE / 2026".to_string(),
            bounds_pt: paras[1].bounds_pt,
            baseline_y_pt: orig_baseline,
            single_line_no_wrap: paras[1].in_table_cell,
            max_width_pt: paras[1].max_width_pt,
            font_size_pt: paras[1].font_size_pt,
            line_height_pt: paras[1].line_height_pt,
            font_name: paras[1].font_name.clone(),
            is_bold: false,
            is_italic: false,
            color_hex: "#000000".to_string(),
            align: Some("left".to_string()),
        };
        apply_paragraph_edit_on_doc(&mut doc, 0, &edit).unwrap();

        let paras_after = {
            let page = doc.pages().get(0).unwrap();
            extract_paragraphs_from_page(&page).unwrap()
        };
        let edited = paras_after
            .iter()
            .find(|p| p.text == "01 / DICIEMBRE / 2026")
            .expect("edited cell must exist");
        assert!(
            (edited.baseline_y_pt - orig_baseline).abs() < 0.5,
            "Baseline must not jump! orig={orig_baseline}, new={}",
            edited.baseline_y_pt
        );
        let texts: Vec<&str> = paras_after.iter().map(|p| p.text.as_str()).collect();
        assert!(texts.contains(&"1"));
        assert!(texts.contains(&"2"));

        // Test inserting Canva-style Title and moving it + exact style cloning preservation
        assert_eq!(strip_font_subset_prefix("BCDFEE+ArialNarrow-Bold"), "ArialNarrow-Bold");
        assert_eq!(strip_font_subset_prefix("Arial"), "Arial");

        add_text_box_on_doc(
            &mut doc,
            0,
            &AddTextBoxRequest {
                text: "Mi Título Canva".to_string(),
                x_pt: 150.0,
                y_top_pt: 500.0,
                max_width_pt: 300.0,
                font_size_pt: 22.4,
                font_name: "Calibri".to_string(),
                is_bold: true,
                is_italic: true,
                color_hex: "#1d4ed8".to_string(),
                align: Some("center".to_string()),
                line_height_pt: Some(26.8),
                single_line_no_wrap: true,
            },
        )
        .unwrap();
        let paras_with_title = {
            let page = doc.pages().get(0).unwrap();
            extract_paragraphs_from_page(&page).unwrap()
        };
        let title_para = paras_with_title
            .iter()
            .find(|p| p.text.contains("Mi Título Canva"))
            .expect("title must be extracted");
        assert!((title_para.font_size_pt - 22.4).abs() < 0.25);
        assert!(title_para.is_bold);
        assert!(title_para.is_italic);
        assert_eq!(title_para.color_hex, "#1d4ed8");
        let old_x = title_para.bounds_pt.left;
        move_paragraph_on_doc(
            &mut doc,
            0,
            &MoveParagraphRequest {
                object_indices: title_para.object_indices.clone(),
                dx_pt: 40.0,
                dy_pt: -25.0,
            },
        )
        .unwrap();
        let paras_moved = {
            let page = doc.pages().get(0).unwrap();
            extract_paragraphs_from_page(&page).unwrap()
        };
            let moved_title = paras_moved
                .iter()
                .find(|p| p.text.contains("Mi Título Canva"))
                .unwrap();
            assert!((moved_title.bounds_pt.left - (old_x + 40.0)).abs() < 1.0);
        });
    }

    #[test]
    fn keeps_toc_entries_and_overlapping_inserted_box_separate() {
        crate::pdf_engine::run_with_test_pdfium(|pdfium| {
            let mut doc = pdfium.create_new_pdf().expect("create pdf");
            let font = doc.fonts_mut().helvetica();
            {
                let mut page = doc
                    .pages_mut()
                    .create_page_at_start(PdfPagePaperSize::a4())
                    .expect("create page");
                for (i, line) in [
                    "2.1 Objetivo General .......................... 4",
                    "2.2 Objetivos Específicos ..................... 4",
                    "Figura 1. Arquitectura en capas ............... 9",
                    "Figura 2. Modelo entidad relación ............. 12",
                ]
                .iter()
                .enumerate()
                {
                    page.objects_mut()
                        .create_text_object(
                            PdfPoints::new(72.0),
                            PdfPoints::new(700.0 - i as f32 * 15.0),
                            line,
                            font,
                            PdfPoints::new(11.0),
                        )
                        .unwrap();
                }
                page.regenerate_content().unwrap();
            }

            // Insert independent text box over existing lines
            add_text_box_on_doc(
                &mut doc,
                0,
                &AddTextBoxRequest {
                    text: "Título Flotante".to_string(),
                    x_pt: 120.0,
                    y_top_pt: 695.0,
                    max_width_pt: 200.0,
                    font_size_pt: 11.0,
                    font_name: "Arial".to_string(),
                    is_bold: false,
                    is_italic: false,
                    color_hex: "#000000".to_string(),
                    align: Some("left".to_string()),
                    line_height_pt: None,
                    single_line_no_wrap: true,
                },
            )
            .unwrap();

            let page = doc.pages().get(0).unwrap();
            let paras = extract_paragraphs_from_page(&page).unwrap();
            assert_eq!(paras.len(), 5, "Expected 4 TOC lines + 1 floating box, got: {:?}", paras.iter().map(|p| &p.text).collect::<Vec<_>>());
            assert!(paras.iter().any(|p| p.text == "Título Flotante"));
        });
    }

    #[test]
    fn added_title_renders_visible_dark_pixels_after_save_reload_and_direct_render() {
        crate::pdf_engine::run_with_test_pdfium(|pdfium| {
            let mut doc = pdfium.create_new_pdf().expect("create pdf");
            let font = doc.fonts_mut().helvetica();
            {
                let mut page = doc
                    .pages_mut()
                    .create_page_at_start(PdfPagePaperSize::a4())
                    .expect("create page");
                page.objects_mut()
                    .create_text_object(
                        PdfPoints::new(72.0),
                        PdfPoints::new(620.0),
                        "3.5 API REST",
                        font,
                        PdfPoints::new(14.0),
                    )
                    .unwrap();
                page.regenerate_content().unwrap();
            }

            // Simulate opening an existing saved PDF + hiding/restoring an existing paragraph via render_page_excluding_objects
            let bytes = doc.save_to_bytes().unwrap();
            let mut doc2 = pdfium.load_pdf_from_byte_vec(bytes, None).unwrap();
            let _ = render_page_excluding_objects(&mut doc2, 0, 800, &[0]).unwrap();

            add_text_box_on_doc(
                &mut doc2,
                0,
                &AddTextBoxRequest {
                    text: "HOLA CON TODOS".to_string(),
                    x_pt: 220.0,
                    y_top_pt: 680.0,
                    max_width_pt: 260.0,
                    font_size_pt: 24.0,
                    font_name: "Arial".to_string(),
                    is_bold: true,
                    is_italic: false,
                    color_hex: "#111827".to_string(),
                    align: Some("left".to_string()),
                    line_height_pt: Some(28.0),
                    single_line_no_wrap: true,
                },
            )
            .unwrap();

            let page = doc2.pages().get(0).unwrap();
            let cfg = PdfRenderConfig::new().set_target_width(800);
            let bmp = page.render_with_config(&cfg).unwrap();
            let rgba = bmp.as_rgba_bytes();
            let w = bmp.width() as usize;
            let h = bmp.height() as usize;
            // Check ONLY upper right region (where HOLA CON TODOS sits, above 3.5 API REST)
            let mut upper_dark = 0;
            for y in 0..(h / 3) {
                for x in (w / 3)..w {
                    let i = (y * w + x) * 4;
                    if rgba[i] < 100 && rgba[i + 1] < 100 && rgba[i + 2] < 100 && rgba[i + 3] > 200 {
                        upper_dark += 1;
                    }
                }
            }
            assert!(
                upper_dark > 200,
                "Expected visible dark pixels for HOLA CON TODOS in upper region, got {upper_dark}"
            );
            // Also ensure original "3.5 API REST" restored after render_page_excluding_objects
            let mut left_dark = 0;
            for y in (h / 5)..(h / 2) {
                for x in 0..(w / 3) {
                    let i = (y * w + x) * 4;
                    if rgba[i] < 100 && rgba[i + 1] < 100 && rgba[i + 2] < 100 && rgba[i + 3] > 200 {
                        left_dark += 1;
                    }
                }
            }
            assert!(
                left_dark > 50,
                "Expected restored 3.5 API REST dark pixels after render_page_excluding_objects, got {left_dark}"
            );

            // Simulate an existing PDF page with a clipping/transform wrapper or partial clip stream
            let raw_clipped_pdf = build_pdf_with_raw_stream(
                "q 0 0 200 660 re W n BT /F1 14 Tf 72 620 Td (3.5 API REST) Tj ET Q",
            );
            let mut doc3 = pdfium.load_pdf_from_byte_vec(raw_clipped_pdf, None).unwrap();
            add_text_box_on_doc(
                &mut doc3,
                0,
                &AddTextBoxRequest {
                    text: "HOLA CON TODOS".to_string(),
                    x_pt: 220.0,
                    y_top_pt: 680.0,
                    max_width_pt: 260.0,
                    font_size_pt: 24.0,
                    font_name: "Arial".to_string(),
                    is_bold: true,
                    is_italic: false,
                    color_hex: "#111827".to_string(),
                    align: Some("left".to_string()),
                    line_height_pt: Some(28.0),
                    single_line_no_wrap: true,
                },
            )
            .unwrap();
            let page3 = doc3.pages().get(0).unwrap();
            let bmp3 = page3.render_with_config(&cfg).unwrap();
            let rgba3 = bmp3.as_rgba_bytes();
            let mut upper3 = 0;
            for y in 0..(bmp3.height() as usize / 3) {
                for x in (bmp3.width() as usize / 3)..(bmp3.width() as usize) {
                    let i = (y * bmp3.width() as usize + x) * 4;
                    if rgba3[i] < 100 && rgba3[i + 1] < 100 && rgba3[i + 2] < 100 && rgba3[i + 3] > 200 {
                        upper3 += 1;
                    }
                }
            }
            assert!(upper3 > 200, "Clipped stream test failed: got {upper3}");

            // Test unclosed clip/alpha state or multi-stream page
            let raw_unclosed = build_pdf_with_raw_stream(
                "0 0 200 660 re W n 1 1 1 rg 0 0 595 842 re f 0 0 0 rg BT /F1 14 Tf 72 620 Td (3.5 API REST) Tj ET",
            );
            let mut doc4 = pdfium.load_pdf_from_byte_vec(raw_unclosed, None).unwrap();
            add_text_box_on_doc(
                &mut doc4,
                0,
                &AddTextBoxRequest {
                    text: "HOLA CON TODOS".to_string(),
                    x_pt: 220.0,
                    y_top_pt: 680.0,
                    max_width_pt: 260.0,
                    font_size_pt: 24.0,
                    font_name: "Arial".to_string(),
                    is_bold: true,
                    is_italic: false,
                    color_hex: "#111827".to_string(),
                    align: Some("left".to_string()),
                    line_height_pt: Some(28.0),
                    single_line_no_wrap: true,
                },
            )
            .unwrap();
            let page4 = doc4.pages().get(0).unwrap();
            let bmp4 = page4.render_with_config(&cfg).unwrap();
            let rgba4 = bmp4.as_rgba_bytes();
            let mut upper4 = 0;
            for y in 0..(bmp4.height() as usize / 3) {
                for x in (bmp4.width() as usize / 3)..(bmp4.width() as usize) {
                    let i = (y * bmp4.width() as usize + x) * 4;
                    if rgba4[i] < 100 && rgba4[i + 1] < 100 && rgba4[i + 2] < 100 && rgba4[i + 3] > 200 {
                        upper4 += 1;
                    }
                }
            }
            assert!(upper4 > 200, "Unclosed clip stream test failed: got {upper4}");
        });
    }

    fn build_pdf_with_raw_stream(stream_body: &str) -> Vec<u8> {
        let stream_bytes = stream_body.as_bytes();
        let mut out = Vec::new();
        out.extend_from_slice(b"%PDF-1.4\n");
        let o1 = out.len();
        out.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        let o2 = out.len();
        out.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
        let o3 = out.len();
        out.extend_from_slice(b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n");
        let o4 = out.len();
        out.extend_from_slice(b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");
        let o5 = out.len();
        out.extend_from_slice(format!("5 0 obj\n<< /Length {} >>\nstream\n{stream_body}\nendstream\nendobj\n", stream_bytes.len()).as_bytes());
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 6\n0000000000 65535 f \n{o1:010} 00000 n \n{o2:010} 00000 n \n{o3:010} 00000 n \n{o4:010} 00000 n \n{o5:010} 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes());
        out
    }
}
