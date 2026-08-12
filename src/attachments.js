import { extractText, getDocumentProxy } from "unpdf";

const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PDF_CHARS = 20_000;
const FETCH_TIMEOUT_MS = 30_000;

const EXT_MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};

// Decide how to handle an attachment from its content-type/filename. Pure + testable.
export function classifyAttachment(contentType, name) {
  const ct = (contentType || "").toLowerCase();
  const ext = (name || "").toLowerCase().split(".").pop();
  if (ct.startsWith("image/") || ext in EXT_MIME) return "image";
  if (ct === "application/pdf" || ext === "pdf") return "pdf";
  return "other";
}

// Turn Discord attachments into LLM input: images become base64 data URIs (for a
// vision model), PDFs become extracted text, anything else becomes a name+URL note.
// Never throws — a failed attachment degrades to a note so one bad file can't sink
// the whole message.
export async function extractAttachments(attachments) {
  const notes = [];
  const images = [];
  for (const a of attachments) {
    const kind = classifyAttachment(a.contentType, a.name);
    try {
      if (kind === "image") {
        if (images.length >= MAX_IMAGES) {
          notes.push(`[image skipped: ${a.name} — over ${MAX_IMAGES}-image limit]`);
          continue;
        }
        if (a.size && a.size > MAX_IMAGE_BYTES) {
          notes.push(`[image too large to read: ${a.name}]`);
          continue;
        }
        const buf = await fetchBytes(a.url);
        const ext = (a.name || "").toLowerCase().split(".").pop();
        const mime = a.contentType || EXT_MIME[ext] || "image/png";
        images.push(`data:${mime};base64,${Buffer.from(buf).toString("base64")}`);
      } else if (kind === "pdf") {
        const buf = await fetchBytes(a.url);
        const pdf = await getDocumentProxy(new Uint8Array(buf));
        const { text } = await extractText(pdf, { mergePages: true });
        const clean = (text || "").trim();
        notes.push(
          clean
            ? `[PDF: ${a.name}]\n${clean.slice(0, MAX_PDF_CHARS)}`
            : `[PDF: ${a.name} — no extractable text (likely scanned images)]`,
        );
      } else {
        notes.push(`[attachment] ${a.name}: ${a.url}`);
      }
    } catch (err) {
      notes.push(`[attachment ${a.name}: could not read (${err.message})]`);
    }
  }
  return { text: notes.join("\n"), images };
}

// Convert a base64 data URI back into a Discord file descriptor, so the original
// image can be re-attached to the forwarded summary. Returns null if not a data URI.
export function dataUriToFile(dataUri, index = 0) {
  const m = /^data:([^;]+);base64,(.+)$/s.exec(dataUri || "");
  if (!m) return null;
  const [, mime, b64] = m;
  const ext = (mime.split("/")[1] || "png").split("+")[0];
  return { attachment: Buffer.from(b64, "base64"), name: `image-${index + 1}.${ext}` };
}

async function fetchBytes(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}
