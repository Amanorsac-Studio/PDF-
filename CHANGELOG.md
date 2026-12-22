# Changelog

## v1.2.0

Closes the gaps that made this an editor only for PDFs that were already
text, and only for people who never needed to print or create one.

### Added
- **Printing.** Was simply absent. The finished PDF goes to the system print
  dialog via the browser viewer, so the interface is not what gets printed.
- **OCR for scanned documents.** Pages with no extractable text are recognised
  and the words written back as an invisible layer over the picture, so scans
  become searchable, copyable and exportable. Tesseract and the English data are
  bundled, so it runs offline like everything else.
- **Create PDFs** from images or as blank Letter/A4 pages. The app previously
  could only edit a PDF that already existed.
- **Certificate-based digital signatures** (PKCS#12). Independently verified:
  the signature covers the whole file, the digest matches, it verifies against
  the certificate, and altering a byte breaks it. Distinct from the Sign tool,
  which places a drawn image and proves nothing.
- **Compress**, in two levels. Light repacks the structure and keeps text
  selectable; strong re-renders pages as JPEG. On a scan-like document strong
  took 17.7 MB to 299 KB. Neither writes a file when the saving is under 1%.
- **Radio buttons and list boxes** in forms. Previously only text, checkbox and
  dropdown were handled, so a form with radio groups partly failed in silence.
- **Crop pages**, by setting the CropBox rather than deleting content.
- **Drag-and-drop page reordering** in the thumbnail panel.
- **Find and replace**, routed through the text editor.
- **Sticky notes**, written as real PDF annotations other readers can open.
- **Compare two documents**, as a word-level diff of the extracted text.
- **File attachments**, embedded in the document and listable.
- **Accessibility**: the interface previously carried no ARIA at all. Adds
  landmark roles, labels, selected and pressed state, a live status region and a
  visible keyboard focus ring.

### Fixed
- Compression made files larger: it rendered at a fixed 110 dpi, which enlarges
  a page already sized to its own image. It now never scales a page up.
- OCR produced a file with no text: tesseract.js 7 nests word boxes inside
  blocks and returns none by default.

### Not included
- **PDF/A** conversion. Conformance requires an embedded ICC colour profile that
  this build cannot ship, and declaring conformance a validator would reject is
  worse than not offering it.

## v1.1.0

Reading, document operations, conversion, protection and text editing.

### Fixed
- **Merge destroyed form data.** `copyPages` cannot carry an AcroForm, so merging
  a filled form silently discarded every field and everything typed into it.
  Sources with fields are now flattened first, so the values survive.
- Merge ignored the open document, gave no control over order despite promising
  it, and forced a Save As before the result could be reviewed.
- Exports stalled whenever the window was not in front: page rendering is driven
  by `requestAnimationFrame`, which Chromium stops servicing for occluded windows.
- Page images crossed the IPC bridge as JS arrays of a million-plus numbers.

### Reading
- Select and copy text; Ctrl+F search with match navigation and case toggle
- Outline panel for documents carrying bookmarks

### Edit
- **Edit existing text.** Click a line, rewrite it. The replacement is redrawn in
  a font embedded by the app, because a page's own fonts are usually subsets that
  contain only the glyphs already used. Covering is not removal, so a normal save
  warns that the original characters remain; "Apply Permanently" removes them.

### Organize
- Extract a page range, split into separate files, insert pages from another PDF,
  insert a blank page, export pages as 150 dpi PNGs

### Convert
- Export text to Word (.docx), RTF and plain text. The .docx is written directly
  as an OOXML package. Text and headings only — columns, tables and page layout
  are not reproduced, and scanned PDFs yield nothing without OCR.

### Protect
- **Redaction that removes content.** Affected pages are re-rendered with the
  marked areas burned in and replaced, so the text underneath is genuinely gone.
  Those pages stop being selectable text, which is inherent to doing it safely.
- Password-protected export, produced with an encryption-capable pdf-lib fork
- Bates numbering and headers/footers with `{page} {pages} {date} {filename}`

## v1.0.0

First release. Windows installer, macOS DMG (Apple Silicon + Intel), and a
Chrome extension built from the same editor source.

### Viewing
- Continuous-scroll viewer with page thumbnails and 40–300% zoom
- Dark mode, remembered between sessions
- Recent files list with starring
- Opens password-protected PDFs when you supply the password

### Editing
- Add text, images, freehand ink, highlighter, rectangles, and ellipses
- Signature tool: draw a signature and place it on the page
- Eraser, select/move/delete, undo and redo
- Text watermark across all pages
- Rotate, delete, and reorder pages; merge multiple PDFs

### Forms
- Fill AcroForm text fields, checkboxes, and dropdowns
- Filled forms stay editable by default; flattening is opt-in
- Warns when a document uses XFA, carries digital signatures, or is encrypted

### Saving
Three save strategies, chosen automatically and reported in the status bar:

| Strategy | Used when | Preserves |
|---|---|---|
| In-place | Page order unchanged | Live form fields, tags, metadata, bookmarks |
| Rebuild | Pages reordered or deleted | Page content and annotations; form is flattened |
| Rasterize | Encrypted documents | Page images plus annotations |
