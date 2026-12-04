// Counts PDF pages on the server, so a document's page count never depends on what a
// viewer's browser reports (a failed render or a tampered request can't change it).
const fs = require('node:fs');

let pdfjsPromise = null;
const loadPdfjs = () => (pdfjsPromise ||= import('pdfjs-dist/legacy/build/pdf.mjs'));

// Number of pages, or null if the file isn't a readable PDF.
async function pdfPageCount(file) {
  try {
    const pdfjs = await loadPdfjs();
    const data = new Uint8Array(await fs.promises.readFile(file));
    const doc = await pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
    const n = doc.numPages;
    await doc.destroy();
    return n > 0 ? n : null;
  } catch {
    return null;
  }
}

// Sets documents.page_count from the stored file (PDFs only). Safe to call in the background.
async function refreshPageCount(db, uploadDir, docId) {
  const doc = db.prepare('SELECT id, mime_type, storage_name, version FROM documents WHERE id = ?').get(docId);
  if (!doc || doc.mime_type !== 'application/pdf') return null;
  const n = await pdfPageCount(require('node:path').join(uploadDir, doc.storage_name));
  // Only write if the file wasn't replaced by a newer version meanwhile.
  db.prepare('UPDATE documents SET page_count = ? WHERE id = ? AND version = ?').run(n, doc.id, doc.version);
  return n;
}

// Re-counts every PDF (fixes counts that older versions took from viewers' browsers).
async function refreshAllPageCounts(db, uploadDir) {
  const ids = db.prepare("SELECT id FROM documents WHERE mime_type = 'application/pdf' AND deleted_at IS NULL").all().map((r) => r.id);
  for (const id of ids) await refreshPageCount(db, uploadDir, id);
  return ids.length;
}

module.exports = { pdfPageCount, refreshPageCount, refreshAllPageCounts };
