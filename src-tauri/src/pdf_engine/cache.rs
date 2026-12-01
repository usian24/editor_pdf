use lru::LruCache;
use std::num::NonZeroUsize;

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
pub struct RenderCacheKey {
    pub doc_id: String,
    pub revision: u64,
    pub page_index: u32,
    pub width_px: u32,
    pub is_thumb: bool,
}

pub struct RenderCache {
    entries: LruCache<RenderCacheKey, Vec<u8>>,
    current_bytes: usize,
    max_bytes: usize,
}

impl RenderCache {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            // Large entry cap; actual eviction is governed by byte budget
            entries: LruCache::new(NonZeroUsize::new(2048).expect("non-zero capacity")),
            current_bytes: 0,
            max_bytes,
        }
    }

    pub fn get(&mut self, key: &RenderCacheKey) -> Option<Vec<u8>> {
        self.entries.get(key).cloned()
    }

    pub fn insert(&mut self, key: RenderCacheKey, data: Vec<u8>) {
        let new_size = data.len();
        if new_size > self.max_bytes {
            return;
        }

        if let Some(prev) = self.entries.pop(&key) {
            self.current_bytes = self.current_bytes.saturating_sub(prev.len());
        }

        while self.current_bytes + new_size > self.max_bytes {
            if let Some((_, evicted)) = self.entries.pop_lru() {
                self.current_bytes = self.current_bytes.saturating_sub(evicted.len());
            } else {
                break;
            }
        }

        self.current_bytes += new_size;
        self.entries.put(key, data);
    }

    pub fn invalidate_doc(&mut self, doc_id: &str) {
        let keys: Vec<RenderCacheKey> = self
            .entries
            .iter()
            .filter(|(k, _)| k.doc_id == doc_id)
            .map(|(k, _)| k.clone())
            .collect();

        for key in keys {
            if let Some(removed) = self.entries.pop(&key) {
                self.current_bytes = self.current_bytes.saturating_sub(removed.len());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_key(page_index: u32) -> RenderCacheKey {
        RenderCacheKey {
            doc_id: "doc1".to_string(),
            revision: 1,
            page_index,
            width_px: 800,
            is_thumb: false,
        }
    }

    #[test]
    fn evicts_oldest_when_byte_budget_exceeded() {
        let mut cache = RenderCache::new(10);
        cache.insert(make_key(0), vec![1; 4]);
        cache.insert(make_key(1), vec![2; 4]);
        cache.insert(make_key(2), vec![3; 4]);

        assert!(cache.get(&make_key(0)).is_none());
        assert!(cache.get(&make_key(1)).is_some());
        assert!(cache.get(&make_key(2)).is_some());
    }

    #[test]
    fn invalidates_all_entries_for_doc() {
        let mut cache = RenderCache::new(100);
        cache.insert(make_key(0), vec![1; 8]);
        cache.insert(make_key(1), vec![2; 8]);
        cache.invalidate_doc("doc1");

        assert!(cache.get(&make_key(0)).is_none());
        assert!(cache.get(&make_key(1)).is_none());
        assert_eq!(cache.current_bytes, 0);
    }
}
