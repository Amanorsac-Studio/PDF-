# Marketing assets — QuickPDF Editor

Everything here is generated from the real app. Regenerate at any time:

```
node scripts/make-demo-pdf.js marketing/sample-agreement.pdf
npx electron scripts/capture-screenshots.js marketing/sample-agreement.pdf marketing/screenshots
node scripts/build-marketing.js
```

## What's in here

| File | Use it for |
|---|---|
| `landing-page.html` | The landing page, referencing `screenshots/`. **Use this one on your site.** Upload it alongside the `screenshots/` folder. |
| `landing-page-standalone.html` | Identical page with every image inlined as a data URI. One file, no dependencies — good for emailing or a quick preview. 0.79 MB. |
| `copy.md` | All the wording as plain text, for pasting into your own CMS instead of using the HTML. Includes short blurbs and a meta description. |
| `screenshots/*.png` | Five product shots, 1484 × 875, captured from the running app. |
| `sample-agreement.pdf` | The demo document in the screenshots. Handy as a "try it with this file" download. |
| `brand/logo.svg` | App mark, scalable. |
| `brand/palette.txt` | Colours and typefaces used across the page. |
| `page.template.html` | Source template with `{{IMG_*}}` placeholders. Edit this, not the built files. |

## Before you publish

The three download buttons currently point at the GitHub repo. Swap them for
your own hosted installer URLs — either edit `page.template.html` and rebuild,
or search the built HTML for `github.com/amanorsac`.

The page needs no build step, no framework and no JavaScript. Fonts come from
Google Fonts; everything else is self-contained.

## Screenshots

| File | Shows |
|---|---|
| `01-editor.png` | Editor with a four-page agreement open |
| `02-annotations.png` | Highlight, note, box and freehand ink on a page |
| `03-forms.png` | Form tab with fields detected and filled |
| `04-dark-mode.png` | Dark interface, pages still paper-white |
| `05-organize.png` | Page rotate / move / delete tools |
