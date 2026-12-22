# Fuzzing the Word import

Word files are hostile input, like PDFs. These targets feed random bytes, mutated
from real files, to the code that parses them in the worker:

| Target | What it runs | Looks for |
|---|---|---|
| `docx_check` | `novapdf_engine::docx::check`: the pre-check of the zip directory, content types and picture sizes (our code) | any panic |
| `docx_convert` | `novapdf_engine::docx::convert`: the pre-check, then docxide-pdf | crashes, hangs and memory blow-ups (a panic is caught in the worker, but these are not) |

The fuzz crate compiles the engine's own `crates/engine/src/protocol.rs` and
`crates/engine/src/docx.rs` by path (`src/lib.rs`), not the crates: the app and
pdfium-render also build as DLLs, which do not link under the fuzzer's instrumentation.
Keep its `[dependencies]` in step with the engine's when those files gain one.

## Setup (once)

```bash
rustup toolchain install nightly --profile minimal
cargo install cargo-fuzz --locked
```

On Windows, the AddressSanitizer runtime must be on `PATH` when a target runs. It comes
with the MSVC build tools, for example:

```bash
export PATH="/c/Program Files (x86)/Microsoft Visual Studio/2022/BuildTools/VC/Tools/MSVC/<version>/bin/Hostx64/x64:$PATH"
```

(Without it, a target exits at once with `0xc0000135`, `STATUS_DLL_NOT_FOUND`.) The
default sanitizer is needed there: `-s none` does not link on MSVC.

## Run

From `src-tauri/`. Start the corpus from the seed, and add real .docx files of your
own for better coverage. Keep `corpus/` local: it is ignored by git, and real files
may be private.

```bash
mkdir -p fuzz/corpus/docx && cp fuzz/seeds/*.docx fuzz/corpus/docx/

# Our pre-check: fast, run long.
cargo +nightly fuzz run docx_check fuzz/corpus/docx -- -max_len=262144 -max_total_time=900

# The whole conversion, with the worker's limits: 30 s per file, 3 GB of memory.
cargo +nightly fuzz run docx_convert fuzz/corpus/docx -- -max_len=262144 -timeout=30 -rss_limit_mb=3072 -max_total_time=1800
```

The first build takes about ten minutes. A failure is saved to `fuzz/artifacts/<target>/`.
Reproduce it with `cargo +nightly fuzz run <target> <file>`, fix it, and add a test with
the file's bytes (or a smaller case) to `src/worker/docx/tests.rs`.
