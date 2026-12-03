//! The worker's own pre-check of a Word file (zip directory, content types, picture
//! sizes): it must never panic, whatever the bytes. Fast, so it gets many runs.
#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let _ = novapdf_fuzz::docx::check(data);
});
