//! The whole conversion as the worker runs it: pre-check, then docxide-pdf. A panic
//! is caught in the worker, but a crash, hang or memory blow-up is what this looks for;
//! run with -timeout and -rss_limit_mb matching the worker's limits (fuzz/README.md).
#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if let Ok((_, pdf)) = novapdf_fuzz::docx::convert(data) {
        assert!(pdf.starts_with(b"%PDF-"));
    }
});
