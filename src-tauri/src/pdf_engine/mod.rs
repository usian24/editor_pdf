pub mod annotations;
pub mod cache;
pub mod recovery;
pub mod text_reflow;
pub mod types;
pub mod worker;

pub use types::*;
pub use worker::PdfEngineHandle;

#[cfg(test)]
pub(crate) fn run_with_test_pdfium<F>(f: F)
where
    F: FnOnce(&'static pdfium_render::prelude::Pdfium) + Send + 'static,
{
    use pdfium_render::prelude::Pdfium;
    use std::path::Path;
    use std::sync::{mpsc, OnceLock};

    type Job = Box<dyn FnOnce(&'static Pdfium) + Send>;
    static SENDER: OnceLock<Option<mpsc::Sender<Job>>> = OnceLock::new();

    let tx_opt = SENDER.get_or_init(|| {
        let dll = Path::new("bin/pdfium.dll");
        if !dll.exists() {
            return None;
        }
        let (tx, rx) = mpsc::channel::<Job>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        std::thread::spawn(move || {
            let bindings = match Pdfium::bind_to_library(Path::new("bin/pdfium.dll")) {
                Ok(b) => b,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("bind pdfium.dll: {e:?}")));
                    return;
                }
            };
            let pdfium: &'static Pdfium = Box::leak(Box::new(Pdfium::new(bindings)));
            let _ = ready_tx.send(Ok(()));
            while let Ok(job) = rx.recv() {
                job(pdfium);
            }
        });
        ready_rx.recv().ok()?.ok()?;
        Some(tx)
    });

    let Some(tx) = tx_opt else {
        return;
    };
    let (done_tx, done_rx) = mpsc::channel::<std::thread::Result<()>>();
    tx.send(Box::new(move |pdfium| {
        let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || f(pdfium)));
        let _ = done_tx.send(res);
    }))
    .expect("test pdfium worker alive");
    if let Err(payload) = done_rx.recv().expect("test pdfium worker response") {
        std::panic::resume_unwind(payload);
    }
}
