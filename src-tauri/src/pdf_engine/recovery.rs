use crate::pdf_engine::types::{PdfError, RecoveryEntry};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

/// Keep crash-recovery drafts for up to 7 days before automatic expiration cleanup.
pub const MAX_RECOVERY_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1000;

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn default_recovery_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("ScarletPDF").join("recovery_cache")
}

fn manifest_path(dir: &Path) -> PathBuf {
    dir.join("manifest.json")
}

fn recovery_id_for_path(original_path: &str) -> String {
    let normalized = original_path.trim().to_ascii_lowercase();
    let mut hasher = DefaultHasher::new();
    normalized.hash(&mut hasher);
    format!("rec_{:016x}", hasher.finish())
}

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), PdfError> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        "{}.{}.tmp",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("recovery"),
        Uuid::new_v4()
    );
    let tmp = target.with_file_name(tmp_name);
    std::fs::write(&tmp, bytes)?;
    if target.exists() {
        let _ = std::fs::remove_file(target);
    }
    if let Err(err) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(PdfError::Io(err));
    }
    Ok(())
}

fn read_manifest_raw(dir: &Path) -> Vec<RecoveryEntry> {
    let path = manifest_path(dir);
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<RecoveryEntry>>(&text).unwrap_or_default()
}

fn save_manifest(dir: &Path, entries: &[RecoveryEntry]) -> Result<(), PdfError> {
    std::fs::create_dir_all(dir)?;
    let json = serde_json::to_vec_pretty(entries)
        .map_err(|e| PdfError::Worker(format!("Error serializando manifest de recuperación: {e}")))?;
    write_atomic(&manifest_path(dir), &json)
}

pub fn list_entries_in(dir: &Path, now_ms: u64, max_age_ms: u64) -> Result<Vec<RecoveryEntry>, PdfError> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let raw = read_manifest_raw(dir);
    let mut valid = Vec::with_capacity(raw.len());
    let mut changed = false;

    for entry in raw {
        let age = now_ms.saturating_sub(entry.updated_at_ms);
        let rec_path = Path::new(&entry.recovery_path);
        if age > max_age_ms || !rec_path.exists() {
            changed = true;
            if rec_path.exists() {
                let _ = std::fs::remove_file(rec_path);
            }
            continue;
        }
        valid.push(entry);
    }

    valid.sort_by(|a, b| b.updated_at_ms.cmp(&a.updated_at_ms));
    if changed {
        save_manifest(dir, &valid)?;
    }
    Ok(valid)
}

pub fn list_entries() -> Result<Vec<RecoveryEntry>, PdfError> {
    list_entries_in(&default_recovery_dir(), now_epoch_ms(), MAX_RECOVERY_AGE_MS)
}

pub fn upsert_snapshot_in(
    dir: &Path,
    original_path: &str,
    file_name: &str,
    page_count: u32,
    revision: u64,
    pdf_bytes: &[u8],
    now_ms: u64,
) -> Result<RecoveryEntry, PdfError> {
    std::fs::create_dir_all(dir)?;
    let rec_id = recovery_id_for_path(original_path);
    let rec_pdf_path = dir.join(format!("{rec_id}.pdf"));
    write_atomic(&rec_pdf_path, pdf_bytes)?;

    let entry = RecoveryEntry {
        recovery_id: rec_id.clone(),
        original_path: original_path.to_string(),
        file_name: file_name.to_string(),
        recovery_path: rec_pdf_path.to_string_lossy().to_string(),
        updated_at_ms: now_ms,
        page_count,
        revision,
    };

    let mut entries = list_entries_in(dir, now_ms, MAX_RECOVERY_AGE_MS)?;
    entries.retain(|e| e.recovery_id != rec_id);
    entries.insert(0, entry.clone());
    save_manifest(dir, &entries)?;
    Ok(entry)
}

pub fn upsert_snapshot(
    original_path: &str,
    file_name: &str,
    page_count: u32,
    revision: u64,
    pdf_bytes: &[u8],
) -> Result<RecoveryEntry, PdfError> {
    upsert_snapshot_in(
        &default_recovery_dir(),
        original_path,
        file_name,
        page_count,
        revision,
        pdf_bytes,
        now_epoch_ms(),
    )
}

pub fn get_entry(recovery_id: &str) -> Result<Option<RecoveryEntry>, PdfError> {
    let entries = list_entries()?;
    Ok(entries.into_iter().find(|e| e.recovery_id == recovery_id))
}

pub fn remove_by_id_in(dir: &Path, recovery_id: &str) -> Result<(), PdfError> {
    if !dir.exists() {
        return Ok(());
    }
    let mut entries = read_manifest_raw(dir);
    let mut removed_paths = Vec::new();
    entries.retain(|e| {
        if e.recovery_id == recovery_id {
            removed_paths.push(e.recovery_path.clone());
            false
        } else {
            true
        }
    });
    for p in removed_paths {
        let _ = std::fs::remove_file(p);
    }
    save_manifest(dir, &entries)
}

pub fn remove_by_id(recovery_id: &str) -> Result<(), PdfError> {
    remove_by_id_in(&default_recovery_dir(), recovery_id)
}

pub fn remove_by_original_path(original_path: &str) -> Result<(), PdfError> {
    let rec_id = recovery_id_for_path(original_path);
    remove_by_id(&rec_id)
}

pub fn clear_all_in(dir: &Path) -> Result<(), PdfError> {
    if !dir.exists() {
        return Ok(());
    }
    let entries = read_manifest_raw(dir);
    for e in entries {
        let _ = std::fs::remove_file(&e.recovery_path);
    }
    let mp = manifest_path(dir);
    if mp.exists() {
        let _ = std::fs::remove_file(mp);
    }
    Ok(())
}

pub fn clear_all() -> Result<(), PdfError> {
    clear_all_in(&default_recovery_dir())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_lists_expires_and_removes_recovery_entries_atomically() {
        let dir = std::env::temp_dir().join(format!("scarlet_rec_test_{}", Uuid::new_v4()));
        let t0 = 1_700_000_000_000u64;

        let e1 = upsert_snapshot_in(
            &dir,
            "C:\\Docs\\Informe.pdf",
            "Informe.pdf",
            3,
            5,
            b"%PDF-1.7 test-bytes-v1",
            t0,
        )
        .expect("upsert recovery 1");
        assert!(Path::new(&e1.recovery_path).exists());

        // Overwrite same path atomically (same recovery_id, newer revision)
        let e1_v2 = upsert_snapshot_in(
            &dir,
            "c:\\docs\\informe.pdf",
            "Informe.pdf",
            4,
            8,
            b"%PDF-1.7 test-bytes-v2",
            t0 + 5_000,
        )
        .expect("upsert recovery 1 v2");
        assert_eq!(e1.recovery_id, e1_v2.recovery_id);

        // Second expired entry
        let e2 = upsert_snapshot_in(
            &dir,
            "C:\\Docs\\Viejo.pdf",
            "Viejo.pdf",
            1,
            2,
            b"%PDF-1.7 old-bytes",
            t0,
        )
        .expect("upsert recovery 2");

        // At t0 + MAX_RECOVERY_AGE_MS + 10s, e2 is expired while e1_v2 (updated at t0 + 5s? Let's test exact boundary!)
        let check_now = t0 + MAX_RECOVERY_AGE_MS + 1_000;
        let active = list_entries_in(&dir, check_now, MAX_RECOVERY_AGE_MS).expect("list active");
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].recovery_id, e1_v2.recovery_id);
        assert_eq!(active[0].revision, 8);
        assert!(!Path::new(&e2.recovery_path).exists(), "expired file must be purged");

        remove_by_id_in(&dir, &e1_v2.recovery_id).expect("remove recovery");
        let after_del = list_entries_in(&dir, check_now, MAX_RECOVERY_AGE_MS).expect("list after del");
        assert!(after_del.is_empty());
        assert!(!Path::new(&e1_v2.recovery_path).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
