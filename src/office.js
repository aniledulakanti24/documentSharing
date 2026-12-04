// Office files (Word, PowerPoint, Excel, OpenDocument, RTF) are converted to PDF with LibreOffice
// when uploaded, so customers can view them in the browser with page-by-page tracking and the
// watermark. The original file is still what "Download" gives them.
//
// Needs LibreOffice on the server: https://www.libreoffice.org/download/ (or `apt install libreoffice`).
// Set SOFFICE_PATH if it isn't found automatically.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const OFFICE_EXT = new Set(['doc', 'docx', 'ppt', 'pptx', 'pps', 'ppsx', 'xls', 'xlsx', 'odt', 'odp', 'ods', 'rtf']);
const isOffice = (fileName) => OFFICE_EXT.has(String(fileName || '').split('.').pop().toLowerCase());

function findSoffice(env = process.env) {
  const candidates = [
    env.SOFFICE_PATH,
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
    'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/usr/bin/soffice', '/usr/local/bin/soffice', '/usr/bin/libreoffice', '/snap/bin/libreoffice',
  ].filter(Boolean);
  return candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

// Returns a converter: convert(inputPath, originalName) -> path of a new PDF file, or throws.
// `available` is false when LibreOffice isn't installed.
function createOfficeConverter(env = process.env) {
  const soffice = findSoffice(env);
  return {
    available: !!soffice,
    async convert(inputPath, originalName) {
      if (!soffice) throw new Error('LibreOffice is not installed on the server');
      const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ut-office-'));
      // Copy with the real extension: LibreOffice picks the import filter from it.
      const ext = String(originalName).split('.').pop().toLowerCase().replace(/[^a-z]/g, '');
      const src = path.join(work, `input.${ext}`);
      fs.copyFileSync(inputPath, src);
      try {
        await new Promise((ok, fail) => execFile(soffice,
          ['--headless', '--norestore', `-env:UserInstallation=file:///${work.replace(/\\/g, '/')}/profile`, '--convert-to', 'pdf', '--outdir', work, src],
          { timeout: 120_000 }, (err) => (err ? fail(err) : ok())));
        const out = path.join(work, 'input.pdf');
        if (!fs.existsSync(out)) throw new Error('LibreOffice did not produce a PDF');
        const final = path.join(os.tmpdir(), `ut-preview-${process.pid}-${Date.now()}.pdf`);
        fs.copyFileSync(out, final);
        return final;
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
    },
  };
}

module.exports = { createOfficeConverter, isOffice, findSoffice };
