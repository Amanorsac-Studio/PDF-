// Assembles the deployable website build into ./web from src/renderer.
//
// Same editor as the desktop app. The desktop-only capabilities — printing via
// the system dialog, folder writes, OOXML generation, encryption and signing —
// are replaced with browser equivalents or an honest message, never a silent
// failure. OCR is left out because its training data is ~14 MB.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const src = path.join(root, 'src', 'renderer');
const out = path.join(root, 'web');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'vendor'), { recursive: true });

// ---- vendor libraries ----
const copies = [
  ['node_modules/pdfjs-dist/build/pdf.mjs', 'vendor/pdf.mjs'],
  ['node_modules/pdfjs-dist/build/pdf.worker.mjs', 'vendor/pdf.worker.mjs'],
  ['node_modules/pdf-lib/dist/pdf-lib.min.js', 'vendor/pdf-lib.min.js']
];
for (const [from, to] of copies) {
  // The .map files are not shipped; the reference alone would un-minify these.
  const body = fs.readFileSync(path.join(root, from), 'utf8')
    .replace(/^\/\/# sourceMappingURL=.*$/gm, '');
  fs.writeFileSync(path.join(out, to), body);
}

// ---- app.js with vendor paths ----
let app = fs.readFileSync(path.join(src, 'app.js'), 'utf8');
app = app.replace(/'\.\.\/\.\.\/node_modules\/pdfjs-dist\/build\/pdf\.mjs'/g, "'./vendor/pdf.mjs'");
app = app.replace("'../../node_modules/pdfjs-dist/build/pdf.worker.mjs'", "'./vendor/pdf.worker.mjs'");
fs.writeFileSync(path.join(out, 'app.js'), app);

fs.copyFileSync(path.join(src, 'styles.css'), path.join(out, 'styles.css'));

// ---- index.html ----
let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
html = html.replace(
  '<script src="../../node_modules/pdf-lib/dist/pdf-lib.min.js"></script>',
  '<script src="vendor/pdf-lib.min.js"></script>\n  <script src="web-api.js"></script>'
);
html = html.replace(
  /\s*<script src="\.\.\/\.\.\/node_modules\/tesseract\.js\/dist\/tesseract\.min\.js"><\/script>/,
  ''
);
// Responsive viewport and a description for the page that will be indexed.
html = html.replace('<meta charset="UTF-8" />',
  '<meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n' +
  '  <meta name="description" content="Edit, annotate, fill and organise PDFs in your browser. Files never leave your device." />');
fs.writeFileSync(path.join(out, 'index.html'), html);

// ---- browser implementations of the desktop bridge ----
fs.writeFileSync(path.join(out, 'web-api.js'), `// Browser implementations of the desktop file APIs. Nothing is uploaded:
// every operation runs in this tab, against files the user picks.
(function () {
  function pickFile(accept, multiple) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.multiple = !!multiple;
      input.style.display = 'none';
      document.body.appendChild(input);
      input.addEventListener('change', () => {
        const files = Array.from(input.files || []);
        input.remove();
        resolve(files.length ? files : null);
      });
      window.addEventListener('focus', () => setTimeout(() => {
        if (document.body.contains(input)) { input.remove(); resolve(null); }
      }, 400), { once: true });
      input.click();
    });
  }

  function download(name, bytes, mime) {
    const blob = new Blob([bytes], { type: mime || 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  const unavailable = (what) => async () => {
    alert(what + ' is only available in the desktop app.');
    return null;
  };

  let openPathCb = null;

  window.api = {
    openPdf: async () => {
      const files = await pickFile('application/pdf', false);
      if (!files) return null;
      return { filePath: files[0].name, data: await files[0].arrayBuffer() };
    },
    openMultiplePdfs: async () => {
      const files = await pickFile('application/pdf', true);
      if (!files) return null;
      return Promise.all(files.map(async f => ({ filePath: f.name, data: await f.arrayBuffer() })));
    },
    savePdfAs: async (suggestedName, bytes) => {
      download(suggestedName || 'document.pdf', bytes);
      return suggestedName || 'document.pdf';
    },
    writeFile: async (filePath, bytes) => {
      download(String(filePath).split(/[\\\\/]/).pop(), bytes);
      return filePath;
    },
    readFile: async () => { throw new Error('Reopening by path is not available in the browser'); },
    statFile: null,

    openImage: async () => {
      const files = await pickFile('image/png,image/jpeg', false);
      if (!files) return null;
      const f = files[0];
      const buf = await f.arrayBuffer();
      let bin = '';
      const u8 = new Uint8Array(buf);
      for (let i = 0; i < u8.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      }
      return { filePath: f.name, fmt: f.type === 'image/png' ? 'png' : 'jpg', dataB64: btoa(bin) };
    },
    openImages: async () => {
      const files = await pickFile('image/png,image/jpeg', true);
      if (!files) return null;
      return Promise.all(files.map(async f => ({
        filePath: f.name,
        fmt: f.type === 'image/png' ? 'png' : 'jpg',
        bytes: new Uint8Array(await f.arrayBuffer())
      })));
    },
    openAnyFiles: async () => {
      const files = await pickFile('*/*', true);
      if (!files) return null;
      return Promise.all(files.map(async f => ({
        filePath: f.name, name: f.name, bytes: new Uint8Array(await f.arrayBuffer())
      })));
    },

    printPdf: async (bytes) => {
      // The browser's own viewer owns the print dialog.
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const w = window.open(url);
      if (w) setTimeout(() => { try { w.print(); } catch (e) {} }, 900);
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      return { ok: !!w, reason: w ? '' : 'the browser blocked the popup' };
    },

    // Several files at once arrive as separate downloads.
    writeMany: async (_dir, files) => {
      for (const f of files) {
        download(f.name, f.bytes, f.name.endsWith('.png') ? 'image/png' : 'application/pdf');
        await new Promise(r => setTimeout(r, 350));
      }
      return files.map(f => f.name);
    },
    chooseFolder: async () => 'downloads',

    exportDoc: async (format, blocks, suggestedName) => {
      // No OOXML writer in the browser build, so text is exported instead.
      const text = blocks.map(b => b.type === 'pagebreak' ? '\\f' : b.text).join('\\n');
      const name = String(suggestedName).replace(/\\.(docx|rtf)$/i, '.txt');
      download(name, text, 'text/plain');
      return name;
    },

    savePdfProtected: unavailable('Password protection'),
    signWithCertificate: async () => {
      alert('Digital signing is only available in the desktop app.');
      return { cancelled: true };
    },

    onMenu: () => {},
    onOpenPath: (cb) => { openPathCb = cb; }
  };

  // Drag a PDF anywhere onto the page to open it.
  window.addEventListener('DOMContentLoaded', () => {
    const open = async (file) => {
      if (!openPathCb || !file || !/\\.pdf$/i.test(file.name)) return;
      openPathCb({ filePath: file.name, data: await file.arrayBuffer() });
    };
    document.addEventListener('dragover', (e) => { e.preventDefault(); });
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) open(f);
    });
  });
})();
`);

// ---- a note for whoever deploys it ----
fs.writeFileSync(path.join(out, 'DEPLOY.md'), `# Deploying the web version

Upload the contents of this folder to any static host. There is no server, no
build step and no database: it is plain HTML, CSS and JavaScript.

    web/
      index.html      the editor
      app.js          application code
      web-api.js      browser replacements for the desktop file APIs
      styles.css
      vendor/         pdf.js and pdf-lib

## One server requirement

The page loads \`app.js\` as an ES module and pdf.js starts a web worker, so it
must be served over **http:// or https://**, not opened as a \`file://\` path.
Any static host works — Netlify, Vercel, GitHub Pages, Cloudflare Pages, S3, or
an existing site's subfolder such as \`/pdf-editor/\`.

Serve \`.mjs\` files as \`text/javascript\`. Most hosts do; if the worker fails to
start, that is usually why.

## What differs from the desktop app

| Works | Behaves differently |
|---|---|
| Viewing, text selection, search, outline | Saving downloads a file instead of writing in place |
| All annotation and markup tools | Several files arrive as separate downloads |
| Editing existing text, find and replace | Word export falls back to plain text |
| Form filling, including radio and list fields | Printing opens the browser's own viewer |
| Pages: rotate, reorder, crop, split, merge, insert | Password protection and digital signing are desktop-only |
| Redaction, Bates numbering, headers and footers | OCR is desktop-only (its training data is ~14 MB) |
| Compress, compare, attachments, dark mode | |

Nothing is uploaded in either build: the editor runs entirely in the visitor's
browser, so documents never reach your server.

## Embedding in an existing page

    <iframe src="/pdf-editor/index.html"
            style="width:100%;height:90vh;border:0"
            title="PDF editor"></iframe>
`);

console.log('Web build written to', out);
