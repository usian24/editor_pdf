use crate::pdf_engine::types::{
    EditableParagraph, NormalizedRect, ParagraphEditRequest, PdfError, RectPt,
};
use pdfium_render::prelude::*;
use std::path::PathBuf;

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

/// Extracts text objects from a PDF page and reconstructs continuous, editable paragraphs
/// instead of exposing fragmented single-line/kerning blocks.
pub fn extract_paragraphs_from_page(
    page: &PdfPage<'_>,
) -> Result<Vec<EditableParagraph>, PdfError> {
    let page_width = page.width().value.max(1.0);
    let page_height = page.height().value.max(1.0);

    let mut frags: Vec<TextFrag> = Vec::new();
    for (idx, obj) in page.objects().iter().enumerate() {
        let PdfPageObject::Text(text_obj) = &obj else {
            continue;
        };
        let raw_text = text_obj.text();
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

    // Step 1: Merge fragments into visual lines
    let mut lines: Vec<TextLine> = Vec::new();
    for frag in frags {
        let mut merged = false;
        if let Some(last) = lines.last_mut() {
            let ref_size = last.font_size.max(frag.font_size);
            let same_baseline = (last.mid_y() - frag.mid_y()).abs() <= ref_size * 0.45;
            let gap = frag.left - last.right;
            let reasonable_x = gap <= ref_size * 3.2 && frag.left >= last.left - ref_size * 0.5;

            if same_baseline && reasonable_x {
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

    // Step 2: Cluster lines into continuous paragraphs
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
                let valid_step = vertical_step >= prev.font_size * 0.65
                    && vertical_step <= prev.font_size * 2.15;
                let left_aligned = (line.left - prev.left).abs() <= prev.font_size * 2.5;
                let overlap_w = line.right.min(prev.right) - line.left.max(prev.left);
                let min_w = (line.right - line.left).min(prev.right - prev.left).max(1.0);
                let centered_or_overlapping = overlap_w / min_w >= 0.45;
                let same_color = line.color_hex == prev.color_hex;

                if size_ratio <= 0.18
                    && valid_step
                    && (left_aligned || centered_or_overlapping)
                    && same_color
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

                // Handle hyphenated word wrap cleanly or join lines with a space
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

        // For single-line titles/sentences, allow natural word-wrap up to the right page margin
        let box_width = (right - left).max(40.0);
        let right_margin_width = (page_width - left - 36.0).max(box_width);
        let max_width_pt = if acc.lines.len() == 1 && box_width < page_width * 0.55 {
            right_margin_width
        } else {
            box_width.max(120.0)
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

    // Fallback to Arial Unicode or built-in Helvetica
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

/// Replaces the original text objects of a paragraph with newly reflowed, Unicode-safe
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

    let mut page = doc
        .pages()
        .get(idx)
        .map_err(|_| PdfError::InvalidPage(page_index))?;

    // Remove original objects in descending index order so remaining indices stay valid
    let mut indices = req.object_indices.clone();
    indices.sort_unstable();
    indices.dedup();
    indices.reverse();

    for obj_idx in indices {
        let count = page.objects().len();
        if (obj_idx as usize) < count {
            let _ = page.objects_mut().remove_object_at_index(obj_idx as usize);
        }
    }

    if !req.new_text.trim().is_empty() {
        let start_x = req.bounds_pt.left;
        // Baseline of first line sits roughly 0.85 * font_size below top of bounding box
        let first_baseline_y = req.bounds_pt.top - (req.font_size_pt * 0.85);
        let step_y = req.line_height_pt.max(req.font_size_pt * 1.12);

        for (line_i, line_text) in wrapped_lines.iter().enumerate() {
            if line_text.is_empty() {
                continue;
            }
            let y = first_baseline_y - (line_i as f32 * step_y);
            let mut text_obj = page
                .objects_mut()
                .create_text_object(
                    PdfPoints::new(start_x),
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
        let _ = page.objects_mut().remove_object_at_index(idx);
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
    fn merges_fragments_into_paragraph_and_rewrites_with_unicode() {
        let dll = Path::new("bin/pdfium.dll");
        if !dll.exists() {
            // Skip gracefully if run outside src-tauri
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
            page.objects_mut()
                .create_text_object(
                    PdfPoints::new(72.0),
                    PdfPoints::new(750.0),
                    "Ho",
                    font,
                    PdfPoints::new(12.0),
                )
                .unwrap();
            page.objects_mut()
                .create_text_object(
                    PdfPoints::new(87.0),
                    PdfPoints::new(750.0),
                    "la mundo",
                    font,
                    PdfPoints::new(12.0),
                )
                .unwrap();
            page.objects_mut()
                .create_text_object(
                    PdfPoints::new(72.0),
                    PdfPoints::new(734.0),
                    "segunda linea",
                    font,
                    PdfPoints::new(12.0),
                )
                .unwrap();
            page.regenerate_content().unwrap();
        }

        let paras = {
            let page = doc.pages().get(0).unwrap();
            extract_paragraphs_from_page(&page).unwrap()
        };

        assert_eq!(paras.len(), 1, "should merge 3 fragments across 2 lines into 1 continuous paragraph");
        assert!(paras[0].text.contains("Hola mundo"));
        assert!(paras[0].text.contains("segunda linea"));

        let edit = ParagraphEditRequest {
            object_indices: paras[0].object_indices.clone(),
            new_text: "Texto fluido editado con ñ, áéíóú y salto automático de línea en el párrafo.".to_string(),
            bounds_pt: paras[0].bounds_pt,
            max_width_pt: 200.0,
            font_size_pt: paras[0].font_size_pt,
            line_height_pt: paras[0].line_height_pt,
            font_name: paras[0].font_name.clone(),
            is_bold: false,
            is_italic: false,
            color_hex: "#112233".to_string(),
        };

        apply_paragraph_edit_on_doc(&mut doc, 0, &edit).unwrap();

        let page = doc.pages().get(0).unwrap();
        let page_text = page.text().unwrap().all();
        assert!(page_text.contains("Texto fluido editado"));
        assert!(page_text.contains("ñ"));
        assert!(page_text.contains("áéíóú"));
        assert!(!page_text.contains("Hola mundo"));
    }
}
