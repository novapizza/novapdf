// Builds the PDF engine for the web version into web/engine/:
//   * novapdf_engine_wasm.js + _bg.wasm: crates/engine-wasm compiled to WebAssembly,
//     with wasm-bindgen's glue for a classic Web Worker (`--target no-modules`),
//     then through binaryen's wasm-opt;
//   * pdfium.js + pdfium.wasm: PDFium's own WebAssembly build, the same release the
//     desktop app pins (scripts/fetch-pdfium.mjs), checked against a pinned SHA-256;
//   * licenses/: the notices of PDFium and the libraries built into it;
//   * fonts/: Noto Sans, Serif and Sans Mono (Latin, Greek, Cyrillic, Vietnamese),
//     static TrueType, from notofonts/latin-greek-cyrillic, checked against pinned
//     SHA-256s, with their license (OFL.txt). A browser has no installed fonts:
//     the site loads one of these into the engine when new text needs it;
//   * fonts/NotoSans{JP,KR,SC,TC}-Regular.ttf: Noto Sans for Japanese, Korean and
//     Chinese, from google/fonts at a pinned commit. Those are variable fonts whose
//     default is Thin, and PDF viewers draw only a font's default, so each is cut to
//     a static Regular with fontTools' instancer (Python; `pip install fonttools`).
//     Their license is OFL-CJK.txt. The site loads one only when text in its script
//     is drawn.
//
// Needs the wasm32-unknown-unknown Rust target and wasm-bindgen-cli at the version in
// Cargo.lock:
//   rustup target add wasm32-unknown-unknown
//   cargo install wasm-bindgen-cli --version <version> --locked
//
// The CJK fonts also need Python with fontTools: pip install fonttools
//
// Usage: node scripts/build-web-engine.mjs [--debug]

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PDFIUM_RELEASE = "chromium/8125";
const PDFIUM_WASM = {
  asset: "pdfium-wasm.tgz",
  sha256: "77db4ef8c9ab0ecef2af659fe7d407279a0ebacff4cfcc1b3cc28160be2abfbd",
};

// Static TrueType only: PDFium embeds whole TrueType files, not CFF or collections.
// GitHub publishes no digest for two of these, so the hashes were taken from the
// downloads (22 December 2026) and pin those bytes from now on.
const FONT_RELEASES = [
  {
    tag: "NotoSans-v2.015",
    sha256: "0c34df072a3fa7efbb7cbf34950e1f971a4447cffe365d3a359e2d4089b958f5",
    files: ["Regular", "Bold", "Italic", "BoldItalic"].map((s) => `NotoSans/unhinted/ttf/NotoSans-${s}.ttf`),
  },
  {
    tag: "NotoSerif-v2.015",
    sha256: "0e9a43c8a4b94ac76f55069ed1d7385bbcaf6b99527a94deb5619e032b7e76c1",
    files: ["Regular", "Bold", "Italic", "BoldItalic"].map((s) => `NotoSerif/unhinted/ttf/NotoSerif-${s}.ttf`),
  },
  {
    tag: "NotoSansMono-v2.015",
    sha256: "0ae8a469e7a4bcd2be9c340c3327c8caeb8455bc28d708a70ec3a7a824b8d455",
    files: ["Regular", "Bold"].map((s) => `NotoSansMono/unhinted/ttf/NotoSansMono-${s}.ttf`),
  },
];

// Variable TrueType from google/fonts, pinned to a commit and to the bytes.
const CJK_COMMIT = "ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9";
const CJK_FONTS = [
  { dir: "notosansjp", name: "NotoSansJP", sha256: "c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f" },
  { dir: "notosanskr", name: "NotoSansKR", sha256: "194018e6b2b293a7964f037b25c0249ce1418bc9ab3c971060a03aa57861e252" },
  { dir: "notosanssc", name: "NotoSansSC", sha256: "a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da" },
  { dir: "notosanstc", name: "NotoSansTC", sha256: "864727d210d54f2537bbe23b3a839436c3992af72de9322af5270897246bd44f" },
];

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "web", "engine");
const debug = process.argv.includes("--debug");

// The browser and the desktop must run the same PDFium, which the engine's
// pdfium-render feature targets.
const desktop = readFileSync(join(root, "scripts", "fetch-pdfium.mjs"), "utf8").match(/PDFIUM_RELEASE = "([^"]+)"/)?.[1];
if (desktop !== PDFIUM_RELEASE) {
  console.error(`[web-engine] PDFium ${PDFIUM_RELEASE} here, ${desktop} in fetch-pdfium.mjs: bump both together.`);
  process.exit(1);
}

function run(cmd, args) {
  execFileSync(cmd, args, { cwd: root, stdio: "inherit" });
}

function wasmBindgenVersion() {
  const lock = readFileSync(join(root, "Cargo.lock"), "utf8");
  return lock.match(/name = "wasm-bindgen"\r?\nversion = "([^"]+)"/)?.[1];
}

mkdirSync(outDir, { recursive: true });

// 1. The engine.
const profile = debug ? "debug" : "release";
run("cargo", ["build", "-p", "novapdf-engine-wasm", "--target", "wasm32-unknown-unknown", ...(debug ? [] : ["--release"])]);
const want = wasmBindgenVersion();
let have = "";
try {
  have = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" }).trim().split(" ")[1];
} catch {
  // Not installed: the message below says how.
}
if (have !== want) {
  console.error(`[web-engine] wasm-bindgen ${want} is needed (found ${have || "none"}):`);
  console.error(`  cargo install wasm-bindgen-cli --version ${want} --locked`);
  process.exit(1);
}
const built = join(root, "src-tauri", "target", "wasm32-unknown-unknown", profile, "novapdf_engine_wasm.wasm");
run("wasm-bindgen", ["--target", "no-modules", "--no-typescript", "--out-dir", outDir, built]);
// Smaller to download: binaryen's optimiser (an npm dev dependency) takes about 7% off
// the engine compressed. The features are the ones Rust's wasm32 target enables.
// PDFium's own build gains nothing from it.
if (!debug) {
  const engineWasm = join(outDir, "novapdf_engine_wasm_bg.wasm");
  const features = ["bulk-memory", "nontrapping-float-to-int", "sign-ext", "mutable-globals", "reference-types", "multivalue"];
  run(process.execPath, [join(root, "node_modules", "binaryen", "bin", "wasm-opt"), "-O3", ...features.map((f) => `--enable-${f}`), engineWasm, "-o", engineWasm]);
}

// 2. PDFium, unless this release is already there.
const stampFile = join(outDir, "PDFIUM_VERSION");
const present =
  existsSync(join(outDir, "pdfium.wasm")) &&
  existsSync(join(outDir, "pdfium.js")) &&
  existsSync(stampFile) &&
  readFileSync(stampFile, "utf8").trim() === PDFIUM_RELEASE;
if (present) {
  console.log(`[web-engine] PDFium ${PDFIUM_RELEASE} already present.`);
} else {
  const work = mkdtempSync(join(tmpdir(), "novapdf-pdfium-wasm-"));
  try {
    const url = `https://github.com/bblanchon/pdfium-binaries/releases/download/${encodeURIComponent(PDFIUM_RELEASE)}/${PDFIUM_WASM.asset}`;
    console.log(`[web-engine] Downloading ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== PDFIUM_WASM.sha256) {
      throw new Error(`SHA-256 mismatch for ${PDFIUM_WASM.asset}: expected ${PDFIUM_WASM.sha256}, got ${actual}`);
    }
    writeFileSync(join(work, PDFIUM_WASM.asset), bytes);
    execFileSync("tar", ["-xzf", PDFIUM_WASM.asset], { cwd: work, stdio: "inherit" });
    copyFileSync(join(work, "lib", "pdfium.js"), join(outDir, "pdfium.js"));
    copyFileSync(join(work, "lib", "pdfium.wasm"), join(outDir, "pdfium.wasm"));
    const licenses = join(outDir, "licenses");
    rmSync(licenses, { recursive: true, force: true });
    cpSync(join(work, "licenses"), licenses, { recursive: true });
    if (existsSync(join(work, "LICENSE"))) copyFileSync(join(work, "LICENSE"), join(licenses, "pdfium-binaries.txt"));
    writeFileSync(stampFile, `${PDFIUM_RELEASE}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
// 3. Fonts, unless these releases are already there.
async function download(url, sha256, to) {
  console.log(`[web-engine] Downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha256) throw new Error(`SHA-256 mismatch for ${url}: expected ${sha256}, got ${actual}`);
  writeFileSync(to, bytes);
}

/** Unpacks the named entries of a zip into `dir`: unzip where there is one (Linux,
 *  macOS), else tar (Windows' tar reads zips). */
function unpack(zip, entries, dir) {
  try {
    execFileSync("unzip", ["-o", "-q", zip, ...entries, "-d", dir], { stdio: "inherit" });
  } catch {
    execFileSync("tar", ["-xf", zip, "-C", dir, ...entries], { stdio: "inherit" });
  }
}

const fontsDir = join(outDir, "fonts");
const fontsStamp = join(fontsDir, "VERSION");
const fontsWanted = FONT_RELEASES.map((r) => r.tag).join(" ");
const fontsPresent =
  existsSync(fontsStamp) &&
  readFileSync(fontsStamp, "utf8").trim() === fontsWanted &&
  FONT_RELEASES.every((r) => r.files.every((f) => existsSync(join(fontsDir, f.split("/").pop()))));
if (fontsPresent) {
  console.log("[web-engine] Fonts already present.");
} else {
  const work = mkdtempSync(join(tmpdir(), "novapdf-fonts-"));
  try {
    rmSync(fontsDir, { recursive: true, force: true });
    mkdirSync(fontsDir, { recursive: true });
    for (const r of FONT_RELEASES) {
      const zip = join(work, `${r.tag}.zip`);
      await download(`https://github.com/notofonts/latin-greek-cyrillic/releases/download/${r.tag}/${r.tag}.zip`, r.sha256, zip);
      const into = join(work, r.tag);
      mkdirSync(into, { recursive: true });
      unpack(zip, [...r.files, "OFL.txt"], into);
      for (const f of r.files) copyFileSync(join(into, f), join(fontsDir, f.split("/").pop()));
      copyFileSync(join(into, "OFL.txt"), join(fontsDir, "OFL.txt"));
    }
    writeFileSync(fontsStamp, `${fontsWanted}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// 4. CJK fonts, unless these are already there.
const cjkStamp = join(fontsDir, "CJK_VERSION");
const cjkPresent =
  existsSync(cjkStamp) &&
  readFileSync(cjkStamp, "utf8").trim() === CJK_COMMIT &&
  existsSync(join(fontsDir, "OFL-CJK.txt")) &&
  CJK_FONTS.every((f) => existsSync(join(fontsDir, `${f.name}-Regular.ttf`)));
if (cjkPresent) {
  console.log("[web-engine] CJK fonts already present.");
} else {
  try {
    execFileSync("python", ["-I", "-c", "import fontTools.varLib.instancer"], { stdio: "ignore" });
  } catch {
    console.error("[web-engine] The CJK fonts need Python with fontTools: pip install fonttools");
    process.exit(1);
  }
  const work = mkdtempSync(join(tmpdir(), "novapdf-cjk-"));
  try {
    const raw = (path) => `https://raw.githubusercontent.com/google/fonts/${CJK_COMMIT}/ofl/${path}`;
    // The instancer, passed inline: no code is read from the temporary folder.
    const instance = [
      "import sys",
      "from fontTools.ttLib import TTFont",
      "from fontTools.varLib import instancer",
      "font = instancer.instantiateVariableFont(TTFont(sys.argv[1]), {'wght': 400}, updateFontNames=True)",
      "font.save(sys.argv[2])",
    ].join("\n");
    for (const f of CJK_FONTS) {
      const dir = join(work, f.name);
      mkdirSync(dir);
      const variable = join(dir, "variable.ttf");
      await download(raw(`${f.dir}/${f.name}%5Bwght%5D.ttf`), f.sha256, variable);
      console.log(`[web-engine] Cutting ${f.name} to Regular`);
      execFileSync("python", ["-I", "-c", instance, variable, join(fontsDir, `${f.name}-Regular.ttf`)], { stdio: "inherit" });
    }
    // One license for the four (Adobe's copyright, SIL OFL 1.1).
    const res = await fetch(raw("notosansjp/OFL.txt"));
    if (!res.ok) throw new Error(`HTTP ${res.status} for the CJK fonts' license`);
    writeFileSync(join(fontsDir, "OFL-CJK.txt"), Buffer.from(await res.arrayBuffer()));
    writeFileSync(cjkStamp, `${CJK_COMMIT}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

console.log(`[web-engine] Ready in ${outDir}`);
