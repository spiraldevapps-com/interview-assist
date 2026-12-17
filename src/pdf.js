// Reads text out of an uploaded file for the Setup fields. PDFs are parsed locally with pdf.js;
// a scanned PDF (no text layer) is sent to Claude to read instead.
import { readPdfWithClaude } from "./engine.js";

const extUrl = (path) =>
  typeof chrome !== "undefined" && chrome.runtime?.getURL ? chrome.runtime.getURL(path) : new URL(path, location.href).href;

let pdfjs = null;
async function loadPdfJs() {
  if (!pdfjs) {
    // Loaded at runtime (not bundled) so the side panel stays small; the files ship in dist/vendor.
    pdfjs = await import(/* @vite-ignore */ extUrl("vendor/pdf.min.mjs"));
    pdfjs.GlobalWorkerOptions.workerSrc = extUrl("vendor/pdf.worker.min.mjs");
  }
  return pdfjs;
}

async function pdfText(bytes) {
  const lib = await loadPdfJs();
  const doc = await lib.getDocument({ data: bytes }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((it) => (it.str ?? "") + (it.hasEOL ? "\n" : " ")).join(""));
  }
  return { text: pages.join("\n\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), pages: doc.numPages };
}

function toBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * @returns {Promise<{text: string, note: string}>}
 */
export async function fileToText(file, settings) {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!isPdf) {
    if (file.size > 2_000_000) throw new Error("That file is too large. Use a PDF or a text file under 2 MB.");
    return { text: (await file.text()).trim(), note: `Added ${file.name}` };
  }
  if (file.size > 30_000_000) throw new Error("That PDF is larger than 30 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { text, pages } = await pdfText(bytes.slice()); // pdf.js takes ownership of the buffer
  if (text.replace(/\s/g, "").length >= 40 * pages) {
    return { text, note: `Added ${file.name} (${pages} page${pages > 1 ? "s" : ""})` };
  }
  // Little or no text layer: probably a scan. Let Claude read it.
  if (!settings.apiKey) throw new Error("This PDF looks scanned. Add your Claude API key first so Claude can read it.");
  const read = await readPdfWithClaude(settings, toBase64(bytes));
  return { text: read, note: `Added ${file.name} (scanned, read by Claude)` };
}
