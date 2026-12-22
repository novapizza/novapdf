//! The PDF worker process.
//!
//! Untrusted PDF bytes are only ever parsed here, never in the app process. The worker:
//!   * loads PDFium, then drops privileges (Windows: Low integrity level, process
//!     mitigation policies; the host also places it in a Job Object with a memory cap),
//!   * has no file-system or network duties: documents arrive as bytes over stdin and
//!     results leave as bytes over stdout,
//!   * is killed and restarted by the host if it crashes, hangs or exceeds its limits.
//!
//! The PDF work itself is the engine's (`crates/engine`); this module is the process
//! around it.

use std::io::{self, BufReader, BufWriter};
use std::path::PathBuf;

use novapdf_engine::Engine;
use novapdf_engine::pdf::Lib;
use novapdf_engine::protocol::{Request, Response, read_frame, write_frame};

pub const WORKER_FLAG: &str = "--pdf-worker";

pub fn main() -> ! {
    let mut lib_dir: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        if a == "--pdfium" {
            lib_dir = args.next().map(PathBuf::from);
        }
    }

    let lib = match Lib::load(lib_dir.as_deref()) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[pdf-worker] {e}");
            std::process::exit(2);
        }
    };

    // Everything after this point may handle hostile input.
    crate::sandbox::harden_worker();

    let code = serve(&lib);
    std::process::exit(code);
}

fn serve(lib: &Lib) -> i32 {
    let mut input = BufReader::with_capacity(1 << 16, io::stdin().lock());
    let mut output = BufWriter::with_capacity(1 << 16, io::stdout().lock());
    let mut engine = Engine::new(lib);

    loop {
        let (header, payload) = match read_frame(&mut input) {
            Ok(f) => f,
            Err(_) => return 0, // host closed the pipe
        };
        let (response, out) = match serde_json::from_slice::<Request>(&header) {
            Ok(req) => respond(&mut engine, req, payload),
            Err(e) => (Response::Err { message: format!("Bad request: {e}") }, Vec::new()),
        };
        let header = serde_json::to_vec(&response).unwrap_or_else(|_| b"{\"status\":\"err\",\"message\":\"encode\"}".to_vec());
        if write_frame(&mut output, &header, &out).is_err() {
            return 1;
        }
    }
}

fn respond(engine: &mut Engine, req: Request, payload: Vec<u8>) -> (Response, Vec<u8>) {
    match req {
        #[cfg(windows)]
        Request::OpenShared { doc_id, handle, len, password, turns } => engine.run(|e| {
            // SAFETY: the host duplicated this section handle into our process for
            // this request; `View::open` closes it.
            let view = unsafe { crate::shared::win::View::open(handle, len) }?;
            e.open(doc_id, novapdf_engine::Backing::Borrowed(Box::new(view)), password.as_deref(), turns)
        }),
        req => engine.respond(req, payload),
    }
}
