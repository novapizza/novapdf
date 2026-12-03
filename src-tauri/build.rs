fn main() {
    // Windows: the manifest is embedded by the linker (below) instead of by tauri-build,
    // because tauri-build gives it only to the app, and test binaries need it too.
    let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("failed to run the tauri build script");
    embed_manifest();
}

/// Embeds `windows/app.manifest` (Common Controls v6, as tauri-build's default) in every
/// binary: the app and the test binaries. The unit tests link Tauri's mock runtime,
/// which uses the dialog code; without the manifest such a binary exits at once with
/// STATUS_ENTRYPOINT_NOT_FOUND, before any test runs. `/MANIFESTUAC:NO` keeps the
/// linker from adding a UAC section, so the app's manifest stays exactly as it was.
fn embed_manifest() {
    let target_msvc = std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|e| e == "msvc");
    if !target_msvc {
        return;
    }
    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("windows").join("app.manifest");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
}
