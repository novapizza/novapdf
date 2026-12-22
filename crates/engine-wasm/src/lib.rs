//! NovaQuire's PDF engine in a browser. The web version runs this in a Web Worker,
//! next to PDFium's own WASM module, and talks to it with the same requests the
//! desktop host sends its worker process (`novapdf_engine::protocol::Request`).

use novapdf_engine::Engine;
use novapdf_engine::pdf::Lib;
use novapdf_engine::protocol::{Request, Response};
use wasm_bindgen::prelude::*;

/// The engine and the PDFium binding it borrows. One per Web Worker.
#[wasm_bindgen]
pub struct WebEngine {
    engine: Engine<'static>,
}

#[wasm_bindgen]
impl WebEngine {
    /// Binds to PDFium. JavaScript must have loaded PDFium's module and called
    /// `initialize_pdfium_render` first.
    #[wasm_bindgen(constructor)]
    pub fn new() -> Result<WebEngine, JsError> {
        console_error_panic_hook::set_once();
        let lib = Lib::load(None).map_err(|e| JsError::new(&e))?;
        // The worker keeps PDFium for its whole life.
        let lib: &'static Lib = Box::leak(Box::new(lib));
        Ok(WebEngine { engine: Engine::new(lib) })
    }

    /// A font file the engine may write new text with, as if installed.
    #[wasm_bindgen(js_name = addFont)]
    pub fn add_font(&mut self, data: Vec<u8>) {
        self.engine.add_font(data);
    }

    /// One request: `header` is the request as JSON, `payload` its bytes. Returns
    /// `[response JSON, bytes]`, the response being `{status: "ok", result}` or
    /// `{status: "err", message}`.
    pub fn handle(&mut self, header: &str, payload: Vec<u8>) -> js_sys::Array {
        let (response, bytes) = match serde_json::from_str::<Request>(header) {
            Ok(req) => self.engine.respond(req, payload),
            Err(e) => (Response::Err { message: format!("Bad request: {e}") }, Vec::new()),
        };
        let json = serde_json::to_string(&response).unwrap_or_else(|_| r#"{"status":"err","message":"encode"}"#.into());
        let out = js_sys::Array::new();
        out.push(&JsValue::from_str(&json));
        out.push(&js_sys::Uint8Array::from(bytes.as_slice()));
        out
    }
}
