# Changelog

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
