/** The toast after a Word file was converted to open it (Nova › Words: the outcome,
 *  then the detail on its second line). Fonts that had to be replaced make it a warning. */
export function convertedNotice(
  fileName: string,
  missingFonts: string[],
): { message: string; detail: string; kind: "info" | "warning" } {
  const layout = "The layout may differ a little from Word's";
  if (missingFonts.length === 0) return { message: `Converted ${fileName} from Word`, detail: layout, kind: "info" };
  return {
    message: `Converted ${fileName} from Word`,
    detail: `${layout}. Fonts not installed here were replaced: ${missingFonts.join(", ")}`,
    kind: "warning",
  };
}

/** A Word file, by its name: used only to choose how a file is sent to Rust, which
 *  checks the content itself. */
export function isWordFile(name: string): boolean {
  return /\.docx$/i.test(name);
}

/** The file name at the end of a path, with either kind of slash. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1];
}

/** Splits paths into runs of one kind, keeping their order: `[a.pdf, b.docx, c.docx]`
 *  becomes a PDF run and a Word run. */
export function runsByKind(paths: string[], isWord: (path: string) => boolean): { word: boolean; paths: string[] }[] {
  const runs: { word: boolean; paths: string[] }[] = [];
  for (const path of paths) {
    const word = isWord(path);
    const last = runs[runs.length - 1];
    if (last && last.word === word) last.paths.push(path);
    else runs.push({ word, paths: [path] });
  }
  return runs;
}
