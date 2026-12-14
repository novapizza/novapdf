// Writes the PDFs the E2E tests open. No dependencies: the files are written by hand
// so every byte the app sees is known.
//
//   node e2e/fixtures/make-pdfs.mjs <outDir>
//
// sample.pdf  3 Letter pages. Page 1: a heading and two wrapped paragraphs. Every page
//             carries a watermark tagged as NovaQuire writes it (/Artifact /Subtype (Watermark)).
// second.pdf  2 A4 pages with one line each (for merging).
// spec-watermark.pdf  1 page, watermark tagged with a name /Subtype /Watermark.
// untagged-watermark.pdf  2 pages, each with a line of text and the same untagged,
//             light grey, diagonal watermark across the page (UNTAGGED.watermark).
// outlined.pdf  4 pages with a two-level outline (bookmarks), see OUTLINED.
// protected.pdf  sample.pdf's first page, encrypted (RC4 128-bit, revision 3) with the
//             open password PROTECTED.password. Encrypted here by hand, independently
//             of the app's own encryption code.
// photo.pdf   1 Letter page: a heading and a busy 1200 x 900 picture drawn 4 x 3 inches,
//             about 300 ppi (for Compress), see PHOTO.
// not-a.pdf   Text with a .pdf name (must be rejected).
// letter.docx  A two-page Word file (Letter size, a page break between two paragraphs),
//             see LETTER. A stored zip written by hand, like the PDFs.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);

/**
 * Builds a PDF from page content streams. Fonts: F1 Helvetica, F2 Helvetica-Bold.
 * `outline`: bookmarks `{ title, page?, y?, uri?, open?, children? }`, where `page` is
 * a 0-based page index and `y` is in PDF space (from the bottom).
 * `images`: RGB pictures `{ name, width, height, pixels }` in every page's resources.
 */
export function buildPdf(pages, { width = 612, height = 792, outline = null, encrypt = null, images = [] } = {}) {
  const objs = []; // index i → object number i + 1
  const add = (body) => objs.push(body) && objs.length;

  const catalog = add(null); // filled in below
  const pagesObj = add(null);
  const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const gs = add("<< /Type /ExtGState /ca 0.3 /CA 0.3 >>");
  const sec = encrypt ? standardSecurity(encrypt.user, encrypt.owner) : null;
  if (sec && images.length) throw new Error("buildPdf: pictures are not encrypted; do not combine");
  const xobjects = images.map((im) => {
    const data = deflateSync(im.pixels).toString("latin1");
    const n = add(
      `<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceRGB ` +
        `/BitsPerComponent 8 /Filter /FlateDecode /Length ${Buffer.byteLength(data, "latin1")} >>\nstream\n${data}\nendstream`,
    );
    return `/${im.name} ${n} 0 R`;
  });
  const xobjectRes = xobjects.length ? ` /XObject << ${xobjects.join(" ")} >>` : "";
  const kids = pages.map((content) => {
    // Encrypted files encrypt each stream with a key made from its object number.
    const n = objs.length + 1;
    const data = sec ? rc4(sec.objectKey(n), Buffer.from(content, "latin1")).toString("latin1") : content;
    const stream = add(`<< /Length ${Buffer.byteLength(data, "latin1")} >>\nstream\n${data}\nendstream`);
    return add(
      `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${width} ${height}] ` +
        `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> /ExtGState << /GS1 ${gs} 0 R >>${xobjectRes} >> ` +
        `/Contents ${stream} 0 R >>`,
    );
  });
  if (sec && outline) throw new Error("buildPdf: outline titles are not encrypted; do not combine");
  const outlines = outline ? addOutline(add, objs, outline, kids) : null;
  const encryptObj = sec ? add(sec.dict) : null;
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R${outlines ? ` /Outlines ${outlines} 0 R` : ""} >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  let out = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  const extra = sec ? ` /Encrypt ${encryptObj} 0 R /ID [<${sec.id.toString("hex")}> <${sec.id.toString("hex")}>]` : "";
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R${extra} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const md5 = (...parts) => {
  const h = createHash("md5");
  for (const p of parts) h.update(p);
  return h.digest();
};

/** RC4, which Node's OpenSSL no longer offers. */
function rc4(key, data) {
  const s = [...Array(256).keys()];
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

/**
 * The PDF standard security handler, revision 3 (RC4, 128-bit key), as in ISO 32000-1
 * §7.6.3: algorithms 2 (file key), 3 (O entry) and 5 (U entry). All permissions granted.
 */
function standardSecurity(user, owner) {
  const PAD = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");
  const pad = (pw) => Buffer.concat([Buffer.from(pw, "latin1"), PAD]).subarray(0, 32);
  const xorKey = (key, i) => Buffer.from(key.map((b) => b ^ i));
  const P = -4;
  const id = md5("novapdf-e2e-protected");

  // O: the user password padded, encrypted with a key from the owner password.
  let h = md5(pad(owner));
  for (let i = 0; i < 50; i++) h = md5(h);
  let o = rc4(h, pad(user));
  for (let i = 1; i <= 19; i++) o = rc4(xorKey(h, i), o);

  // The file key, from the user password, O, P and the file ID.
  const p = Buffer.alloc(4);
  p.writeInt32LE(P);
  let key = md5(pad(user), o, p, id);
  for (let i = 0; i < 50; i++) key = md5(key);

  // U: the padding hashed with the file ID, encrypted 20 times, then 16 arbitrary bytes.
  let u = rc4(key, md5(PAD, id));
  for (let i = 1; i <= 19; i++) u = rc4(xorKey(key, i), u);
  u = Buffer.concat([u, Buffer.alloc(16)]);

  return {
    id,
    dict: `<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${P} /O <${o.toString("hex")}> /U <${u.toString("hex")}> >>`,
    /** The key for one object's strings and streams (generation 0). */
    objectKey: (n) => md5(key, Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, 0, 0])).subarray(0, 16),
  };
}

/** protected.pdf: its password, and the heading on its one page. */
export const PROTECTED = { password: "open sesame", heading: "Confidential Field Report" };

export const LETTER = { page1: "A letter written in Word.", page2: "Its second page, after a page break." };

/** A zip of `[name, text]` entries, stored (not compressed). */
function buildZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const n = Buffer.from(name, "utf8");
    const data = Buffer.from(text, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x21, 12); // date: 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    locals.push(local, n, data);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4); // version made by
    dir.writeUInt16LE(20, 6); // version needed
    dir.writeUInt16LE(0x21, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(n.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** A Word file with one paragraph per page (Letter size, Arial). */
export function buildDocx(pages) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (text) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const body = pages.map((text, i) => `<w:p>${i ? '<w:r><w:br w:type="page"/></w:r>' : ""}${run(text)}</w:p>`).join("");
  return buildZip([
    [
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ],
    [
      "_rels/.rels",
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" ' +
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ],
    ["word/document.xml", `<w:document xmlns:w="${w}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`],
  ]);
}

/** Adds the outline objects; returns the outline root's object number. */
function addOutline(add, objs, items, kids) {
  const root = add(null);
  // Returns the object numbers of this level's entries and how many entries show
  // (the /Count of their parent).
  const level = (list, parent) => {
    const ids = list.map(() => add(null));
    let shown = 0;
    list.forEach((it, i) => {
      let d = `<< /Title (${esc(it.title)}) /Parent ${parent} 0 R`;
      if (i > 0) d += ` /Prev ${ids[i - 1]} 0 R`;
      if (i < ids.length - 1) d += ` /Next ${ids[i + 1]} 0 R`;
      if (it.uri) d += ` /A << /S /URI /URI (${esc(it.uri)}) >>`;
      else if (it.page != null) d += ` /Dest [${kids[it.page]} 0 R /XYZ null ${it.y ?? "null"} null]`;
      let inside = 0;
      if (it.children?.length) {
        const sub = level(it.children, ids[i]);
        inside = sub.shown;
        d += ` /First ${sub.ids[0]} 0 R /Last ${sub.ids.at(-1)} 0 R /Count ${it.open ? inside : -inside}`;
      }
      objs[ids[i] - 1] = `${d} >>`;
      shown += 1 + (it.open ? inside : 0);
    });
    return { ids, shown };
  };
  const top = level(items, root);
  objs[root - 1] = `<< /Type /Outlines /First ${top.ids[0]} 0 R /Last ${top.ids.at(-1)} 0 R /Count ${top.shown} >>`;
  return root;
}

/** Left-aligned lines of 12 pt Helvetica, 15 pt apart, starting at (x, y) in PDF space. */
const paragraph = (x, y, lines, font = "F1", size = 12, leading = 15) =>
  `BT /${font} ${size} Tf ${leading} TL ${x} ${y} Td ${lines.map((l, i) => `${i ? "T* " : ""}(${esc(l)}) Tj`).join(" ")} ET`;

/** A rotated, 30% watermark in an /Artifact marked-content section. `subtype` is the
 *  raw PDF value: "(Watermark)" (a string, as NovaQuire writes it) or "/Watermark" (a
 *  name, as the PDF spec and Acrobat write it). */
const watermark = (text, subtype = "(Watermark)") =>
  `/Artifact << /Type /Pagination /Subtype ${subtype} >> BDC q /GS1 gs 0.75 0.1 0.1 rg ` +
  `BT /F2 72 Tf 0.7071 0.7071 -0.7071 0.7071 170 250 Tm (${esc(text)}) Tj ET Q EMC`;

/** outlined.pdf: one heading per page, and bookmarks to them. "Scope" points halfway
 *  down page 2; "Methods" is closed; "Website" links out of the file. */
export const OUTLINED = {
  headings: ["Introduction", "Scope", "Methods", "Sampling"],
  outline: [
    { title: "Introduction", page: 0, open: true, children: [{ title: "Scope", page: 1, y: 400 }] },
    { title: "Methods", page: 2, children: [{ title: "Sampling", page: 3 }] },
    { title: "Website", uri: "https://example.com" },
  ],
};

/** An untagged watermark as tax and accounting tools write it: plain light grey text,
 *  opaque, turned 45° across the page, drawn under the page's text. */
const diagonal = (text) => `q 0.9 g BT /F2 80 Tf 0.7071 0.7071 -0.7071 0.7071 110 140 Tm (${esc(text)}) Tj ET Q`;

export const UNTAGGED = { watermark: "PREVIEW COPY" };

export const PHOTO = { heading: "Site Photograph", width: 1200, height: 900 };

/** Busy pixels, like a photo: Flate barely shrinks them. */
function photoPixels(w, h) {
  const px = Buffer.alloc(w * h * 3);
  let seed = 12345;
  for (let i = 0; i < px.length; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    px[i] = ((Math.floor(i / 3) % w) / 6 + (seed >>> 26)) & 0xff;
  }
  return px;
}

export const SAMPLE = {
  heading: "Quarterly Field Report",
  para1: [
    "The survey team visited eleven sites along the northern",
    "ridge during the spring season and recorded soil samples",
    "at each location for later laboratory analysis.",
  ],
  para2: ["Results will be shared with the regional office", "before the end of the next quarter."],
  watermark: "SAMPLE",
};

export function writeFixtures(dir) {
  mkdirSync(dir, { recursive: true });
  const page1 = [
    paragraph(72, 720, [SAMPLE.heading], "F2", 20, 24),
    paragraph(72, 680, SAMPLE.para1),
    paragraph(72, 600, SAMPLE.para2),
    watermark(SAMPLE.watermark),
  ].join("\n");
  const page = (n) => [paragraph(72, 720, [`This is page ${n} of the sample.`]), watermark(SAMPLE.watermark)].join("\n");
  writeFileSync(join(dir, "sample.pdf"), buildPdf([page1, page(2), page(3)]));
  writeFileSync(
    join(dir, "second.pdf"),
    buildPdf([1, 2].map((n) => paragraph(72, 760, [`Second document, page ${n}.`])), { width: 595, height: 842 }),
  );
  writeFileSync(
    join(dir, "spec-watermark.pdf"),
    buildPdf([[paragraph(72, 720, ["Watermark tagged the way the PDF spec does."]), watermark("SPEC", "/Watermark")].join("\n")]),
  );
  writeFileSync(
    join(dir, "untagged-watermark.pdf"),
    buildPdf([1, 2].map((n) => [diagonal(UNTAGGED.watermark), paragraph(72, 720, [`Untagged watermark, page ${n}.`])].join("\n"))),
  );
  writeFileSync(
    join(dir, "outlined.pdf"),
    buildPdf(
      OUTLINED.headings.map((h, i) => paragraph(72, 720, [`${i + 1}. ${h}`], "F2", 20, 24)),
      { outline: OUTLINED.outline },
    ),
  );
  writeFileSync(
    join(dir, "photo.pdf"),
    buildPdf([[paragraph(72, 720, [PHOTO.heading], "F2", 20, 24), "q 288 0 0 216 72 400 cm /Im1 Do Q"].join("\n")], {
      images: [{ name: "Im1", width: PHOTO.width, height: PHOTO.height, pixels: photoPixels(PHOTO.width, PHOTO.height) }],
    }),
  );
  writeFileSync(join(dir, "not-a.pdf"), "This is plain text pretending to be a PDF.\n");
  writeFileSync(
    join(dir, "protected.pdf"),
    buildPdf([[paragraph(72, 720, [PROTECTED.heading], "F2", 20, 24), paragraph(72, 680, SAMPLE.para1)].join("\n")], {
      encrypt: { user: PROTECTED.password, owner: "owner secret" },
    }),
  );
  writeFileSync(join(dir, "letter.docx"), buildDocx([LETTER.page1, LETTER.page2]));
  return {
    sample: join(dir, "sample.pdf"),
    second: join(dir, "second.pdf"),
    notPdf: join(dir, "not-a.pdf"),
    specWatermark: join(dir, "spec-watermark.pdf"),
    untaggedWatermark: join(dir, "untagged-watermark.pdf"),
    outlined: join(dir, "outlined.pdf"),
    protected: join(dir, "protected.pdf"),
    photo: join(dir, "photo.pdf"),
    letter: join(dir, "letter.docx"),
  };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/")}`) {
  console.log(writeFixtures(process.argv[2] ?? "e2e/.out/fixtures"));
}
