# Deploying the web version

Upload the contents of this folder to any static host. There is no server, no
build step and no database: it is plain HTML, CSS and JavaScript.

    web/
      index.html      the editor
      app.js          application code
      web-api.js      browser replacements for the desktop file APIs
      styles.css
      vendor/         pdf.js and pdf-lib

## One server requirement

The page loads `app.js` as an ES module and pdf.js starts a web worker, so it
must be served over **http:// or https://**, not opened as a `file://` path.
Any static host works — Netlify, Vercel, GitHub Pages, Cloudflare Pages, S3, or
an existing site's subfolder such as `/pdf-editor/`.

Serve `.mjs` files as `text/javascript`. Most hosts do; if the worker fails to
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
