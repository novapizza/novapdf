/** Where the engine worker loads PDFium and the engine from (web/src/host/engine.ts). */
export interface EngineUrls {
  pdfiumJs: string;
  pdfiumWasm: string;
  engineJs: string;
  engineWasm: string;
  /** Fonts new text may be set in: a browser has no installed fonts to give. */
  fonts: string[];
}
