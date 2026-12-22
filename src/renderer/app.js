import * as pdfjsLib from '../../node_modules/pdfjs-dist/build/pdf.mjs';
import { TextLayer } from '../../node_modules/pdfjs-dist/build/pdf.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  '../../node_modules/pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url
).toString();

const { PDFDocument, StandardFonts, rgb, degrees } = window.PDFLib;

// ---------------- State ----------------

const state = {
  originalBytes: null,
  filePath: null,
  fileInfo: null,        // { sizeBytes, modified }
  pdfDoc: null,
  // page entry: { srcIndex, extraRotation, annotations: [] }
  // annotations:
  //  { type:'text', x, y, size, color, text }
  //  { type:'ink'|'highlight', points:[{x,y}], color, width, opacity }
  //  { type:'rect'|'ellipse', x1,y1,x2,y2, color, width }
  //  { type:'image', x, y, w, h, dataB64, fmt }        (x,y = bottom-left)
  pages: [],
  formFields: [],        // { name, type, srcPageIndex, rect:{x,y,w,h}, value, options }
  formMode: false,
  password: null,        // open password, if the user supplied one
  flattenForms: false,   // opt-in; off keeps fields fillable (best for gov forms)
  docFlags: { encrypted: false, hasXfa: false, hasSignatures: false, pdfLibUsable: true },
  originalOrder: [],     // srcIndex order at load time, to detect structure changes
  watermark: null,       // { text }
  header: null,          // { left, center, right, size }
  footer: null,
  bates: null,           // { prefix, start, digits, align, position, size }
  currentPage: 0,
  zoom: 1.0,
  tool: 'select',
  color: '#e03131',
  fontSize: 16,
  selected: null,
  undoStack: [],
  redoStack: [],
  dirty: false,
  panel: 'recent',
  outline: [],
  compareReport: null
};

const pageViews = []; // { container, pdfCanvas, annoCanvas, formLayer, viewport, page }
const imageCache = new WeakMap(); // anno -> HTMLImageElement

// ---------------- DOM helpers ----------------

const $ = (id) => document.getElementById(id);
const viewer = $('viewer');
const statusEl = $('status');

function setStatus(msg) { statusEl.textContent = msg; }
function basename(p) { return p ? p.split(/[\\/]/).pop() : 'untitled.pdf'; }

function markDirty() {
  state.dirty = true;
  state.redoStack = [];
  updateToolbar();
}

// ---------------- Recent files (localStorage) ----------------

function getRecents() {
  try { return JSON.parse(localStorage.getItem('recentFiles') || '[]'); } catch { return []; }
}
function saveRecents(list) { localStorage.setItem('recentFiles', JSON.stringify(list.slice(0, 20))); }
function addRecent(filePath) {
  if (!filePath) return;
  let list = getRecents();
  const existing = list.find(r => r.path === filePath);
  const starred = existing ? existing.starred : false;
  list = list.filter(r => r.path !== filePath);
  list.unshift({ path: filePath, name: basename(filePath), starred, opened: Date.now() });
  saveRecents(list);
  if (state.panel === 'recent' || state.panel === 'starred') renderPanel();
}

// ---------------- Loading ----------------

function askPassword(retry) {
  return new Promise((resolve) => {
    const modal = $('pw-modal');
    const input = $('pw-input');
    input.value = '';
    $('pw-msg').textContent = retry
      ? 'Incorrect password. Please try again.'
      : 'Enter the open password to view and edit this document.';
    modal.classList.remove('hidden');
    setTimeout(() => input.focus(), 0);

    const done = (val) => {
      modal.classList.add('hidden');
      $('pw-ok').removeEventListener('click', ok);
      $('pw-cancel').removeEventListener('click', cancel);
      input.removeEventListener('keydown', key);
      resolve(val);
    };
    const ok = () => done(input.value || '');
    const cancel = () => done(null);
    const key = (e) => {
      if (e.key === 'Enter') ok();
      if (e.key === 'Escape') cancel();
      e.stopPropagation();
    };
    $('pw-ok').addEventListener('click', ok);
    $('pw-cancel').addEventListener('click', cancel);
    input.addEventListener('keydown', key);
  });
}

function showBanner(text, danger = false) {
  const b = $('doc-banner');
  $('doc-banner-text').textContent = text;
  b.classList.toggle('danger', danger);
  b.classList.remove('hidden');
}
function hideBanner() { $('doc-banner').classList.add('hidden'); }

// Inspect the document for features our save pipeline must respect.
async function detectDocFlags() {
  const flags = { encrypted: false, hasXfa: false, hasSignatures: false, pdfLibUsable: true };
  try {
    const { PDFName } = window.PDFLib;
    const doc = await PDFDocument.load(state.originalBytes, {
      ignoreEncryption: true,
      ...(state.password ? { password: state.password } : {})
    });
    flags.encrypted = !!doc.isEncrypted;
    const acro = doc.catalog.lookup(PDFName.of('AcroForm'));
    if (acro && acro.get) {
      flags.hasXfa = !!acro.get(PDFName.of('XFA'));
      const sigFlags = acro.get(PDFName.of('SigFlags'));
      if (sigFlags && typeof sigFlags.asNumber === 'function' && sigFlags.asNumber() > 0) {
        flags.hasSignatures = true;
      }
    }
    // pdf-lib cannot decrypt: an encrypted doc would serialize to garbage.
    flags.pdfLibUsable = !flags.encrypted;
  } catch (e) {
    console.warn('Flag detection failed:', e.message);
    flags.pdfLibUsable = false;
  }
  state.docFlags = flags;

  const notes = [];
  if (flags.hasXfa) notes.push('This is an XFA (dynamic) form — common in IRS/USCIS filings. Field values can be filled and saved as a flattened copy, but the dynamic form layer cannot be preserved.');
  if (flags.hasSignatures) notes.push('This document contains digital signature fields — saving will invalidate existing signatures.');
  if (flags.encrypted) notes.push('This PDF is encrypted. Edits will be saved as an unlocked, flattened copy of the pages.');
  if (notes.length) showBanner(notes.join('  •  '), flags.hasXfa || flags.encrypted);
  else hideBanner();
}

async function loadPdf(filePath, arrayBuffer) {
  setStatus('Loading…');
  try {
    state.originalBytes = arrayBuffer.slice(0);
    state.filePath = filePath;
    state.password = null;

    // pdf.js can decrypt; prompt for the open password when required.
    const openDoc = async () => {
      const task = pdfjsLib.getDocument({
        data: state.originalBytes.slice(0),
        ...(state.password ? { password: state.password } : {})
      });
      task.onPassword = async (updatePassword, reason) => {
        const pw = await askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
        if (pw === null) { task.destroy(); throw new Error('cancelled'); }
        state.password = pw;
        updatePassword(pw);
      };
      return task.promise;
    };

    try {
      state.pdfDoc = await openDoc();
    } catch (e) {
      if (String(e.message).includes('cancelled')) { setStatus('Cancelled — password required'); return; }
      throw e;
    }

    state.pages = [];
    for (let i = 0; i < state.pdfDoc.numPages; i++) {
      state.pages.push({ srcIndex: i, extraRotation: 0, annotations: [] });
    }
    state.originalOrder = state.pages.map(p => p.srcIndex);
    state.currentPage = 0;
    state.selected = null;
    state.undoStack = [];
    state.redoStack = [];
    state.watermark = null;
    state.formMode = false;
    state.dirty = false;

    await detectDocFlags();

    state.fileInfo = null;
    if (filePath && window.api.statFile) {
      try { state.fileInfo = await window.api.statFile(filePath); } catch { /* ignore */ }
    }

    await loadFormFields();
    await loadOutline();

    $('empty-state')?.remove();
    await renderAll();
    switchPanel('pages');
    updateToolbar();
    updateQuickView();
    addRecent(filePath);
    document.title = `QuickPDF Editor — ${basename(filePath)}`;
    setStatus(`${state.pages.length} page${state.pages.length > 1 ? 's' : ''}${state.formFields.length ? ` · ${state.formFields.length} form fields` : ''}`);
  } catch (err) {
    console.error(err);
    setStatus(`Failed to open: ${err.message}`);
  }
}

// ---------------- Form fields (pdf-lib) ----------------

async function loadFormFields() {
  state.formFields = [];
  try {
    const doc = await PDFDocument.load(state.originalBytes, {
      ignoreEncryption: true,
      ...(state.password ? { password: state.password } : {})
    });
    const form = doc.getForm();
    const fields = form.getFields();
    if (!fields.length) return;
    const pageRefs = doc.getPages().map(p => p.ref);

    for (const field of fields) {
      const name = field.getName();
      let type = null, value = '', options = null;
      const { PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFOptionList } = window.PDFLib;
      if (field instanceof PDFTextField) { type = 'text'; try { value = field.getText() || ''; } catch {} }
      else if (field instanceof PDFCheckBox) { type = 'checkbox'; try { value = field.isChecked(); } catch { value = false; } }
      else if (field instanceof PDFDropdown) {
        type = 'dropdown';
        try { options = field.getOptions(); value = (field.getSelected() || [])[0] || ''; } catch {}
      } else if (field instanceof PDFRadioGroup) {
        type = 'radio';
        try { options = field.getOptions(); value = field.getSelected() || ''; } catch {}
      } else if (field instanceof PDFOptionList) {
        type = 'optionlist';
        try { options = field.getOptions(); value = (field.getSelected() || [])[0] || ''; } catch {}
      } else continue; // push buttons and signature fields have nothing to fill

      const widgets = field.acroField.getWidgets();
      if (!widgets.length) continue;

      // A radio group has one widget per option, each on its own rectangle.
      if (type === 'radio') {
        const opts = options || [];
        widgets.forEach((rw, n) => {
          const r = rw.getRectangle();
          let pageIdx = -1;
          try {
            const pRef = rw.P();
            pageIdx = pageRefs.findIndex(ref => pRef && ref === pRef);
          } catch { /* fall through */ }
          if (pageIdx < 0) pageIdx = 0;
          state.formFields.push({
            name, type: 'radio', srcPageIndex: pageIdx,
            value, initial: value, options: opts,
            optionValue: opts[n] !== undefined ? opts[n] : String(n),
            rect: { x: r.x, y: r.y, w: r.width, h: r.height }
          });
        });
        continue;
      }

      const w = widgets[0];
      const rect = w.getRectangle();
      let srcPageIndex = -1;
      try {
        const pRef = w.P();
        srcPageIndex = pageRefs.findIndex(r => pRef && r === pRef);
      } catch {}
      if (srcPageIndex < 0) {
        // fallback: find page whose Annots contains this widget
        const pages = doc.getPages();
        for (let pi = 0; pi < pages.length; pi++) {
          const annots = pages[pi].node.Annots?.();
          if (!annots) continue;
          for (let ai = 0; ai < annots.size(); ai++) {
            if (annots.get(ai) === w.dict || annots.lookup(ai) === w.dict) { srcPageIndex = pi; break; }
          }
          if (srcPageIndex >= 0) break;
        }
      }
      if (srcPageIndex < 0) srcPageIndex = 0;

      state.formFields.push({
        name, type, srcPageIndex, value, options, initial: value,
        rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
      });
    }
  } catch (err) {
    console.warn('Form parse failed:', err.message);
  }
}

function toggleFormMode(on) {
  state.formMode = on === undefined ? !state.formMode : on;
  document.querySelectorAll('.form-layer').forEach(l => l.classList.toggle('on', state.formMode));
  renderFormLayers();
  $('btn-fill-form').classList.toggle('active', state.formMode);
  setStatus(state.formMode
    ? `Form mode: ${state.formFields.length} fillable field${state.formFields.length === 1 ? '' : 's'}`
    : '');
}

function renderFormLayers() {
  for (let i = 0; i < state.pages.length; i++) {
    const view = pageViews[i];
    if (!view) continue;
    view.formLayer.innerHTML = '';
    if (!state.formMode) continue;
    const srcIndex = state.pages[i].srcIndex;
    for (const f of state.formFields) {
      if (f.srcPageIndex !== srcIndex) continue;
      const [vx1, vy1] = view.viewport.convertToViewportPoint(f.rect.x, f.rect.y);
      const [vx2, vy2] = view.viewport.convertToViewportPoint(f.rect.x + f.rect.w, f.rect.y + f.rect.h);
      const left = Math.min(vx1, vx2), top = Math.min(vy1, vy2);
      const width = Math.abs(vx2 - vx1), height = Math.abs(vy2 - vy1);

      let el;
      if (f.type === 'checkbox') {
        el = document.createElement('input');
        el.type = 'checkbox';
        el.checked = !!f.value;
        el.addEventListener('change', () => { f.value = el.checked; markDirty(); });
      } else if (f.type === 'radio') {
        // One widget per option; they share a name so the browser groups them.
        el = document.createElement('input');
        el.type = 'radio';
        el.name = `radio-${f.name}`;
        el.checked = f.value === f.optionValue;
        el.addEventListener('change', () => {
          if (!el.checked) return;
          // Every widget of this group holds the group's value.
          state.formFields
            .filter(x => x.type === 'radio' && x.name === f.name)
            .forEach(x => { x.value = f.optionValue; });
          markDirty();
        });
      } else if (f.type === 'dropdown' || f.type === 'optionlist') {
        el = document.createElement('select');
        if (f.type === 'optionlist') el.size = Math.min(4, (f.options || []).length || 1);
        (f.options || []).forEach(opt => {
          const o = document.createElement('option');
          o.value = o.textContent = opt;
          if (opt === f.value) o.selected = true;
          el.appendChild(o);
        });
        el.addEventListener('change', () => { f.value = el.value; markDirty(); });
      } else {
        el = document.createElement('input');
        el.type = 'text';
        el.value = f.value || '';
        el.style.fontSize = `${Math.max(9, Math.min(height * 0.6, 18))}px`;
        el.addEventListener('input', () => { f.value = el.value; markDirty(); });
      }
      el.className = 'form-field';
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      el.style.width = `${width}px`;
      el.style.height = `${height}px`;
      el.title = f.name;
      view.formLayer.appendChild(el);
    }
  }
}

// ---------------- Rendering ----------------

async function renderAll() {
  viewer.innerHTML = '';
  pageViews.length = 0;
  for (let i = 0; i < state.pages.length; i++) await renderPage(i);
  if (state.panel === 'pages') renderPanel();
  renderFormLayers();
  highlightCurrent();
  updatePageBar();
  $('pagebar').classList.toggle('hidden', state.pages.length === 0);
}

async function renderPage(pageIdx) {
  const entry = state.pages[pageIdx];
  const page = await state.pdfDoc.getPage(entry.srcIndex + 1);
  const viewport = page.getViewport({
    scale: state.zoom,
    rotation: (page.rotate + entry.extraRotation) % 360
  });

  const container = document.createElement('div');
  container.className = 'page-container';
  container.dataset.pageIdx = pageIdx;

  const dpr = window.devicePixelRatio || 1;
  const mk = (cls) => {
    const c = document.createElement('canvas');
    c.className = cls;
    c.width = Math.floor(viewport.width * dpr);
    c.height = Math.floor(viewport.height * dpr);
    c.style.width = `${viewport.width}px`;
    c.style.height = `${viewport.height}px`;
    return c;
  };
  const pdfCanvas = mk('pdf-layer');
  const annoCanvas = mk(`anno-layer tool-${state.tool}`);
  const textLayerDiv = document.createElement('div');
  textLayerDiv.className = 'text-layer';
  textLayerDiv.style.width = `${viewport.width}px`;
  textLayerDiv.style.height = `${viewport.height}px`;
  textLayerDiv.style.setProperty('--scale-factor', String(viewport.scale));
  const formLayer = document.createElement('div');
  formLayer.className = `form-layer${state.formMode ? ' on' : ''}`;

  container.appendChild(pdfCanvas);
  container.appendChild(textLayerDiv);
  container.appendChild(annoCanvas);
  container.appendChild(formLayer);
  viewer.appendChild(container);

  const ctx = pdfCanvas.getContext('2d');
  ctx.scale(dpr, dpr);
  await page.render({ canvasContext: ctx, viewport }).promise;

  // Selectable, searchable text sits above the raster but below the annotation canvas.
  let textLines = [];
  try {
    const textContent = await page.getTextContent();
    const layer = new TextLayer({ textContentSource: textContent, container: textLayerDiv, viewport });
    await layer.render();
    // Keep the positioned runs: the text editor needs their geometry and font
    // family to put an edit box over the right line.
    textLines = groupTextLines(textContent);
  } catch (e) {
    console.warn(`Text layer failed on page ${pageIdx + 1}:`, e.message);
  }

  pageViews[pageIdx] = { container, pdfCanvas, annoCanvas, textLayerDiv, formLayer, viewport, page, textLines };
  applyToolPointerEvents(pageIdx);
  drawAnnotations(pageIdx);
  attachPageEvents(pageIdx);
  if (searchState.query) highlightPage(pageIdx);
}

// ---------------- Text layer, search, outline ----------------

// In Select mode the annotation canvas stops intercepting so the text layer can
// receive the drag; annotation hits are caught on the container first instead.
function applyToolPointerEvents(pageIdx) {
  const view = pageViews[pageIdx];
  if (!view) return;
  const selectMode = state.tool === 'select';
  view.annoCanvas.style.pointerEvents = selectMode ? 'none' : 'auto';
  view.textLayerDiv.classList.toggle('selectable', selectMode);
}

function applyToolPointerEventsAll() {
  for (let i = 0; i < pageViews.length; i++) applyToolPointerEvents(i);
}

const searchState = {
  query: '',
  caseSensitive: false,
  matches: [],      // { pageIdx, spanIdx, start, end }
  current: -1
};

// Flatten a page's text spans into one string plus an index back to the span
// each character came from, so a match spanning spans can still be highlighted.
function pageTextIndex(pageIdx) {
  const view = pageViews[pageIdx];
  if (!view) return null;
  const spans = [...view.textLayerDiv.querySelectorAll('span')]
    .filter(s => !s.classList.contains('search-hit'));
  let text = '';
  const map = [];
  spans.forEach((span, spanIdx) => {
    const t = span.textContent || '';
    for (let i = 0; i < t.length; i++) map.push({ spanIdx, offset: i });
    text += t;
  });
  return { spans, text, map };
}

function clearHighlights(pageIdx) {
  const view = pageViews[pageIdx];
  if (!view) return;
  view.textLayerDiv.querySelectorAll('span').forEach((span) => {
    if (span.querySelector('mark')) span.textContent = span.textContent;
  });
}

function highlightPage(pageIdx) {
  const view = pageViews[pageIdx];
  if (!view || !searchState.query) return;
  clearHighlights(pageIdx);

  const idx = pageTextIndex(pageIdx);
  if (!idx || !idx.text) return;

  const hay = searchState.caseSensitive ? idx.text : idx.text.toLowerCase();
  const needle = searchState.caseSensitive ? searchState.query : searchState.query.toLowerCase();
  if (!needle) return;

  // Collect the character ranges each span needs marked.
  const perSpan = new Map();
  let from = 0;
  while (true) {
    const at = hay.indexOf(needle, from);
    if (at === -1) break;
    for (let c = at; c < at + needle.length; c++) {
      const m = idx.map[c];
      if (!m) continue;
      if (!perSpan.has(m.spanIdx)) perSpan.set(m.spanIdx, []);
      perSpan.get(m.spanIdx).push(m.offset);
    }
    from = at + needle.length;
  }

  for (const [spanIdx, offsets] of perSpan) {
    const span = idx.spans[spanIdx];
    if (!span) continue;
    const t = span.textContent || '';
    const hit = new Set(offsets);
    const frag = document.createDocumentFragment();
    let buf = '';
    let marking = false;
    const flush = () => {
      if (!buf) return;
      if (marking) {
        const m = document.createElement('mark');
        m.className = 'search-hit';
        m.textContent = buf;
        frag.appendChild(m);
      } else {
        frag.appendChild(document.createTextNode(buf));
      }
      buf = '';
    };
    for (let i = 0; i < t.length; i++) {
      const on = hit.has(i);
      if (on !== marking) { flush(); marking = on; }
      buf += t[i];
    }
    flush();
    span.textContent = '';
    span.appendChild(frag);
  }
}

async function runSearch(query) {
  searchState.query = query;
  searchState.matches = [];
  searchState.current = -1;

  if (!query || !state.pdfDoc) {
    for (let i = 0; i < pageViews.length; i++) clearHighlights(i);
    updateSearchUI();
    return;
  }

  // Count matches across the whole document, not just rendered pages.
  const needle = searchState.caseSensitive ? query : query.toLowerCase();
  for (let i = 0; i < state.pages.length; i++) {
    const page = await state.pdfDoc.getPage(state.pages[i].srcIndex + 1);
    const content = await page.getTextContent();
    const text = content.items.map(it => it.str).join('');
    const hay = searchState.caseSensitive ? text : text.toLowerCase();
    let from = 0;
    while (true) {
      const at = hay.indexOf(needle, from);
      if (at === -1) break;
      searchState.matches.push({ pageIdx: i, at });
      from = at + needle.length;
    }
    highlightPage(i);
  }

  if (searchState.matches.length) gotoMatch(0);
  updateSearchUI();
}

function gotoMatch(n) {
  if (!searchState.matches.length) return;
  const count = searchState.matches.length;
  searchState.current = ((n % count) + count) % count;
  const m = searchState.matches[searchState.current];

  document.querySelectorAll('mark.search-hit.current').forEach(e => e.classList.remove('current'));
  goToPage(m.pageIdx);

  const view = pageViews[m.pageIdx];
  if (view) {
    // Nth hit on this page, in document order.
    const onPage = searchState.matches.filter(x => x.pageIdx === m.pageIdx).indexOf(m);
    const hits = view.textLayerDiv.querySelectorAll('mark.search-hit');
    const target = hits[onPage] || hits[0];
    if (target) {
      target.classList.add('current');
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }
  updateSearchUI();
}

function updateSearchUI() {
  const count = searchState.matches.length;
  $('search-count').textContent = count
    ? `${searchState.current + 1} / ${count}`
    : (searchState.query ? 'No matches' : '');
  $('search-prev').disabled = count === 0;
  $('search-next').disabled = count === 0;
}

function openSearch() {
  $('search-bar').classList.remove('hidden');
  const input = $('search-input');
  input.focus();
  input.select();
}

function closeSearch() {
  $('search-bar').classList.add('hidden');
  searchState.query = '';
  searchState.matches = [];
  searchState.current = -1;
  for (let i = 0; i < pageViews.length; i++) clearHighlights(i);
  updateSearchUI();
}

// ---------------- Outline / bookmarks ----------------

async function loadOutline() {
  state.outline = [];
  if (!state.pdfDoc) return;
  try {
    const raw = await state.pdfDoc.getOutline();
    if (!raw) return;
    const flatten = (nodes, depth) => {
      for (const n of nodes) {
        state.outline.push({ title: n.title, dest: n.dest, depth });
        if (n.items && n.items.length) flatten(n.items, depth + 1);
      }
    };
    flatten(raw, 0);
  } catch (e) {
    console.warn('Outline read failed:', e.message);
  }
}

async function gotoOutlineDest(dest) {
  try {
    const explicit = typeof dest === 'string' ? await state.pdfDoc.getDestination(dest) : dest;
    if (!explicit) return;
    const ref = explicit[0];
    const srcIndex = await state.pdfDoc.getPageIndex(ref);
    const idx = state.pages.findIndex(p => p.srcIndex === srcIndex);
    if (idx >= 0) goToPage(idx);
  } catch (e) {
    setStatus(`Could not follow bookmark: ${e.message}`);
  }
}

// ---------------- Side panel ----------------

function switchPanel(name) {
  state.panel = name;
  document.querySelectorAll('.nav-item[data-panel]').forEach(b => {
    const on = b.dataset.panel === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-current', on ? 'true' : 'false');
  });
  $('panel-title').textContent =
    { pages: 'Pages', recent: 'Recent', starred: 'Starred', outline: 'Outline', compare: 'Compare' }[name] || name;
  $('side-panel').classList.remove('hidden');
  renderPanel();
}

function renderPanel() {
  const content = $('panel-content');
  content.innerHTML = '';

  if (state.panel === 'compare') {
    const pre = document.createElement('pre');
    pre.className = 'compare-report';
    pre.textContent = state.compareReport
      || 'Run “Compare with…” from the Tools tab to see differences here.';
    content.appendChild(pre);
    return;
  }

  if (state.panel === 'outline') {
    if (!state.pages.length) {
      content.innerHTML = '<div class="panel-empty">No document open.</div>';
    } else if (!state.outline.length) {
      content.innerHTML = '<div class="panel-empty">This document has no bookmarks.</div>';
    } else {
      for (const item of state.outline) {
        const b = document.createElement('button');
        b.className = 'outline-item';
        b.textContent = item.title;
        b.title = item.title;
        b.style.paddingLeft = `${8 + item.depth * 12}px`;
        if (item.depth === 0) b.style.fontWeight = '600';
        b.addEventListener('click', () => gotoOutlineDest(item.dest));
        content.appendChild(b);
      }
    }
    return;
  }

  if (state.panel === 'pages') {
    if (!state.pages.length) {
      content.innerHTML = '<div class="panel-empty">No document open.</div>';
      return;
    }
    for (let i = 0; i < state.pages.length; i++) {
      const view = pageViews[i];
      if (!view) continue;
      const thumb = document.createElement('div');
      thumb.className = 'thumb' + (i === state.currentPage ? ' current' : '');
      const c = document.createElement('canvas');
      const scale = 150 / view.pdfCanvas.width;
      c.width = 150;
      c.height = Math.floor(view.pdfCanvas.height * scale);
      c.getContext('2d').drawImage(view.pdfCanvas, 0, 0, c.width, c.height);
      const num = document.createElement('span');
      num.className = 'thumb-num';
      num.textContent = String(i + 1);
      thumb.appendChild(c);
      thumb.appendChild(num);
      thumb.addEventListener('click', () => {
        setCurrentPage(i);
        view.container.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });

      // Drag a thumbnail onto another to move the page there.
      thumb.draggable = true;
      thumb.setAttribute('role', 'listitem');
      thumb.setAttribute('aria-label', `Page ${i + 1} of ${state.pages.length}`);
      thumb.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', String(i));
        e.dataTransfer.effectAllowed = 'move';
        thumb.classList.add('dragging');
      });
      thumb.addEventListener('dragend', () => {
        thumb.classList.remove('dragging');
        document.querySelectorAll('.thumb.drop-target').forEach(t => t.classList.remove('drop-target'));
      });
      thumb.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        thumb.classList.add('drop-target');
      });
      thumb.addEventListener('dragleave', () => thumb.classList.remove('drop-target'));
      thumb.addEventListener('drop', async (e) => {
        e.preventDefault();
        thumb.classList.remove('drop-target');
        const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
        if (isNaN(from) || from === i) return;
        const [moved] = state.pages.splice(from, 1);
        state.pages.splice(i, 0, moved);
        state.currentPage = i;
        markDirty();
        await renderAll();
        setStatus(`Moved page ${from + 1} to position ${i + 1}`);
      });

      content.appendChild(thumb);
    }
  } else {
    // recent / starred
    let list = getRecents();
    if (state.panel === 'starred') list = list.filter(r => r.starred);
    if (!list.length) {
      content.innerHTML = `<div class="panel-empty">${state.panel === 'starred' ? 'No starred files yet. Click ☆ on a recent file.' : 'No recent files yet.'}</div>`;
      return;
    }
    for (const r of list) {
      const item = document.createElement('div');
      item.className = 'recent-item';
      const icon = document.createElement('span');
      icon.textContent = '📄';
      const name = document.createElement('span');
      name.className = 'rname';
      name.textContent = r.name;
      name.title = r.path;
      const star = document.createElement('span');
      star.className = 'star' + (r.starred ? ' on' : '');
      star.textContent = r.starred ? '★' : '☆';
      star.addEventListener('click', (e) => {
        e.stopPropagation();
        const all = getRecents();
        const t = all.find(x => x.path === r.path);
        if (t) { t.starred = !t.starred; saveRecents(all); renderPanel(); }
      });
      item.appendChild(icon); item.appendChild(name); item.appendChild(star);
      item.addEventListener('click', async () => {
        try {
          const data = await window.api.readFile(r.path);
          await loadPdf(r.path, data);
        } catch {
          setStatus('File not found — removing from list');
          saveRecents(getRecents().filter(x => x.path !== r.path));
          renderPanel();
        }
      });
      content.appendChild(item);
    }
  }
}

function setCurrentPage(idx) {
  state.currentPage = Math.max(0, Math.min(idx, state.pages.length - 1));
  highlightCurrent();
  updatePageBar();
  updateQuickView();
}

function highlightCurrent() {
  if (state.panel !== 'pages') return;
  document.querySelectorAll('.thumb').forEach((t, i) =>
    t.classList.toggle('current', i === state.currentPage));
}

function updatePageBar() {
  $('pb-page').value = state.pages.length ? String(state.currentPage + 1) : '0';
  $('pb-count').textContent = `/ ${state.pages.length}`;
}

// ---------------- Quick View panel ----------------

function updateQuickView() {
  $('qv-name').textContent = state.filePath ? basename(state.filePath) : '—';
  $('qv-name').title = state.filePath || '';
  $('qv-pages').textContent = state.pages.length || '—';
  if (state.fileInfo) {
    const mb = state.fileInfo.sizeBytes / (1024 * 1024);
    $('qv-size').textContent = mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(state.fileInfo.sizeBytes / 1024)} KB`;
    $('qv-modified').textContent = new Date(state.fileInfo.modified).toLocaleDateString();
  } else {
    $('qv-size').textContent = '—';
    $('qv-modified').textContent = '—';
  }
  const view = pageViews[state.currentPage];
  if (view) {
    const wmm = Math.round(view.viewport.width / state.zoom / 72 * 25.4);
    const hmm = Math.round(view.viewport.height / state.zoom / 72 * 25.4);
    $('qv-pagesize').textContent = `${wmm} × ${hmm} mm`;
    $('qv-orient').textContent = wmm > hmm ? 'Landscape' : 'Portrait';
  } else {
    $('qv-pagesize').textContent = '—';
    $('qv-orient').textContent = '—';
  }
}

// ---------------- Annotation drawing ----------------

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function annoBBoxView(view, a) {
  const map = (x, y) => view.viewport.convertToViewportPoint(x, y);
  let corners;
  if (a.type === 'text') {
    const w = a.text.length * a.size * 0.55;
    corners = [map(a.x, a.y), map(a.x + w, a.y + a.size)];
  } else if (a.type === 'rect' || a.type === 'ellipse') {
    corners = [map(a.x1, a.y1), map(a.x2, a.y2)];
  } else if (a.type === 'image' || a.type === 'textedit' || a.type === 'note') {
    corners = [map(a.x, a.y), map(a.x + a.w, a.y + a.h)];
  } else {
    corners = a.points.map(p => map(p.x, p.y));
  }
  const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

function drawAnnotations(pageIdx, temp = null) {
  const view = pageViews[pageIdx];
  if (!view) return;
  const entry = state.pages[pageIdx];
  const ctx = view.annoCanvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, view.annoCanvas.width, view.annoCanvas.height);

  const toView = (pt) => {
    const [vx, vy] = view.viewport.convertToViewportPoint(pt.x, pt.y);
    return { x: vx, y: vy };
  };

  const drawOne = (a) => {
    if (a.type === 'text') {
      const p = toView({ x: a.x, y: a.y });
      ctx.font = `${a.size * state.zoom}px Helvetica, Arial, sans-serif`;
      ctx.fillStyle = a.color;
      ctx.globalAlpha = 1;
      ctx.fillText(a.text, p.x, p.y);
    } else if (a.type === 'rect' || a.type === 'ellipse') {
      const b = annoBBoxView(view, a);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = a.color;
      ctx.lineWidth = a.width * state.zoom;
      if (a.type === 'rect') ctx.strokeRect(b.x, b.y, b.w, b.h);
      else {
        ctx.beginPath();
        ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (a.type === 'textedit') {
      const b = annoBBoxView(view, a);
      ctx.globalAlpha = 1;
      // Cover the original line, then draw the replacement on the same baseline.
      ctx.fillStyle = a.bg || '#ffffff';
      ctx.fillRect(b.x - 1, b.y - 1, b.w + 2, b.h + 2);
      const css = cssFontFor(a.family, a.bold);
      ctx.fillStyle = a.color || '#000000';
      ctx.font = `${css.weight} ${a.size * state.zoom}px ${css.stack}`;
      const base = toView({ x: a.x, y: a.y });
      ctx.fillText(a.text, base.x, base.y);
    } else if (a.type === 'note') {
      const b = annoBBoxView(view, a);
      const s = Math.max(16, b.w);
      ctx.globalAlpha = 1;
      ctx.fillStyle = a.color || '#ffd43b';
      ctx.strokeStyle = '#8a6d00';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(b.x, b.y, s, s, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#4a3a00';
      ctx.font = `bold ${s * 0.68}px Helvetica, Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', b.x + s / 2, b.y + s / 2 + 1);
      ctx.textAlign = 'start';
      ctx.textBaseline = 'alphabetic';
    } else if (a.type === 'redact') {
      const b = annoBBoxView(view, a);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#000';
      ctx.fillRect(b.x, b.y, b.w, b.h);
      // Dashed outline marks it as pending until the redaction is applied.
      ctx.strokeStyle = '#e03131';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.setLineDash([]);
    } else if (a.type === 'image') {
      const b = annoBBoxView(view, a);
      let img = imageCache.get(a);
      if (!img) {
        img = new Image();
        img.onload = () => drawAnnotations(pageIdx);
        img.src = `data:image/${a.fmt === 'png' ? 'png' : 'jpeg'};base64,${a.dataB64}`;
        imageCache.set(a, img);
      }
      if (img.complete && img.naturalWidth) {
        ctx.globalAlpha = 1;
        ctx.drawImage(img, b.x, b.y, b.w, b.h);
      }
    } else {
      ctx.globalAlpha = a.opacity;
      ctx.strokeStyle = a.color;
      ctx.lineWidth = a.width * state.zoom;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      a.points.forEach((pt, i) => {
        const p = toView(pt);
        if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  };

  entry.annotations.forEach((a, ai) => {
    drawOne(a);
    const isSel = state.selected && state.selected.pageIdx === pageIdx && state.selected.annoIdx === ai;
    if (isSel) {
      const b = annoBBoxView(view, a);
      ctx.strokeStyle = '#6c5ce7';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
      ctx.setLineDash([]);
    }
  });

  // watermark preview
  if (state.watermark) {
    ctx.save();
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = '#555';
    const w = view.viewport.width, h = view.viewport.height;
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-Math.PI / 4);
    ctx.font = `${48 * state.zoom}px Helvetica, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(state.watermark.text, 0, 0);
    ctx.restore();
  }

  // Header / footer / Bates preview, positioned in PDF space then mapped over.
  if (state.header || state.footer || state.bates) {
    const [pw, ph] = [view.viewport.width / state.zoom, view.viewport.height / state.zoom];
    const measure = (text, size) => {
      ctx.font = `${size}px Helvetica, Arial, sans-serif`;
      return ctx.measureText(text).width;
    };
    ctx.save();
    ctx.fillStyle = '#333';
    ctx.globalAlpha = 1;
    for (const st of stampsForPage(pageIdx, pw, ph, measure)) {
      const p = toView({ x: st.x, y: st.y });
      ctx.font = `${st.size * state.zoom}px Helvetica, Arial, sans-serif`;
      ctx.fillText(st.text, p.x, p.y);
    }
    ctx.restore();
  }

  const cropped = state.pages[pageIdx] && state.pages[pageIdx].crop;
  if (cropped) {
    const { l, b, r, t } = cropped;
    const W = view.viewport.width, H = view.viewport.height;
    const z = state.zoom;
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = "#9a9aa8";
    ctx.fillRect(0, 0, W, t * z);
    ctx.fillRect(0, H - b * z, W, b * z);
    ctx.fillRect(0, t * z, l * z, H - (t + b) * z);
    ctx.fillRect(W - r * z, t * z, r * z, H - (t + b) * z);
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = "#6c5ce7";
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(l * z, t * z, W - (l + r) * z, H - (t + b) * z);
    ctx.restore();
  }

  if (temp) drawOne(temp);
}

function redrawAllAnnotations() {
  for (let i = 0; i < state.pages.length; i++) drawAnnotations(i);
}

// ---------------- Page interaction ----------------

function attachPageEvents(pageIdx) {
  const view = pageViews[pageIdx];
  // Listen on the container: in Select mode the annotation canvas is
  // pointer-events:none so the text layer can handle selection, but events
  // still bubble up to here.
  const canvas = view.container;

  const toPdfPoint = (evt) => {
    const rect = view.annoCanvas.getBoundingClientRect();
    const [px, py] = view.viewport.convertToPdfPoint(evt.clientX - rect.left, evt.clientY - rect.top);
    return { x: px, y: py };
  };

  let drawing = null;   // temp ink/highlight
  let shaping = null;   // temp rect/ellipse
  let dragging = null;

  canvas.addEventListener('mousedown', (evt) => {
    setCurrentPage(pageIdx);
    const pdfPt = toPdfPoint(evt);

    // Select mode: claim the event only when an annotation is actually under
    // the cursor, otherwise let it through so the text layer can select.
    if (state.tool === 'select') {
      const overAnnotation = hitTest(pageIdx, pdfPt);
      if (overAnnotation === null || overAnnotation === undefined) {
        if (state.selected) { state.selected = null; redrawAllAnnotations(); }
        return;
      }
      evt.preventDefault();
    }

    if (state.tool === 'draw' || state.tool === 'highlight') {
      drawing = {
        type: state.tool === 'draw' ? 'ink' : 'highlight',
        points: [pdfPt],
        color: state.color,
        width: state.tool === 'draw' ? Math.max(2, state.fontSize / 8) : 14,
        opacity: state.tool === 'draw' ? 1 : 0.35
      };
    } else if (state.tool === 'rect' || state.tool === 'ellipse') {
      shaping = {
        type: state.tool,
        x1: pdfPt.x, y1: pdfPt.y, x2: pdfPt.x, y2: pdfPt.y,
        color: state.color,
        width: Math.max(2, state.fontSize / 8)
      };
    } else if (state.tool === 'eraser') {
      const hit = hitTest(pageIdx, pdfPt);
      if (hit !== null && hit !== undefined) {
        const [removed] = state.pages[pageIdx].annotations.splice(hit, 1);
        state.undoStack.push({ action: 'delete', pageIdx, anno: removed, annoIdx: hit });
        markDirty();
        drawAnnotations(pageIdx);
      }
    } else if (state.tool === 'select') {
      const hit = hitTest(pageIdx, pdfPt);
      if (hit !== null && hit !== undefined) {
        state.selected = { pageIdx, annoIdx: hit };
        const anno = state.pages[pageIdx].annotations[hit];
        dragging = { startPdf: pdfPt, orig: JSON.parse(JSON.stringify(anno)), anno };
      } else {
        state.selected = null;
      }
      redrawAllAnnotations();
    }
  });

  canvas.addEventListener('mousemove', (evt) => {
    if (drawing) {
      drawing.points.push(toPdfPoint(evt));
      drawAnnotations(pageIdx, drawing);
    } else if (shaping) {
      const p = toPdfPoint(evt);
      shaping.x2 = p.x; shaping.y2 = p.y;
      drawAnnotations(pageIdx, shaping);
    } else if (dragging && state.selected) {
      const p = toPdfPoint(evt);
      const dx = p.x - dragging.startPdf.x;
      const dy = p.y - dragging.startPdf.y;
      const anno = state.pages[pageIdx].annotations[state.selected.annoIdx];
      const o = dragging.orig;
      if (anno.type === 'text' || anno.type === 'image' || anno.type === 'textedit' || anno.type === 'note') {
        anno.x = o.x + dx; anno.y = o.y + dy;
      } else if (anno.type === 'rect' || anno.type === 'ellipse') {
        anno.x1 = o.x1 + dx; anno.y1 = o.y1 + dy;
        anno.x2 = o.x2 + dx; anno.y2 = o.y2 + dy;
      } else {
        anno.points = o.points.map(pt => ({ x: pt.x + dx, y: pt.y + dy }));
      }
      drawAnnotations(pageIdx);
    }
  });

  window.addEventListener('mouseup', () => {
    if (drawing) {
      if (drawing.points.length > 1) {
        state.pages[pageIdx].annotations.push(drawing);
        state.undoStack.push({ action: 'add', pageIdx, annoIdx: state.pages[pageIdx].annotations.length - 1 });
        markDirty();
      }
      drawing = null;
      drawAnnotations(pageIdx);
    }
    if (shaping) {
      if (Math.abs(shaping.x2 - shaping.x1) > 3 && Math.abs(shaping.y2 - shaping.y1) > 3) {
        state.pages[pageIdx].annotations.push(shaping);
        state.undoStack.push({ action: 'add', pageIdx, annoIdx: state.pages[pageIdx].annotations.length - 1 });
        markDirty();
      }
      shaping = null;
      drawAnnotations(pageIdx);
    }
    if (dragging) { markDirty(); dragging = null; }
  });

  canvas.addEventListener('click', (evt) => {
    if (state.tool === 'note') { addStickyNote(pageIdx, toPdfPoint(evt)); return; }
    if (state.tool === 'edittext') { beginTextEdit(pageIdx, toPdfPoint(evt)); return; }
    if (state.tool !== 'text') return;
    const rect = canvas.getBoundingClientRect();
    showTextInput(pageIdx, evt.clientX - rect.left, evt.clientY - rect.top);
  });
}

function hitTest(pageIdx, pdfPt) {
  const entry = state.pages[pageIdx];
  const tolerance = 6 / state.zoom;
  for (let i = entry.annotations.length - 1; i >= 0; i--) {
    const a = entry.annotations[i];
    if (a.type === 'text') {
      const w = a.text.length * a.size * 0.55;
      if (pdfPt.x >= a.x - 3 && pdfPt.x <= a.x + w + 3 &&
          pdfPt.y >= a.y - 3 && pdfPt.y <= a.y + a.size + 3) return i;
    } else if (a.type === 'rect' || a.type === 'ellipse') {
      const minX = Math.min(a.x1, a.x2) - tolerance, maxX = Math.max(a.x1, a.x2) + tolerance;
      const minY = Math.min(a.y1, a.y2) - tolerance, maxY = Math.max(a.y1, a.y2) + tolerance;
      if (pdfPt.x >= minX && pdfPt.x <= maxX && pdfPt.y >= minY && pdfPt.y <= maxY) return i;
    } else if (a.type === 'image' || a.type === 'textedit' || a.type === 'note') {
      if (pdfPt.x >= a.x && pdfPt.x <= a.x + a.w && pdfPt.y >= a.y && pdfPt.y <= a.y + a.h) return i;
    } else {
      const tol = tolerance + a.width / 2;
      for (const p of a.points) {
        if (Math.hypot(p.x - pdfPt.x, p.y - pdfPt.y) <= tol) return i;
      }
    }
  }
  return null;
}

// ---------------- Text input ----------------

function showTextInput(pageIdx, canvasX, canvasY) {
  removeTextInput();
  const view = pageViews[pageIdx];
  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'text-input';
  const sizePx = state.fontSize * state.zoom;
  input.style.left = `${canvasX}px`;
  input.style.top = `${canvasY - sizePx}px`;
  input.style.fontSize = `${sizePx}px`;
  input.style.color = state.color;
  view.container.appendChild(input);
  setTimeout(() => input.focus(), 0);

  const commit = () => {
    const text = input.value.trim();
    if (text) {
      const [px, py] = view.viewport.convertToPdfPoint(canvasX, canvasY);
      state.pages[pageIdx].annotations.push({ type: 'text', x: px, y: py, size: state.fontSize, color: state.color, text });
      state.undoStack.push({ action: 'add', pageIdx, annoIdx: state.pages[pageIdx].annotations.length - 1 });
      markDirty();
      drawAnnotations(pageIdx);
    }
    removeTextInput();
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit();
    if (e.key === 'Escape') removeTextInput();
    e.stopPropagation();
  });
  input.addEventListener('blur', commit);
}

function removeTextInput() { $('text-input')?.remove(); }

// ---------------- Images & signature ----------------

function placeImageAnnotation(dataB64, fmt, widthPdf = 200) {
  const pageIdx = state.currentPage;
  const view = pageViews[pageIdx];
  if (!view) return;
  const img = new Image();
  img.onload = () => {
    const w = widthPdf;
    const h = w * img.naturalHeight / img.naturalWidth;
    // center of page in PDF space
    const [cx, cy] = view.viewport.convertToPdfPoint(view.viewport.width / 2, view.viewport.height / 2);
    const anno = { type: 'image', x: cx - w / 2, y: cy - h / 2, w, h, dataB64, fmt };
    state.pages[pageIdx].annotations.push(anno);
    imageCache.set(anno, img);
    state.undoStack.push({ action: 'add', pageIdx, annoIdx: state.pages[pageIdx].annotations.length - 1 });
    state.selected = { pageIdx, annoIdx: state.pages[pageIdx].annotations.length - 1 };
    setTool('select');
    markDirty();
    drawAnnotations(pageIdx);
    setStatus('Image placed — drag to position');
  };
  img.src = `data:image/${fmt === 'png' ? 'png' : 'jpeg'};base64,${dataB64}`;
}

async function addImage() {
  if (!state.pages.length) return;
  const result = await window.api.openImage();
  if (!result) return;
  placeImageAnnotation(result.dataB64, result.fmt);
}

// Signature modal
let sigDrawing = false, sigDirty = false;

function openSignatureModal() {
  if (!state.pages.length) return;
  const modal = $('sig-modal');
  const c = $('sig-canvas');
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#1a1a6e';
  sigDirty = false;
  modal.classList.remove('hidden');
}

function wireSignatureModal() {
  const modal = $('sig-modal');
  const c = $('sig-canvas');
  const ctx = c.getContext('2d');
  const pos = (e) => {
    const r = c.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  c.addEventListener('mousedown', (e) => {
    sigDrawing = true; sigDirty = true;
    const p = pos(e);
    ctx.beginPath(); ctx.moveTo(p.x, p.y);
  });
  c.addEventListener('mousemove', (e) => {
    if (!sigDrawing) return;
    const p = pos(e);
    ctx.lineTo(p.x, p.y); ctx.stroke();
  });
  window.addEventListener('mouseup', () => { sigDrawing = false; });
  $('sig-clear').addEventListener('click', () => { ctx.clearRect(0, 0, c.width, c.height); sigDirty = false; });
  $('sig-cancel').addEventListener('click', () => modal.classList.add('hidden'));
  $('sig-use').addEventListener('click', () => {
    if (!sigDirty) { modal.classList.add('hidden'); return; }
    const dataUrl = c.toDataURL('image/png');
    modal.classList.add('hidden');
    placeImageAnnotation(dataUrl.split(',')[1], 'png', 160);
  });
}

// ---------------- Page operations ----------------

async function rotateCurrent(deltaDeg) {
  if (!state.pages.length) return;
  const entry = state.pages[state.currentPage];
  entry.extraRotation = ((entry.extraRotation + deltaDeg) % 360 + 360) % 360;
  markDirty();
  await renderAll();
}

async function deleteCurrentPage() {
  if (state.pages.length <= 1) { setStatus('Cannot delete the only page'); return; }
  state.pages.splice(state.currentPage, 1);
  state.currentPage = Math.min(state.currentPage, state.pages.length - 1);
  state.selected = null;
  markDirty();
  await renderAll();
  setStatus(`Page deleted — ${state.pages.length} remaining`);
}

async function moveCurrentPage(delta) {
  const i = state.currentPage, j = i + delta;
  if (j < 0 || j >= state.pages.length) return;
  [state.pages[i], state.pages[j]] = [state.pages[j], state.pages[i]];
  state.currentPage = j;
  markDirty();
  await renderAll();
}

function goToPage(idx) {
  if (!state.pages.length) return;
  setCurrentPage(idx);
  pageViews[state.currentPage]?.container.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------------- Undo / redo ----------------

function deleteSelectedAnnotation() {
  if (!state.selected) return;
  const { pageIdx, annoIdx } = state.selected;
  const [removed] = state.pages[pageIdx].annotations.splice(annoIdx, 1);
  state.undoStack.push({ action: 'delete', pageIdx, anno: removed, annoIdx });
  state.selected = null;
  markDirty();
  drawAnnotations(pageIdx);
}

function undo() {
  const op = state.undoStack.pop();
  if (!op) return;
  if (op.action === 'add') {
    const [removed] = state.pages[op.pageIdx].annotations.splice(op.annoIdx, 1);
    state.redoStack.push({ action: 'add', pageIdx: op.pageIdx, anno: removed, annoIdx: op.annoIdx });
    if (state.selected && state.selected.pageIdx === op.pageIdx) state.selected = null;
  } else if (op.action === 'delete') {
    state.pages[op.pageIdx].annotations.splice(op.annoIdx, 0, op.anno);
    state.redoStack.push({ action: 'delete', pageIdx: op.pageIdx, annoIdx: op.annoIdx });
  }
  drawAnnotations(op.pageIdx);
}

function redo() {
  const op = state.redoStack.pop();
  if (!op) return;
  if (op.action === 'add') {
    state.pages[op.pageIdx].annotations.splice(op.annoIdx, 0, op.anno);
    state.undoStack.push({ action: 'add', pageIdx: op.pageIdx, annoIdx: op.annoIdx });
  } else if (op.action === 'delete') {
    const [removed] = state.pages[op.pageIdx].annotations.splice(op.annoIdx, 1);
    state.undoStack.push({ action: 'delete', pageIdx: op.pageIdx, anno: removed, annoIdx: op.annoIdx });
  }
  drawAnnotations(op.pageIdx);
}

// ---------------- Saving ----------------

const sanitize = (t) => t.replace(/[^\x20-\x7E]/g, '?');

const APP_NAME = 'QuickPDF Editor';

// Saved files otherwise advertise the PDF library as their authoring tool.
function stampMetadata(doc) {
  try {
    doc.setProducer(APP_NAME);
    doc.setCreator(APP_NAME);
    doc.setModificationDate(new Date());
  } catch (e) { console.warn('Metadata stamp failed:', e.message); }
}

// True when pages were reordered, deleted, or merged in — the only cases that
// force a full document rebuild.
function structureChanged() {
  const now = state.pages.map(p => p.srcIndex);
  return now.length !== state.originalOrder.length ||
         now.some((v, i) => v !== state.originalOrder[i]);
}

function applyFormValues(doc) {
  if (!state.formFields.some(f => f.value !== f.initial)) return false;
  try {
    const form = doc.getForm();
    const done = new Set();
    for (const f of state.formFields) {
      try {
        if (f.type === 'text') form.getTextField(f.name).setText(f.value || '');
        else if (f.type === 'checkbox') { const cb = form.getCheckBox(f.name); f.value ? cb.check() : cb.uncheck(); }
        else if (f.type === 'dropdown' && f.value) form.getDropdown(f.name).select(f.value);
        else if (f.type === 'optionlist' && f.value) form.getOptionList(f.name).select(f.value);
        else if (f.type === 'radio' && f.value) {
          // Several widgets share one group; selecting once is enough.
          if (!done.has(f.name)) { form.getRadioGroup(f.name).select(f.value); done.add(f.name); }
        }
      } catch (e) { console.warn(`Field ${f.name}:`, e.message); }
    }
    form.updateFieldAppearances();
    return true;
  } catch (e) {
    console.warn('Form fill failed:', e.message);
    return false;
  }
}

async function drawAnnotationsOnPage(doc, page, entry, font, pageIdx = 0) {
  for (const a of entry.annotations) {
    const c = a.color ? hexToRgb(a.color) : { r: 0, g: 0, b: 0 };
    const color = rgb(c.r / 255, c.g / 255, c.b / 255);
    if (a.type === 'text') {
      let text = a.text;
      try { font.widthOfTextAtSize(text, a.size); } catch { text = sanitize(text); }
      try { page.drawText(text, { x: a.x, y: a.y, size: a.size, font, color }); }
      catch { page.drawText(sanitize(text), { x: a.x, y: a.y, size: a.size, font, color }); }
    } else if (a.type === 'rect') {
      page.drawRectangle({
        x: Math.min(a.x1, a.x2), y: Math.min(a.y1, a.y2),
        width: Math.abs(a.x2 - a.x1), height: Math.abs(a.y2 - a.y1),
        borderColor: color, borderWidth: a.width
      });
    } else if (a.type === 'ellipse') {
      page.drawEllipse({
        x: (a.x1 + a.x2) / 2, y: (a.y1 + a.y2) / 2,
        xScale: Math.abs(a.x2 - a.x1) / 2, yScale: Math.abs(a.y2 - a.y1) / 2,
        borderColor: color, borderWidth: a.width
      });
    } else if (a.type === 'textedit') {
      // Cover the original run, then redraw it in a font embedded here, so every
      // character is available regardless of what the page's own font subset held.
      const bgc = hexToRgb(a.bg || '#ffffff');
      page.drawRectangle({
        x: a.x - 1, y: a.y - 1, width: a.w + 2, height: a.h + 2,
        color: rgb(bgc.r / 255, bgc.g / 255, bgc.b / 255)
      });
      try {
        const f = await doc.embedFont(standardFontFor(a.family, a.bold));
        page.drawText(sanitize(a.text), {
          x: a.x, y: a.y, size: a.size, font: f,
          color: rgb(c.r / 255, c.g / 255, c.b / 255)
        });
      } catch (e) { console.warn('Text edit draw failed:', e.message); }
    } else if (a.type === 'note') {
      // Written as a real PDF annotation by attachNoteAnnotations, not drawn.
    } else if (a.type === 'redact') {
      // Cosmetic only on this path: the text underneath is still in the file.
      // Apply Redactions is what actually removes it.
      const cover = a.coverColor ? hexToRgb(a.coverColor) : { r: 0, g: 0, b: 0 };
      page.drawRectangle({
        x: Math.min(a.x1, a.x2), y: Math.min(a.y1, a.y2),
        width: Math.abs(a.x2 - a.x1), height: Math.abs(a.y2 - a.y1),
        color: rgb(cover.r / 255, cover.g / 255, cover.b / 255)
      });
    } else if (a.type === 'image') {
      try {
        const img = a.fmt === 'png' ? await doc.embedPng(a.dataB64) : await doc.embedJpg(a.dataB64);
        page.drawImage(img, { x: a.x, y: a.y, width: a.w, height: a.h });
      } catch (e) { console.warn('Image embed failed:', e.message); }
    } else {
      for (let k = 0; k < a.points.length - 1; k++) {
        page.drawLine({
          start: a.points[k], end: a.points[k + 1],
          thickness: a.width, color, opacity: a.opacity, lineCap: 1
        });
      }
    }
  }

  if (state.watermark) {
    const { width: pw, height: ph } = page.getSize();
    const size = 48;
    const tw = font.widthOfTextAtSize(sanitize(state.watermark.text), size);
    const cos = Math.cos(Math.PI / 4), sin = Math.sin(Math.PI / 4);
    page.drawText(sanitize(state.watermark.text), {
      x: pw / 2 - (tw / 2) * cos,
      y: ph / 2 - (tw / 2) * sin,
      size, font, color: rgb(0.4, 0.4, 0.4),
      opacity: 0.14, rotate: degrees(45)
    });
  }

  if (state.header || state.footer || state.bates) {
    const { width: pw, height: ph } = page.getSize();
    const measure = (text, size) => font.widthOfTextAtSize(sanitize(text), size);
    for (const st of stampsForPage(pageIdx, pw, ph, measure)) {
      page.drawText(sanitize(st.text), {
        x: st.x, y: st.y, size: st.size, font, color: rgb(0.2, 0.2, 0.2)
      });
    }
  }
}

/**
 * PATH 1 — In-place edit. Loads the original document and modifies it directly,
 * so the AcroForm stays live, tags/structure survive, and nothing is rebuilt.
 * Used whenever page order is untouched. This is what makes government forms safe.
 */
async function buildInPlace() {
  const doc = await PDFDocument.load(state.originalBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
    ...(state.password ? { password: state.password } : {})
  });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  applyFormValues(doc);

  const pages = doc.getPages();
  for (let i = 0; i < state.pages.length; i++) {
    const entry = state.pages[i];
    const page = pages[entry.srcIndex];
    if (!page) continue;
    if (entry.extraRotation) {
      page.setRotation(degrees(((page.getRotation().angle || 0) + entry.extraRotation) % 360));
    }
    applyCropToPage(page, entry);
    attachNoteAnnotations(doc, page, entry);
    await drawAnnotationsOnPage(doc, page, entry, font, i);
  }

  if (state.flattenForms && state.formFields.length) {
    try { doc.getForm().flatten(); } catch (e) { console.warn('Flatten failed:', e.message); }
  }
  stampMetadata(doc);
  return doc.save();
}

/**
 * PATH 3 — Rasterize. For encrypted documents, which pdf-lib cannot decrypt and
 * would serialize to garbage. Renders each page through pdf.js (which CAN decrypt)
 * and assembles an unlocked image-based PDF. Lossy, but produces a usable file.
 */
async function buildRasterized() {
  const outDoc = await PDFDocument.create();
  const font = await outDoc.embedFont(StandardFonts.Helvetica);

  // Render from a private document instance: the page proxies backing the
  // on-screen canvases already own render tasks, and reusing them deadlocks.
  const task = pdfjsLib.getDocument({
    data: state.originalBytes.slice(0),
    ...(state.password ? { password: state.password } : {})
  });
  const doc = await task.promise;

  try {
  for (let i = 0; i < state.pages.length; i++) {
    const entry = state.pages[i];
    const page = await doc.getPage(entry.srcIndex + 1);
    const viewport = page.getViewport({
      scale: 2,
      rotation: (page.rotate + entry.extraRotation) % 360
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

    const b64 = canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
    const img = await outDoc.embedJpg(b64);
    // Lay the raster out at the page's own point size, so annotation
    // coordinates (stored in PDF space) still land correctly.
    const unscaled = page.getViewport({ scale: 1, rotation: (page.rotate + entry.extraRotation) % 360 });
    const outPage = outDoc.addPage([unscaled.width, unscaled.height]);
    outPage.drawImage(img, { x: 0, y: 0, width: unscaled.width, height: unscaled.height });
    applyCropToPage(outPage, entry);
    await drawAnnotationsOnPage(outDoc, outPage, entry, font, i);
  }
  } finally {
    await doc.destroy();
  }
  stampMetadata(outDoc);
  return outDoc.save();
}

/**
 * PATH 2 — Rebuild. Only when pages were reordered or deleted. copyPages cannot
 * carry the AcroForm dictionary, so form values must be flattened to survive.
 */
async function buildRebuilt() {
  const srcDoc = await PDFDocument.load(state.originalBytes, {
    ignoreEncryption: true,
    ...(state.password ? { password: state.password } : {})
  });

  if (applyFormValues(srcDoc) || state.formFields.length) {
    try { srcDoc.getForm().flatten(); } catch (e) { console.warn('Flatten failed:', e.message); }
  }

  const outDoc = await PDFDocument.create();
  const font = await outDoc.embedFont(StandardFonts.Helvetica);
  const copied = await outDoc.copyPages(srcDoc, state.pages.map(p => p.srcIndex));

  for (let i = 0; i < copied.length; i++) {
    const page = copied[i];
    const entry = state.pages[i];
    outDoc.addPage(page);
    if (entry.extraRotation) {
      page.setRotation(degrees(((page.getRotation().angle || 0) + entry.extraRotation) % 360));
    }
    applyCropToPage(page, entry);
    attachNoteAnnotations(outDoc, page, entry);
    await drawAnnotationsOnPage(outDoc, page, entry, font, i);
  }
  stampMetadata(outDoc);
  return outDoc.save();
}

async function buildPdfBytes() {
  if (!state.docFlags.pdfLibUsable) return { bytes: await buildRasterized(), mode: 'rasterized' };
  if (structureChanged()) return { bytes: await buildRebuilt(), mode: 'rebuilt' };
  return { bytes: await buildInPlace(), mode: 'in-place' };
}

async function save(as = false) {
  if (!state.originalBytes) return;

  // A normal save covers content; it does not remove it. Say so before writing
  // a file whose old text is still sitting underneath the new.
  if (hasRedactions() || hasTextEdits()) {
    const what = hasRedactions() && hasTextEdits() ? 'redaction marks and text replacements'
      : hasRedactions() ? 'redaction marks' : 'text replacements';
    const where = hasRedactions() && !hasTextEdits()
      ? '“Apply Redactions” in the Protect tab'
      : hasTextEdits() && !hasRedactions()
        ? '“Apply Permanently” in the Edit tab'
        : 'the Apply actions in the Edit and Protect tabs';
    const go = await confirmModal({
      title: `This save does not remove the covered text`,
      body: `The ${what} are drawn over the page, but the original characters stay in the file and can still be extracted. ` +
            `Use ${where} to remove them permanently.`,
      okLabel: 'Save anyway'
    });
    if (!go) return;
  }

  setStatus('Saving…');
  try {
    const { bytes, mode } = await buildPdfBytes();
    const note = {
      'in-place': 'structure preserved',
      'rebuilt': 'pages rebuilt, form flattened',
      'rasterized': 'unlocked flattened copy'
    }[mode];
    if (as || !state.filePath) {
      const suggested = state.filePath ? basename(state.filePath).replace(/\.pdf$/i, '-edited.pdf') : 'document.pdf';
      const savedPath = await window.api.savePdfAs(suggested, bytes);
      if (!savedPath) { setStatus(''); return; }
      setStatus(`Saved: ${basename(savedPath)} — ${note}`);
      addRecent(savedPath);
    } else {
      await window.api.writeFile(state.filePath, bytes);
      setStatus(`Saved: ${basename(state.filePath)} — ${note}`);
    }
    state.dirty = false;
  } catch (err) {
    console.error(err);
    setStatus(`Save failed: ${err.message}`);
  }
}

// ---------------- Merge ----------------

// Documents queued in the merge dialog, in output order.
let mergeQueue = [];

async function describePdf(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  let fields = 0;
  try { fields = doc.getForm().getFields().length; } catch { /* no AcroForm */ }
  return { pages: doc.getPageCount(), fields, encrypted: !!doc.isEncrypted };
}

async function openMergeDialog() {
  mergeQueue = [];

  // The document already open is the one people expect to merge into.
  if (state.originalBytes) {
    try {
      const info = await describePdf(state.originalBytes);
      mergeQueue.push({
        name: basename(state.filePath) || 'Current document',
        data: state.originalBytes.slice(0),
        current: true,
        ...info
      });
    } catch (e) { console.warn('Could not queue current document:', e.message); }
  }

  renderMergeList();
  $('merge-modal').classList.remove('hidden');
}

async function addFilesToMerge() {
  const files = await window.api.openMultiplePdfs();
  if (!files) return;
  for (const f of files) {
    try {
      const info = await describePdf(f.data);
      mergeQueue.push({ name: basename(f.filePath), data: f.data, current: false, ...info });
    } catch (e) {
      setStatus(`Could not read ${basename(f.filePath)}: ${e.message}`);
    }
  }
  renderMergeList();
}

function renderMergeList() {
  const list = $('merge-list');
  list.innerHTML = '';

  if (!mergeQueue.length) {
    list.innerHTML = '<div class="merge-empty">No documents queued. Choose &ldquo;Add files&hellip;&rdquo;.</div>';
  } else {
    mergeQueue.forEach((item, i) => {
      const row = document.createElement('div');
      row.className = 'merge-row';

      const icon = document.createElement('span');
      icon.className = 'mi';
      icon.textContent = '\u{1F4C4}';

      const name = document.createElement('span');
      name.className = 'mname';
      name.textContent = item.name;
      name.title = item.name;

      row.append(icon, name);

      if (item.current) {
        const tag = document.createElement('span');
        tag.className = 'mcur';
        tag.textContent = 'OPEN';
        row.appendChild(tag);
      }

      const pages = document.createElement('span');
      pages.className = 'mpages';
      pages.textContent = `${item.pages} page${item.pages === 1 ? '' : 's'}` +
        (item.fields ? ` · ${item.fields} field${item.fields === 1 ? '' : 's'}` : '');
      row.appendChild(pages);

      const mk = (label, title, disabled, fn) => {
        const b = document.createElement('button');
        b.className = 'mbtn';
        b.textContent = label;
        b.title = title;
        b.disabled = disabled;
        b.addEventListener('click', fn);
        return b;
      };
      row.appendChild(mk('↑', 'Move up', i === 0, () => {
        [mergeQueue[i - 1], mergeQueue[i]] = [mergeQueue[i], mergeQueue[i - 1]];
        renderMergeList();
      }));
      row.appendChild(mk('↓', 'Move down', i === mergeQueue.length - 1, () => {
        [mergeQueue[i + 1], mergeQueue[i]] = [mergeQueue[i], mergeQueue[i + 1]];
        renderMergeList();
      }));
      row.appendChild(mk('✕', 'Remove', false, () => {
        mergeQueue.splice(i, 1);
        renderMergeList();
      }));

      list.appendChild(row);
    });
  }

  // State what the merge will cost up front, rather than losing it silently.
  const warn = $('merge-warn');
  const withFields = mergeQueue.filter(i => i.fields > 0);
  const encrypted = mergeQueue.filter(i => i.encrypted);
  const notes = [];
  if (withFields.length) {
    notes.push('⚠️ ' + withFields.map(i => i.name).join(', ') +
      ` contain${withFields.length === 1 ? 's' : ''} fillable form fields. Merging flattens them — ` +
      'the values are kept, but the fields stop being editable.');
  }
  if (encrypted.length) {
    notes.push('⚠️ ' + encrypted.map(i => i.name).join(', ') +
      ' is encrypted and cannot be merged.');
  }
  warn.innerHTML = notes.join('<br>');
  warn.classList.toggle('hidden', notes.length === 0);

  const usable = mergeQueue.filter(i => !i.encrypted);
  $('merge-go').disabled = usable.length < 2;
  const total = usable.reduce((n, i) => n + i.pages, 0);
  $('merge-go').textContent = usable.length >= 2 ? `Merge ${total} pages` : 'Merge';
}

function closeMergeDialog() {
  $('merge-modal').classList.add('hidden');
  mergeQueue = [];
}

async function runMerge() {
  const sources = mergeQueue.filter(i => !i.encrypted);
  if (sources.length < 2) return;
  $('merge-modal').classList.add('hidden');
  setStatus(`Merging ${sources.length} documents…`);

  try {
    const outDoc = await PDFDocument.create();
    for (const src of sources) {
      const doc = await PDFDocument.load(src.data, { ignoreEncryption: true });
      // copyPages cannot carry an AcroForm, so bake filled values into the page
      // content first rather than dropping them on the floor.
      if (src.fields) {
        try {
          const form = doc.getForm();
          form.updateFieldAppearances();
          form.flatten();
        } catch (e) { console.warn(`Flatten failed for ${src.name}:`, e.message); }
      }
      const pages = await outDoc.copyPages(doc, doc.getPageIndices());
      pages.forEach(pg => outDoc.addPage(pg));
    }
    stampMetadata(outDoc);
    const bytes = await outDoc.save();

    // Load the result for review; the user saves when they are happy with it.
    mergeQueue = [];
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await loadPdf(null, buf);
    state.filePath = null;
    document.title = 'QuickPDF Editor — merged (unsaved)';
    markDirty();
    updateQuickView();
    setStatus(`Merged ${sources.length} documents into ${state.pages.length} pages — review, then Export to save`);
  } catch (err) {
    console.error(err);
    setStatus(`Merge failed: ${err.message}`);
  }
}

// ---------------- Print ----------------

async function printDocument() {
  if (!state.pages.length) return;
  setStatus('Preparing to print\u2026');
  try {
    const { bytes } = await buildPdfBytes();
    const r = await window.api.printPdf(bytes);
    setStatus(r && r.ok ? 'Sent to printer'
      : `Printing cancelled${r && r.reason && r.reason !== 'cancelled' ? ` (${r.reason})` : ''}`);
  } catch (err) {
    console.error(err);
    setStatus(`Print failed: ${err.message}`);
  }
}

// ---------------- Creating documents ----------------

async function loadGeneratedPdf(bytes, title, status) {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  await loadPdf(null, buf);
  state.filePath = null;
  document.title = `QuickPDF Editor \u2014 ${title}`;
  markDirty();
  updateQuickView();
  setStatus(status);
}

async function newFromImages() {
  const images = await window.api.openImages();
  if (!images || !images.length) return;
  setStatus(`Building a PDF from ${images.length} image${images.length === 1 ? '' : 's'}\u2026`);
  try {
    const doc = await PDFDocument.create();
    for (const img of images) {
      const embedded = img.fmt === 'png'
        ? await doc.embedPng(img.bytes)
        : await doc.embedJpg(img.bytes);
      // One page per image, sized to the image so nothing is cropped or letterboxed.
      const page = doc.addPage([embedded.width, embedded.height]);
      page.drawImage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
    }
    stampMetadata(doc);
    await loadGeneratedPdf(await doc.save(), 'from images (unsaved)',
      `Created a ${images.length}-page PDF \u2014 review, then Export to save`);
  } catch (err) {
    console.error(err);
    setStatus(`Could not build the PDF: ${err.message}`);
  }
}

async function newBlankDocument() {
  const answer = await askRange({
    title: 'New blank document',
    note: 'How many pages, and what size? Letter or A4.',
    value: '1, Letter',
    placeholder: '1, Letter',
    okLabel: 'Create'
  });
  if (answer === null) return;
  const [countRaw = '1', sizeRaw = 'Letter'] = answer.split(',').map(s => s.trim());
  const count = Math.max(1, Math.min(200, parseInt(countRaw, 10) || 1));
  const size = /a4/i.test(sizeRaw) ? [595.28, 841.89] : [612, 792];
  try {
    const doc = await PDFDocument.create();
    for (let i = 0; i < count; i++) doc.addPage(size);
    stampMetadata(doc);
    await loadGeneratedPdf(await doc.save(), 'blank (unsaved)',
      `Created ${count} blank page${count === 1 ? '' : 's'} \u2014 review, then Export to save`);
  } catch (err) {
    setStatus(`Could not create the document: ${err.message}`);
  }
}

// ---------------- Crop ----------------

// Crop is a box on the page, not a destructive trim: PDF viewers show the
// CropBox, and the content outside it stays in the file.
async function cropPages() {
  if (!state.pages.length) return;
  const view = pageViews[state.currentPage];
  if (!view) return;
  const { width: pw, height: ph } = { width: view.viewport.width / state.zoom, height: view.viewport.height / state.zoom };

  const answer = await askRange({
    title: 'Crop pages',
    note: `Margins to remove in points, as left, bottom, right, top. The page is ${Math.round(pw)} \u00D7 ${Math.round(ph)} pt. Add a page range after a semicolon, e.g. "36,36,36,36; 1-3".`,
    value: '36, 36, 36, 36',
    placeholder: '36, 36, 36, 36; 1-',
    okLabel: 'Crop'
  });
  if (answer === null) return;

  try {
    const [marginPart, rangePart] = answer.split(';');
    const m = marginPart.split(',').map(s => parseFloat(s.trim()));
    if (m.length !== 4 || m.some(v => isNaN(v) || v < 0)) {
      setStatus('Crop: give four margins in points, e.g. 36, 36, 36, 36');
      return;
    }
    const indices = rangePart && rangePart.trim()
      ? parsePageRange(rangePart, state.pages.length)
      : state.pages.map((_, i) => i);

    for (const i of indices) state.pages[i].crop = { l: m[0], b: m[1], r: m[2], t: m[3] };
    markDirty();
    await renderAll();
    setStatus(`Cropped ${indices.length} page${indices.length === 1 ? '' : 's'} \u2014 content outside the box is hidden, not deleted`);
  } catch (err) {
    setStatus(`Crop failed: ${err.message}`);
  }
}

function clearCrop() {
  if (!state.pages.some(p => p.crop)) { setStatus('No pages are cropped'); return; }
  state.pages.forEach(p => { delete p.crop; });
  markDirty();
  renderAll();
  setStatus('Crop removed from all pages');
}

// Applies the stored crop boxes to a document being written out.
function applyCropToPage(page, entry) {
  if (!entry.crop) return;
  const { l, b, r, t } = entry.crop;
  const box = page.getMediaBox();
  const x = box.x + l;
  const y = box.y + b;
  const width = box.width - l - r;
  const height = box.height - b - t;
  if (width > 1 && height > 1) page.setCropBox(x, y, width, height);
}

// ---------------- Compress ----------------

// Two levers are available without a full PDF optimiser: object streams, which
// pack the document's structure, and re-encoding pages as JPEG, which is where
// the real savings are for scans and image-heavy files.
async function compressDocument() {
  if (!state.pages.length) return;
  const answer = await askRange({
    title: 'Compress',
    note: 'Choose a level: "light" repacks the file structure and keeps text selectable. ' +
          '"strong" re-renders pages as JPEG images, which is much smaller but loses selectable text.',
    value: 'light',
    placeholder: 'light',
    okLabel: 'Compress'
  });
  if (answer === null) return;
  const strong = /strong|hard|max/i.test(answer);

  setStatus('Compressing\u2026');
  try {
    const before = state.originalBytes.byteLength;
    let bytes;

    if (!strong) {
      const doc = await PDFDocument.load(state.originalBytes, {
        ignoreEncryption: true,
        ...(state.password ? { password: state.password } : {})
      });
      stampMetadata(doc);
      bytes = await doc.save({ useObjectStreams: true });
    } else {
      const out = await PDFDocument.create();
      const task = pdfjsLib.getDocument({
        data: state.originalBytes.slice(0),
        ...(state.password ? { password: state.password } : {})
      });
      const jsDoc = await task.promise;
      try {
        for (let i = 0; i < state.pages.length; i++) {
          const entry = state.pages[i];
          const page = await jsDoc.getPage(entry.srcIndex + 1);
          const rotation = (page.rotate + entry.extraRotation) % 360;
          const natural = page.getViewport({ scale: 1, rotation });
          // Never enlarge. A page sized to its own image gains nothing from a
          // higher scale, and re-encoding it bigger makes the file grow.
          let scale = Math.min(110 / 72, 1600 / natural.width);
          if (natural.width > 1000) scale = Math.min(scale, 1);
          const viewport = page.getViewport({ scale, rotation });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.62));
          const img = await out.embedJpg(await blob.arrayBuffer());
          const p = out.addPage([natural.width, natural.height]);
          p.drawImage(img, { x: 0, y: 0, width: natural.width, height: natural.height });
        }
      } finally {
        await jsDoc.destroy();
      }
      stampMetadata(out);
      bytes = await out.save({ useObjectStreams: true });
    }

    const after = bytes.byteLength;
    const pct = Math.round((1 - after / before) * 100);
    const kb = (n) => `${Math.round(n / 1024)} KB`;

    // Writing a file the same size as the original just wastes the user's time.
    if (after >= before * 0.99) {
      setStatus(`No worthwhile saving — ${kb(before)} in, ${kb(after)} out, so nothing was written.` +
        (strong ? '' : ' Most of this file is image data; try "strong".'));
      return;
    }
    const base = (basename(state.filePath) || 'document.pdf').replace(/\.pdf$/i, '');
    const saved = await window.api.savePdfAs(`${base}-compressed.pdf`, bytes);
    setStatus(saved
      ? `Compressed ${kb(before)} to ${kb(after)} (${pct}% smaller)${strong ? ' — pages are now images' : ''}`
      : '');
  } catch (err) {
    console.error(err);
    setStatus(`Compression failed: ${err.message}`);
  }
}

// ---------------- Find and replace ----------------

// Replacement reuses the text editor: each hit becomes a replaced run, which is
// the only dependable way to put new characters on a page whose fonts are subset.
async function findAndReplace() {
  if (!state.pages.length) return;
  const answer = await askRange({
    title: 'Find and replace',
    note: 'Enter the text to find and its replacement, separated by "=>". Matching is case-sensitive.',
    value: '',
    placeholder: 'old text => new text',
    okLabel: 'Replace all'
  });
  if (answer === null) return;

  const [findRaw, replaceRaw] = answer.split('=>');
  const find = (findRaw || '').trim();
  const replacement = (replaceRaw === undefined ? '' : replaceRaw).trim();
  if (!find) { setStatus('Find and replace: give the text to find'); return; }

  let hits = 0;
  for (let i = 0; i < state.pages.length; i++) {
    const view = pageViews[i];
    if (!view || !view.textLines) continue;
    for (const line of view.textLines) {
      if (!line.text.includes(find)) continue;
      const colours = sampleLineColours(i, line);
      state.pages[i].annotations.push({
        type: 'textedit',
        x: line.x, y: line.y, w: line.w, h: line.h,
        size: line.size,
        text: line.text.split(find).join(replacement),
        original: line.text,
        color: colours.fg,
        bg: colours.bg,
        family: line.family,
        bold: line.bold
      });
      state.undoStack.push({
        action: 'add', pageIdx: i, annoIdx: state.pages[i].annotations.length - 1
      });
      hits++;
    }
  }

  if (!hits) { setStatus(`“${find}” not found`); return; }
  markDirty();
  updateToolbar();
  redrawAllAnnotations();
  setStatus(`Replaced ${hits} line${hits === 1 ? '' : 's'} — originals stay in the file until applied permanently`);
}

// ---------------- Attachments ----------------

async function attachFiles() {
  if (!state.pages.length) return;
  const files = await window.api.openAnyFiles();
  if (!files || !files.length) return;

  setStatus(`Attaching ${files.length} file${files.length === 1 ? '' : 's'}\u2026`);
  try {
    const doc = await PDFDocument.load(state.originalBytes, {
      ignoreEncryption: true,
      ...(state.password ? { password: state.password } : {})
    });
    for (const f of files) {
      await doc.attach(f.bytes, f.name, {
        mimeType: f.mime || 'application/octet-stream',
        description: `Attached with QuickPDF Editor`,
        creationDate: new Date(),
        modificationDate: new Date()
      });
    }
    const bytes = await doc.save();
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await loadPdf(state.filePath, buf);
    markDirty();
    setStatus(`Attached ${files.length} file${files.length === 1 ? '' : 's'} \u2014 unsaved`);
  } catch (err) {
    console.error(err);
    setStatus(`Could not attach: ${err.message}`);
  }
}

async function listAttachments() {
  if (!state.pages.length) return;
  try {
    const { PDFName, PDFDict } = window.PDFLib;
    const doc = await PDFDocument.load(state.originalBytes, {
      ignoreEncryption: true,
      ...(state.password ? { password: state.password } : {})
    });
    const names = doc.catalog.lookup(PDFName.of('Names'));
    const embedded = names instanceof PDFDict ? names.lookup(PDFName.of('EmbeddedFiles')) : null;
    const arr = embedded instanceof PDFDict ? embedded.lookup(PDFName.of('Names')) : null;
    const found = [];
    if (arr && typeof arr.size === 'function') {
      for (let i = 0; i < arr.size(); i += 2) {
        const n = arr.lookup(i);
        if (n && typeof n.decodeText === 'function') found.push(n.decodeText());
        else if (n && typeof n.asString === 'function') found.push(n.asString());
      }
    }
    setStatus(found.length
      ? `${found.length} attachment${found.length === 1 ? '' : 's'}: ${found.join(', ')}`
      : 'This document has no attachments');
  } catch (err) {
    setStatus(`Could not read attachments: ${err.message}`);
  }
}

// ---------------- OCR ----------------
//
// Scanned PDFs are pages of pixels: no text to select, search or export. OCR
// recognises the words and writes them back as an invisible text layer sitting
// exactly over the picture, which is how searchable scans are normally made —
// the page still looks identical, but the words are now real text.
//
// Tesseract and the English training data are bundled, so this runs with the
// network off like everything else in the app.

let ocrWorker = null;

// Recognised words are nested blocks > paragraphs > lines > words.
function collectOcrWords(data) {
  const words = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.words)) words.push(...node.words);
    for (const key of ['blocks', 'paragraphs', 'lines']) {
      if (Array.isArray(node[key])) node[key].forEach(walk);
    }
  };
  walk(data);
  // Older shapes exposed a flat list; keep working with either.
  if (!words.length && Array.isArray(data.words)) words.push(...data.words);
  return words;
}

async function getOcrWorker() {
  if (ocrWorker) return ocrWorker;
  const { createWorker } = window.Tesseract;
  setStatus('Starting the text recogniser\u2026');
  ocrWorker = await createWorker('eng', 1, {
    workerPath: '../../node_modules/tesseract.js/dist/worker.min.js',
    corePath: '../../node_modules/tesseract.js-core',
    langPath: '../../node_modules/@tesseract.js-data/eng/4.0.0',
    gzip: true,
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        setStatus(`Recognising text\u2026 ${Math.round(m.progress * 100)}%`);
      }
    }
  });
  return ocrWorker;
}

// A page with almost no extractable text is one worth running OCR over.
async function pagesNeedingOcr() {
  const need = [];
  const task = pdfjsLib.getDocument({
    data: state.originalBytes.slice(0),
    ...(state.password ? { password: state.password } : {})
  });
  const doc = await task.promise;
  try {
    for (let i = 0; i < state.pages.length; i++) {
      const page = await doc.getPage(state.pages[i].srcIndex + 1);
      const content = await page.getTextContent();
      const chars = content.items.reduce((n, it) => n + (it.str || '').trim().length, 0);
      if (chars < 20) need.push(i);
    }
  } finally {
    await doc.destroy();
  }
  return need;
}

async function runOcr() {
  if (!state.pages.length) return;
  if (!window.Tesseract) {
    setStatus('The text recogniser is not available in this build');
    return;
  }

  setStatus('Checking which pages need recognising\u2026');
  let targets;
  try {
    targets = await pagesNeedingOcr();
  } catch (err) {
    setStatus(`Could not inspect the document: ${err.message}`);
    return;
  }

  if (!targets.length) {
    setStatus('Every page already has selectable text — nothing to recognise');
    return;
  }

  const ok = await confirmModal({
    title: 'Recognise text',
    body: `${targets.length} of ${state.pages.length} page${state.pages.length === 1 ? '' : 's'} have no selectable text. ` +
          'They will be read and an invisible text layer added, so the pages look the same but become searchable and copyable. ' +
          'Recognition takes a few seconds per page and runs entirely on this machine.',
    okLabel: 'Recognise and save a copy'
  });
  if (!ok) return;

  try {
    const worker = await getOcrWorker();
    const out = await PDFDocument.load(state.originalBytes, {
      ignoreEncryption: true,
      ...(state.password ? { password: state.password } : {})
    });
    const font = await out.embedFont(StandardFonts.Helvetica);

    const task = pdfjsLib.getDocument({
      data: state.originalBytes.slice(0),
      ...(state.password ? { password: state.password } : {})
    });
    const jsDoc = await task.promise;

    let totalWords = 0;
    try {
      for (let n = 0; n < targets.length; n++) {
        const i = targets[n];
        const entry = state.pages[i];
        setStatus(`Recognising page ${i + 1} (${n + 1} of ${targets.length})\u2026`);

        const page = await jsDoc.getPage(entry.srcIndex + 1);
        const rotation = (page.rotate + entry.extraRotation) % 360;
        // 300 dpi is the usual floor for reliable recognition.
        const viewport = page.getViewport({ scale: 300 / 72, rotation });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

        const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        // Word boxes have to be asked for; the default result carries plain text
        // only, and they arrive nested inside blocks rather than as a flat list.
        const { data } = await worker.recognize(blob, {}, { blocks: true });
        const words = collectOcrWords(data)
          .filter(w => w.text && w.text.trim() && w.confidence > 45 && /[A-Za-z0-9]/.test(w.text));
        totalWords += words.length;

        // Map recogniser pixels back to PDF points and draw the words invisibly.
        const target = out.getPage(entry.srcIndex);
        const { width: pw, height: ph } = target.getSize();
        const sx = pw / canvas.width;
        const sy = ph / canvas.height;

        for (const w of words) {
          const b = w.bbox;
          const h = Math.max(1, (b.y1 - b.y0) * sy);
          const text = sanitize(w.text);
          if (!text.trim()) continue;
          let size = h * 0.82;
          // Squeeze the glyph size so the invisible word covers its own box,
          // which keeps selection highlights aligned with the picture.
          const want = (b.x1 - b.x0) * sx;
          const natural = font.widthOfTextAtSize(text, size);
          if (natural > 0 && want > 0) size = Math.max(2, Math.min(size, size * (want / natural)));
          target.drawText(text, {
            x: b.x0 * sx,
            y: ph - (b.y1 * sy),
            size,
            font,
            opacity: 0,                    // present to search and copy, invisible on screen
            color: rgb(0, 0, 0)
          });
        }
      }
    } finally {
      await jsDoc.destroy();
    }

    stampMetadata(out);
    const bytes = await out.save();
    const base = (basename(state.filePath) || 'document.pdf').replace(/\.pdf$/i, '');
    const saved = await window.api.savePdfAs(`${base}-searchable.pdf`, bytes);

    if (saved) {
      const data = await window.api.readFile(saved);
      await loadPdf(saved, data);
      setStatus(`Recognised ${totalWords} words across ${targets.length} page${targets.length === 1 ? '' : 's'} — saved as ${basename(saved)}`);
    } else {
      setStatus('');
    }
  } catch (err) {
    console.error(err);
    setStatus(`Text recognition failed: ${err.message}`);
  }
}

// ---------------- Sticky notes ----------------
//
// Written as real PDF Text annotations rather than drawn marks, so other
// readers show them as notes you can open, not as a picture of a note.

function addStickyNote(pageIdx, pdfPt) {
  const text = prompt('Note:', '');
  if (text === null || !text.trim()) return;
  state.pages[pageIdx].annotations.push({
    type: 'note',
    x: pdfPt.x, y: pdfPt.y,
    w: 20, h: 20,
    text: text.trim(),
    color: state.color,
    author: 'QuickPDF'
  });
  state.undoStack.push({
    action: 'add', pageIdx, annoIdx: state.pages[pageIdx].annotations.length - 1
  });
  markDirty();
  updateToolbar();
  drawAnnotations(pageIdx);
  setStatus('Note added — hover it to read, drag to move');
}

// Builds the annotation dictionary pdf-lib does not wrap for us.
function attachNoteAnnotations(doc, page, entry) {
  const notes = entry.annotations.filter(a => a.type === 'note');
  if (!notes.length) return;
  const { PDFName, PDFString, PDFArray, PDFNumber } = window.PDFLib;

  const existing = page.node.Annots();
  const annots = existing || PDFArray.withContext(doc.context);

  for (const n of notes) {
    const c = hexToRgb(n.color || '#ffd43b');
    const colour = PDFArray.withContext(doc.context);
    [c.r / 255, c.g / 255, c.b / 255].forEach(v => colour.push(PDFNumber.of(v)));

    const rect = PDFArray.withContext(doc.context);
    [n.x, n.y, n.x + n.w, n.y + n.h].forEach(v => rect.push(PDFNumber.of(v)));

    const dict = doc.context.obj({
      Type: PDFName.of('Annot'),
      Subtype: PDFName.of('Text'),
      Name: PDFName.of('Comment'),
      Rect: rect,
      Contents: PDFString.of(sanitize(n.text)),
      T: PDFString.of(n.author || 'QuickPDF'),
      C: colour,
      F: PDFNumber.of(4)          // print the note marker
    });
    annots.push(doc.context.register(dict));
  }

  if (!existing) page.node.set(PDFName.of('Annots'), annots);
}

// ---------------- Compare two documents ----------------

// A word-level comparison of the extracted text. It answers "what changed in the
// wording", not "what moved on the page" — layout differences are not reported.
function diffWords(a, b) {
  const A = a.split(/\s+/).filter(Boolean);
  const B = b.split(/\s+/).filter(Boolean);
  // Longest common subsequence over words, which keeps the report readable.
  const n = A.length, m = B.length;
  const max = 4000;
  if (n > max || m > max) {
    return { truncated: true, added: Math.abs(m - n), removed: 0, samples: [] };
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const added = [], removed = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) removed.push(A[i++]);
    else added.push(B[j++]);
  }
  while (i < n) removed.push(A[i++]);
  while (j < m) added.push(B[j++]);
  return { truncated: false, added, removed };
}

async function compareWithFile() {
  if (!state.pages.length) return;
  const picked = await window.api.openMultiplePdfs();
  if (!picked || !picked.length) return;
  const other = picked[0];

  setStatus(`Comparing with ${basename(other.filePath)}\u2026`);
  try {
    const readAll = async (data, password) => {
      const task = pdfjsLib.getDocument({ data: data.slice(0), ...(password ? { password } : {}) });
      const doc = await task.promise;
      const pages = [];
      try {
        for (let i = 1; i <= doc.numPages; i++) {
          const c = await (await doc.getPage(i)).getTextContent();
          pages.push(c.items.map(x => x.str).join(' ').replace(/\s+/g, ' ').trim());
        }
      } finally { await doc.destroy(); }
      return pages;
    };

    const mine = await readAll(state.originalBytes, state.password);
    const theirs = await readAll(other.data);

    const lines = [];
    lines.push(`Comparing ${basename(state.filePath) || 'current document'} with ${basename(other.filePath)}`);
    lines.push(`${mine.length} pages vs ${theirs.length} pages`);
    lines.push('');

    const count = Math.max(mine.length, theirs.length);
    let changed = 0;
    for (let i = 0; i < count; i++) {
      const a = mine[i] ?? '';
      const b = theirs[i] ?? '';
      if (a === b) continue;
      changed++;
      if (!a) { lines.push(`Page ${i + 1}: only in the other document`); continue; }
      if (!b) { lines.push(`Page ${i + 1}: only in this document`); continue; }
      const d = diffWords(a, b);
      if (d.truncated) { lines.push(`Page ${i + 1}: differs (too long to diff word by word)`); continue; }
      lines.push(`Page ${i + 1}: ${d.removed.length} removed, ${d.added.length} added`);
      if (d.removed.length) lines.push(`    removed: ${d.removed.slice(0, 18).join(' ')}${d.removed.length > 18 ? ' …' : ''}`);
      if (d.added.length) lines.push(`    added:   ${d.added.slice(0, 18).join(' ')}${d.added.length > 18 ? ' …' : ''}`);
    }

    if (!changed) lines.push('The extracted text is identical on every page.');
    lines.push('');
    lines.push('Text only — layout, images and formatting are not compared.');

    state.compareReport = lines.join('\n');
    switchPanel('compare');
    setStatus(changed
      ? `${changed} page${changed === 1 ? ' differs' : 's differ'} — see the Compare panel`
      : 'No text differences found');
  } catch (err) {
    console.error(err);
    setStatus(`Compare failed: ${err.message}`);
  }
}

// ---------------- Certificate-based digital signature ----------------
//
// Different in kind from the Sign tool. That places a drawn image, which proves
// nothing. This writes a PKCS#7 detached signature over the whole file, so a
// reader can show who signed it and whether a single byte has changed since.
// It needs a PKCS#12 certificate (.p12 or .pfx) and its passphrase.

async function signWithCertificate() {
  if (!state.pages.length) return;

  if (hasRedactions() || hasTextEdits()) {
    const go = await confirmModal({
      title: 'Unapplied marks will be signed as they are',
      body: 'This document has redaction marks or text replacements that have not been applied. ' +
            'Signing seals the file as it is now, with the original text still underneath. ' +
            'Apply them first if the signature is meant to cover the final wording.',
      okLabel: 'Sign anyway'
    });
    if (!go) return;
  }

  const passphrase = await promptPassword({
    title: 'Certificate passphrase',
    note: 'Enter the passphrase for your .p12 or .pfx certificate. You will choose the certificate file next.'
  });
  if (passphrase === null) return;

  setStatus('Signing\u2026');
  try {
    const { bytes } = await buildPdfBytes();
    const result = await window.api.signWithCertificate({
      bytes,
      passphrase,
      reason: 'Approved',
      name: 'QuickPDF Editor',
      location: ''
    });
    if (!result || result.cancelled) { setStatus(''); return; }
    setStatus(`Signed with ${result.certPath} \u2014 saved as ${basename(result.filePath)}. ` +
      'Any later edit will invalidate the signature.');
  } catch (err) {
    console.error(err);
    const msg = /PKCS#?12|mac|password|invalid/i.test(err.message)
      ? 'The passphrase did not match the certificate.'
      : err.message;
    setStatus(`Signing failed: ${msg}`);
  }
}

// Reports what signatures a document already carries.
async function checkSignatures() {
  if (!state.pages.length) return;
  try {
    const raw = new Uint8Array(state.originalBytes);
    let text = '';
    for (let i = 0; i < raw.length; i += 0x8000) {
      text += String.fromCharCode.apply(null, raw.subarray(i, i + 0x8000));
    }
    const sigs = (text.match(/\/ByteRange\s*\[/g) || []).length;
    if (!sigs) { setStatus('This document is not digitally signed'); return; }

    // A signature covering fewer bytes than the file means something was
    // appended after signing, which readers report as "altered".
    const m = text.match(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
    const covers = m ? (Number(m[3]) + Number(m[4])) === raw.length : false;
    setStatus(`${sigs} digital signature${sigs === 1 ? '' : 's'} present \u2014 ` +
      (covers
        ? 'the last one covers the whole file. Verify it in a reader that checks certificates.'
        : 'the file has been changed since it was signed, so the signature no longer matches.'));
  } catch (err) {
    setStatus(`Could not read signatures: ${err.message}`);
  }
}

// ---------------- Document operations ----------------

// "1-3, 5, 8-" -> zero-based page indices, clamped to the document.
function parsePageRange(input, total) {
  const out = [];
  const seen = new Set();
  for (const chunk of String(input).split(',')) {
    const part = chunk.trim();
    if (!part) continue;
    const m = part.match(/^(\d+)?\s*(-)?\s*(\d+)?$/);
    if (!m) throw new Error(`Cannot read "${part}"`);
    const [, a, dash, b] = m;
    let from, to;
    if (dash) {
      from = a ? parseInt(a, 10) : 1;
      to = b ? parseInt(b, 10) : total;
    } else {
      if (!a) throw new Error(`Cannot read "${part}"`);
      from = to = parseInt(a, 10);
    }
    if (from > to) [from, to] = [to, from];
    for (let n = from; n <= to; n++) {
      if (n >= 1 && n <= total && !seen.has(n)) { seen.add(n); out.push(n - 1); }
    }
  }
  if (!out.length) throw new Error('That range selects no pages');
  return out;
}

// Small reusable prompt for page ranges and similar one-field asks.
function askRange({ title, note, value = '', placeholder = 'e.g. 1-3, 5, 8-', okLabel = 'OK' }) {
  return new Promise((resolve) => {
    const modal = $('range-modal');
    $('range-title').textContent = title;
    $('range-note').textContent = note;
    $('range-ok').textContent = okLabel;
    const input = $('range-input');
    input.value = value;
    input.placeholder = placeholder;
    $('range-error').classList.add('hidden');
    modal.classList.remove('hidden');
    setTimeout(() => { input.focus(); input.select(); }, 0);

    const done = (v) => {
      modal.classList.add('hidden');
      $('range-ok').removeEventListener('click', ok);
      $('range-cancel').removeEventListener('click', cancel);
      input.removeEventListener('keydown', key);
      resolve(v);
    };
    const ok = () => done(input.value.trim());
    const cancel = () => done(null);
    const key = (e) => {
      if (e.key === 'Enter') ok();
      if (e.key === 'Escape') cancel();
      e.stopPropagation();
    };
    $('range-ok').addEventListener('click', ok);
    $('range-cancel').addEventListener('click', cancel);
    input.addEventListener('keydown', key);
  });
}

// Builds a document from the current page order, optionally a subset.
async function buildSubsetPdf(indices) {
  const src = await PDFDocument.load(state.originalBytes, {
    ignoreEncryption: true,
    ...(state.password ? { password: state.password } : {})
  });
  if (state.formFields.length) {
    try { const f = src.getForm(); f.updateFieldAppearances(); f.flatten(); } catch { /* no form */ }
  }
  const out = await PDFDocument.create();
  const srcIndices = indices.map(i => state.pages[i].srcIndex);
  const copied = await out.copyPages(src, srcIndices);
  copied.forEach((pg, n) => {
    out.addPage(pg);
    const rot = state.pages[indices[n]].extraRotation;
    if (rot) pg.setRotation(degrees(((pg.getRotation().angle || 0) + rot) % 360));
  });
  stampMetadata(out);
  return out.save();
}

async function extractPages() {
  if (!state.pages.length) return;
  const answer = await askRange({
    title: 'Extract pages',
    note: `Which pages should go into the new document? 1–${state.pages.length}.`,
    value: `${state.currentPage + 1}`,
    okLabel: 'Extract'
  });
  if (answer === null) return;
  try {
    const indices = parsePageRange(answer, state.pages.length);
    setStatus(`Extracting ${indices.length} page${indices.length === 1 ? '' : 's'}…`);
    const bytes = await buildSubsetPdf(indices);
    const base = (basename(state.filePath) || 'document.pdf').replace(/\.pdf$/i, '');
    const saved = await window.api.savePdfAs(`${base}-pages.pdf`, bytes);
    setStatus(saved ? `Extracted ${indices.length} pages to ${basename(saved)}` : '');
  } catch (err) {
    setStatus(`Extract failed: ${err.message}`);
  }
}

async function splitIntoFiles() {
  if (state.pages.length < 2) { setStatus('Need at least 2 pages to split'); return; }
  const answer = await askRange({
    title: 'Split into separate files',
    note: 'Enter a page count per file (e.g. 1 for one file per page), or a split point like "after 3".',
    value: '1',
    placeholder: '1',
    okLabel: 'Split'
  });
  if (answer === null) return;

  const per = parseInt(answer, 10);
  if (isNaN(per) || per < 1) { setStatus('Enter a whole number of pages per file'); return; }

  const dir = await window.api.chooseFolder();
  if (!dir) return;

  try {
    setStatus('Splitting…');
    const base = (basename(state.filePath) || 'document.pdf').replace(/\.pdf$/i, '');
    const files = [];
    for (let start = 0; start < state.pages.length; start += per) {
      const indices = [];
      for (let i = start; i < Math.min(start + per, state.pages.length); i++) indices.push(i);
      const bytes = await buildSubsetPdf(indices);
      const label = indices.length === 1
        ? `${indices[0] + 1}`
        : `${indices[0] + 1}-${indices[indices.length - 1] + 1}`;
      files.push({ name: `${base}-p${label}.pdf`, bytes });
    }
    const written = await window.api.writeMany(dir, files);
    setStatus(`Split into ${written.length} files in ${dir}`);
  } catch (err) {
    setStatus(`Split failed: ${err.message}`);
  }
}

async function insertPagesFromFile() {
  if (!state.pages.length) return;
  const picked = await window.api.openMultiplePdfs();
  if (!picked || !picked.length) return;
  const src = picked[0];

  try {
    const info = await describePdf(src.data);
    const answer = await askRange({
      title: `Insert from ${basename(src.filePath)}`,
      note: `Which of its ${info.pages} pages? They are inserted after page ${state.currentPage + 1}.`,
      value: `1-${info.pages}`,
      okLabel: 'Insert'
    });
    if (answer === null) return;
    const wanted = parsePageRange(answer, info.pages);

    setStatus('Inserting pages…');

    // Merge the incoming pages into the working document, then reload it so
    // every downstream feature keeps treating state.originalBytes as truth.
    const current = await PDFDocument.load(state.originalBytes, {
      ignoreEncryption: true,
      ...(state.password ? { password: state.password } : {})
    });
    const incoming = await PDFDocument.load(src.data, { ignoreEncryption: true });
    if (info.fields) {
      try { const f = incoming.getForm(); f.updateFieldAppearances(); f.flatten(); } catch { /* none */ }
    }
    const copied = await current.copyPages(incoming, wanted);
    const at = state.pages[state.currentPage].srcIndex + 1;
    copied.forEach((pg, n) => current.insertPage(at + n, pg));

    const bytes = await current.save();
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const keepPath = state.filePath;
    await loadPdf(keepPath, buf);
    markDirty();
    setCurrentPage(Math.min(at, state.pages.length - 1));
    setStatus(`Inserted ${wanted.length} page${wanted.length === 1 ? '' : 's'} — unsaved`);
  } catch (err) {
    console.error(err);
    setStatus(`Insert failed: ${err.message}`);
  }
}

async function insertBlankPage() {
  if (!state.pages.length) return;
  try {
    const doc = await PDFDocument.load(state.originalBytes, {
      ignoreEncryption: true,
      ...(state.password ? { password: state.password } : {})
    });
    const at = state.pages[state.currentPage].srcIndex + 1;
    const ref = doc.getPage(state.pages[state.currentPage].srcIndex);
    const { width, height } = ref.getSize();
    doc.insertPage(at, [width, height]);
    const bytes = await doc.save();
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await loadPdf(state.filePath, buf);
    markDirty();
    setCurrentPage(Math.min(at, state.pages.length - 1));
    setStatus('Blank page inserted — unsaved');
  } catch (err) {
    setStatus(`Could not insert page: ${err.message}`);
  }
}

async function exportPagesAsImages() {
  if (!state.pages.length) return;
  const answer = await askRange({
    title: 'Export pages as images',
    note: `Which pages? 1–${state.pages.length}. Saved as PNG at roughly 150 dpi.`,
    value: `1-${state.pages.length}`,
    okLabel: 'Export'
  });
  if (answer === null) return;

  const dir = await window.api.chooseFolder();
  if (!dir) return;

  try {
    const indices = parsePageRange(answer, state.pages.length);
    setStatus(`Rendering ${indices.length} image${indices.length === 1 ? '' : 's'}…`);

    // Render from a private document instance so the on-screen pages are untouched.
    const task = pdfjsLib.getDocument({
      data: state.originalBytes.slice(0),
      ...(state.password ? { password: state.password } : {})
    });
    const doc = await task.promise;
    const base = (basename(state.filePath) || 'document.pdf').replace(/\.pdf$/i, '');
    const files = [];
    try {
      for (const i of indices) {
        const entry = state.pages[i];
        const page = await doc.getPage(entry.srcIndex + 1);
        const viewport = page.getViewport({
          scale: 150 / 72,
          rotation: (page.rotate + entry.extraRotation) % 360
        });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        // toBlob keeps this binary; base64 plus a number array would be
        // megabytes of JS values crossing the IPC bridge per page.
        const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        files.push({ name: `${base}-p${i + 1}.png`, bytes });
      }
    } finally {
      await doc.destroy();
    }
    const written = await window.api.writeMany(dir, files);
    setStatus(`Exported ${written.length} images to ${dir}`);
  } catch (err) {
    console.error(err);
    setStatus(`Image export failed: ${err.message}`);
  }
}

// ---------------- Text export (Word / RTF / plain text) ----------------

// PDFs store positioned glyph runs, not paragraphs. Reassemble lines by
// vertical position, then group lines into paragraphs by the gap between them.
// Layout beyond that — columns, tables, figures — is not recoverable this way.
async function extractTextBlocks() {
  const blocks = [];
  const task = pdfjsLib.getDocument({
    data: state.originalBytes.slice(0),
    ...(state.password ? { password: state.password } : {})
  });
  const doc = await task.promise;

  try {
    const sizes = [];

    for (let i = 0; i < state.pages.length; i++) {
      const page = await doc.getPage(state.pages[i].srcIndex + 1);
      const content = await page.getTextContent();

      // Collect positioned runs.
      const runs = content.items
        .filter(it => it.str && it.str.trim())
        .map(it => ({
          text: it.str,
          x: it.transform[4],
          y: it.transform[5],
          h: Math.abs(it.transform[3]) || it.height || 11,
          w: it.width || 0,
          bold: /bold|black|heavy|semibold/i.test(it.fontName || '')
        }));

      if (!runs.length) {
        if (i < state.pages.length - 1) blocks.push({ type: 'pagebreak' });
        continue;
      }

      // Group into lines: same baseline within half a line height.
      runs.sort((a, b) => (b.y - a.y) || (a.x - b.x));
      const lines = [];
      for (const r of runs) {
        const line = lines[lines.length - 1];
        if (line && Math.abs(line.y - r.y) <= Math.max(2, r.h * 0.5)) {
          line.runs.push(r);
          line.y = (line.y + r.y) / 2;
        } else {
          lines.push({ y: r.y, runs: [r] });
        }
      }

      const assembled = lines.map((line) => {
        line.runs.sort((a, b) => a.x - b.x);
        let text = '';
        let prev = null;
        for (const r of line.runs) {
          if (prev) {
            const gap = r.x - (prev.x + prev.w);
            // A gap wider than a space means separate words, not a kerning run.
            if (gap > Math.max(1, prev.h * 0.22) && !/\s$/.test(text) && !/^\s/.test(r.text)) {
              text += ' ';
            }
          }
          text += r.text;
          prev = r;
        }
        const h = Math.max(...line.runs.map(r => r.h));
        sizes.push(h);
        return {
          text: text.replace(/\s+/g, ' ').trim(),
          y: line.y,
          size: h,
          bold: line.runs.every(r => r.bold)
        };
      }).filter(l => l.text);

      // Merge lines into paragraphs; a large vertical gap or a size change starts a new one.
      let para = null;
      for (let n = 0; n < assembled.length; n++) {
        const line = assembled[n];
        const prev = assembled[n - 1];
        const gap = prev ? prev.y - line.y : 0;
        const newPara = !para ||
          gap > line.size * 1.8 ||
          Math.abs(line.size - para.size) > 1.5 ||
          line.bold !== para.bold ||
          /[.:;?!]$/.test(para.text) && gap > line.size * 1.25;

        if (newPara) {
          para = { text: line.text, size: line.size, bold: line.bold, page: i };
          blocks.push(para);
        } else {
          // Rejoin a word split across a line break.
          if (/[a-z]-$/.test(para.text)) para.text = para.text.slice(0, -1) + line.text;
          else para.text += ' ' + line.text;
        }
      }

      if (i < state.pages.length - 1) blocks.push({ type: 'pagebreak' });
    }

    // Anything clearly larger than the body text reads as a heading.
    const body = sizes.length
      ? sizes.slice().sort((a, b) => a - b)[Math.floor(sizes.length / 2)]
      : 11;
    for (const b of blocks) {
      if (b.type === 'pagebreak') continue;
      b.heading = b.size > body * 1.35 && b.text.length < 120;
      b.size = Math.max(8, Math.min(28, Math.round(b.size)));
    }

    return { blocks, bodySize: body };
  } finally {
    await doc.destroy();
  }
}

async function exportAsText(format) {
  if (!state.pages.length) return;
  setStatus('Extracting text…');
  try {
    const { blocks } = await extractTextBlocks();
    const words = blocks.reduce(
      (n, b) => n + (b.type === 'pagebreak' ? 0 : b.text.split(/\s+/).length), 0);

    if (!words) {
      setStatus('No extractable text — this PDF is probably scanned images (OCR is not supported)');
      return;
    }

    const base = (basename(state.filePath) || 'document.pdf').replace(/\.pdf$/i, '');
    const saved = await window.api.exportDoc(format, blocks, `${base}.${format}`, base);
    setStatus(saved
      ? `Exported ${words} words to ${basename(saved)} — text and headings only, original layout not preserved`
      : '');
  } catch (err) {
    console.error(err);
    setStatus(`Export failed: ${err.message}`);
  }
}

// ---------------- Editing existing text ----------------
//
// A PDF stores positioned glyph runs drawn with fonts that are usually embedded
// as subsets: they carry only the glyphs the document already uses. Substituting
// characters inside such a run is unreliable — the glyph you need is often simply
// absent, and Identity-H fonts store glyph ids rather than characters, so there is
// no dependable way back to text. The workable technique, and the one PDF vendors
// recommend, is to replace the whole run: cover the original and redraw it in a
// font we embed ourselves, so every character is guaranteed to be available.
//
// The consequence, surfaced in the UI rather than hidden: covering is not removal.
// The original characters stay in the file until the edit is applied as a
// redaction, which rasterises the page.

// Collect pdf.js text runs into lines with a box in PDF user space.
function groupTextLines(textContent) {
  const runs = textContent.items
    .filter(it => it.str && it.str.trim())
    .map(it => ({
      text: it.str,
      x: it.transform[4],
      y: it.transform[5],
      w: it.width || 0,
      h: Math.abs(it.transform[3]) || it.height || 11,
      family: (textContent.styles?.[it.fontName]?.fontFamily) || 'sans-serif',
      bold: /bold|black|heavy|semibold/i.test(it.fontName || '')
    }));

  runs.sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const lines = [];
  for (const r of runs) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line.y - r.y) <= Math.max(2, r.h * 0.5)) {
      line.runs.push(r);
      line.y = (line.y + r.y) / 2;
    } else {
      lines.push({ y: r.y, runs: [r] });
    }
  }

  // Runs sharing a baseline are not always one phrase: side-by-side columns do
  // too. A gap far wider than a space means separate blocks, and editing one
  // must not rewrite the other, so split there.
  const segments = [];
  for (const line of lines) {
    line.runs.sort((a, b) => a.x - b.x);
    let current = [line.runs[0]];
    for (let i = 1; i < line.runs.length; i++) {
      const prev = line.runs[i - 1];
      const r = line.runs[i];
      const gap = r.x - (prev.x + prev.w);
      if (gap > Math.max(prev.h * 2.5, 24)) {
        segments.push({ y: line.y, runs: current });
        current = [r];
      } else {
        current.push(r);
      }
    }
    segments.push({ y: line.y, runs: current });
  }

  return segments.map((seg) => {
    const first = seg.runs[0];
    const last = seg.runs[seg.runs.length - 1];
    let text = '';
    let prev = null;
    for (const r of seg.runs) {
      if (prev) {
        const gap = r.x - (prev.x + prev.w);
        if (gap > Math.max(1, prev.h * 0.22) && !/\s$/.test(text) && !/^\s/.test(r.text)) text += ' ';
      }
      text += r.text;
      prev = r;
    }
    const h = Math.max(...seg.runs.map(r => r.h));
    return {
      text,
      x: first.x,
      y: seg.y,
      w: (last.x + last.w) - first.x,
      h,
      size: h,
      family: first.family,
      bold: seg.runs.every(r => r.bold)
    };
  }).filter(l => l.text);
}

// Which line sits under this point, in PDF user space.
function textLineAt(pageIdx, pt) {
  const view = pageViews[pageIdx];
  if (!view || !view.textLines) return null;
  for (const line of view.textLines) {
    const pad = line.h * 0.3;
    if (pt.x >= line.x - pad && pt.x <= line.x + line.w + pad &&
        pt.y >= line.y - pad && pt.y <= line.y + line.h + pad) {
      return line;
    }
  }
  return null;
}

// Read the page colours around a line so the cover blends in and the replacement
// keeps the original ink colour, instead of assuming black on white.
function sampleLineColours(pageIdx, line) {
  const view = pageViews[pageIdx];
  const fallback = { bg: '#ffffff', fg: '#000000' };
  if (!view) return fallback;
  try {
    const dpr = window.devicePixelRatio || 1;
    const ctx = view.pdfCanvas.getContext('2d', { willReadFrequently: true });
    const [vx1, vy1] = view.viewport.convertToViewportPoint(line.x, line.y + line.h);
    const [vx2, vy2] = view.viewport.convertToViewportPoint(line.x + line.w, line.y);
    const x = Math.min(vx1, vx2) * dpr;
    const y = Math.min(vy1, vy2) * dpr;
    const w = Math.max(4, Math.abs(vx2 - vx1) * dpr);
    const h = Math.max(4, Math.abs(vy2 - vy1) * dpr);

    const data = ctx.getImageData(
      Math.max(0, Math.floor(x - 2)), Math.max(0, Math.floor(y - 2)),
      Math.min(view.pdfCanvas.width - 1, Math.ceil(w + 4)),
      Math.min(view.pdfCanvas.height - 1, Math.ceil(h + 4))
    ).data;

    // Lightest pixel reads as the background, darkest as the ink.
    let light = [0, 0, 0], lightL = -1, dark = [255, 255, 255], darkL = 256;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (l > lightL) { lightL = l; light = [r, g, b]; }
      if (l < darkL) { darkL = l; dark = [r, g, b]; }
    }
    const hex = ([r, g, b]) =>
      '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
    return { bg: hex(light), fg: hex(dark) };
  } catch {
    return fallback;
  }
}

// pdf.js reports a generic family; map it onto a base-14 face we can embed.
function standardFontFor(family, bold) {
  const f = String(family || '').toLowerCase();
  if (f.includes('mono') || f.includes('courier')) {
    return bold ? StandardFonts.CourierBold : StandardFonts.Courier;
  }
  if (f.includes('serif') && !f.includes('sans')) {
    return bold ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman;
  }
  return bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
}

function cssFontFor(family, bold) {
  const f = String(family || '').toLowerCase();
  const stack = f.includes('mono') || f.includes('courier') ? 'Courier New, monospace'
    : (f.includes('serif') && !f.includes('sans')) ? 'Times New Roman, serif'
    : 'Helvetica, Arial, sans-serif';
  return { stack, weight: bold ? '700' : '400' };
}

let activeTextEdit = null;

function beginTextEdit(pageIdx, pdfPt) {
  const line = textLineAt(pageIdx, pdfPt);
  if (!line) {
    setStatus('No editable text there — click directly on a line of text');
    return;
  }
  closeTextEdit();

  const view = pageViews[pageIdx];
  const colours = sampleLineColours(pageIdx, line);
  const [vx, vy] = view.viewport.convertToViewportPoint(line.x, line.y + line.h);
  const css = cssFontFor(line.family, line.bold);

  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'text-edit-box';
  input.value = line.text;
  input.style.left = `${vx}px`;
  input.style.top = `${vy}px`;
  input.style.width = `${Math.max(60, line.w * state.zoom + 24)}px`;
  input.style.height = `${line.h * state.zoom * 1.5}px`;
  input.style.fontSize = `${line.size * state.zoom}px`;
  input.style.fontFamily = css.stack;
  input.style.fontWeight = css.weight;
  input.style.color = colours.fg;
  input.style.background = colours.bg;
  view.container.appendChild(input);
  setTimeout(() => { input.focus(); input.select(); }, 0);

  activeTextEdit = { pageIdx, line, colours, input };

  let committed = false;
  const commit = () => {
    // Enter commits and removes the box, which fires blur and would commit again.
    if (committed) return;
    committed = true;
    const next = input.value;
    const edit = activeTextEdit;
    closeTextEdit();
    if (!edit || next === edit.line.text) return;

    state.pages[edit.pageIdx].annotations.push({
      type: 'textedit',
      x: edit.line.x, y: edit.line.y, w: edit.line.w, h: edit.line.h,
      size: edit.line.size,
      text: next,
      original: edit.line.text,
      color: edit.colours.fg,
      bg: edit.colours.bg,
      family: edit.line.family,
      bold: edit.line.bold
    });
    state.undoStack.push({
      action: 'add', pageIdx: edit.pageIdx,
      annoIdx: state.pages[edit.pageIdx].annotations.length - 1
    });
    markDirty();
    updateToolbar();
    drawAnnotations(edit.pageIdx);
    setStatus('Text replaced — the original characters stay in the file until you apply it as a redaction');
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit();
    if (e.key === 'Escape') closeTextEdit();
    e.stopPropagation();
  });
  input.addEventListener('blur', commit);
}

function closeTextEdit() {
  const el = $('text-edit-box');
  if (el && el.parentNode) el.parentNode.removeChild(el);
  activeTextEdit = null;
}

function hasTextEdits() {
  return state.pages.some(p => p.annotations.some(a => a.type === 'textedit'));
}

// Turn every text replacement into a redaction too, so the original characters
// are genuinely removed rather than merely covered.
async function applyTextEditsPermanently() {
  const edits = [];
  state.pages.forEach((p, i) => {
    p.annotations.filter(a => a.type === 'textedit').forEach(a => edits.push({ i, a }));
  });
  if (!edits.length) { setStatus('No text replacements to apply'); return; }

  const ok = await confirmModal({
    title: 'Apply text replacements permanently',
    body: `${edits.length} replacement${edits.length === 1 ? '' : 's'} will be burned in and the original text removed. ` +
          'The affected pages become flattened images, so they stop being selectable text. This cannot be undone in the saved file.',
    okLabel: 'Apply and save a copy'
  });
  if (!ok) return;

  // A redaction over each replaced line makes the rasteriser remove the original;
  // the replacement text is drawn back on top afterwards.
  const added = [];
  for (const { i, a } of edits) {
    const pad = a.h * 0.25;
    const mark = {
      type: 'redact', __fromTextEdit: true,
      x1: a.x - pad, y1: a.y - pad,
      x2: a.x + a.w + pad, y2: a.y + a.h + pad,
      coverColor: a.bg
    };
    state.pages[i].annotations.push(mark);
    added.push({ i, mark });
  }

  try {
    await applyRedactionsAndSave({ skipConfirm: true });
  } finally {
    // The marks were scaffolding for the export only.
    for (const { i, mark } of added) {
      const idx = state.pages[i].annotations.indexOf(mark);
      if (idx >= 0) state.pages[i].annotations.splice(idx, 1);
    }
    drawAnnotations(state.currentPage);
  }
}

// ---------------- Headers, footers and Bates numbering ----------------

// Tokens resolved per page when the stamp is drawn.
function resolveStampText(tpl, pageIdx) {
  return String(tpl)
    .replace(/\{page\}/gi, String(pageIdx + 1))
    .replace(/\{pages\}/gi, String(state.pages.length))
    .replace(/\{date\}/gi, new Date().toLocaleDateString())
    .replace(/\{filename\}/gi, basename(state.filePath) || 'untitled.pdf');
}

function batesLabel(pageIdx) {
  const b = state.bates;
  if (!b) return '';
  const n = b.start + pageIdx;
  return `${b.prefix || ''}${String(n).padStart(b.digits || 6, '0')}${b.suffix || ''}`;
}

// Every stamp this page carries, as {text, x, y, size} in PDF user space.
function stampsForPage(pageIdx, pageWidth, pageHeight, measure) {
  const out = [];
  const margin = 36;
  const place = (text, align, y, size) => {
    if (!text) return;
    const w = measure(text, size);
    const x = align === 'left' ? margin
      : align === 'right' ? pageWidth - margin - w
      : (pageWidth - w) / 2;
    out.push({ text, x, y, size });
  };

  if (state.header) {
    const size = state.header.size || 9;
    for (const align of ['left', 'center', 'right']) {
      place(resolveStampText(state.header[align] || '', pageIdx), align,
        pageHeight - margin + size * 0.2, size);
    }
  }
  if (state.footer) {
    const size = state.footer.size || 9;
    for (const align of ['left', 'center', 'right']) {
      place(resolveStampText(state.footer[align] || '', pageIdx), align,
        margin - size * 1.2, size);
    }
  }
  if (state.bates) {
    const size = state.bates.size || 9;
    const y = state.bates.position === 'top' ? pageHeight - margin + size * 0.2 : margin - size * 1.2;
    place(batesLabel(pageIdx), state.bates.align || 'right', y, size);
  }
  return out;
}

async function configureHeaderFooter(which) {
  if (!state.pages.length) return;
  const existing = which === 'header' ? state.header : state.footer;
  const answer = await askRange({
    title: which === 'header' ? 'Header' : 'Footer',
    note: 'Enter left | centre | right, separated by "|". Tokens: {page} {pages} {date} {filename}. Leave empty to remove.',
    value: existing ? [existing.left || '', existing.center || '', existing.right || ''].join(' | ') : '',
    placeholder: '{filename} | | Page {page} of {pages}',
    okLabel: 'Apply'
  });
  if (answer === null) return;

  if (!answer.trim()) {
    if (which === 'header') state.header = null; else state.footer = null;
  } else {
    const [left = '', center = '', right = ''] = answer.split('|').map(s => s.trim());
    const cfg = { left, center, right, size: 9 };
    if (which === 'header') state.header = cfg; else state.footer = cfg;
  }
  markDirty();
  redrawAllAnnotations();
  updateToolbar();
  setStatus(`${which === 'header' ? 'Header' : 'Footer'} ${answer.trim() ? 'applied' : 'removed'}`);
}

async function configureBates() {
  if (!state.pages.length) return;
  const b = state.bates;
  const answer = await askRange({
    title: 'Bates numbering',
    note: 'Enter prefix, start number, digits (comma separated). Example: ABC-, 1, 6. Leave empty to remove.',
    value: b ? `${b.prefix || ''}, ${b.start}, ${b.digits}` : 'ABC-, 1, 6',
    placeholder: 'ABC-, 1, 6',
    okLabel: 'Apply'
  });
  if (answer === null) return;

  if (!answer.trim()) {
    state.bates = null;
  } else {
    const [prefix = '', start = '1', digits = '6'] = answer.split(',').map(s => s.trim());
    const s = parseInt(start, 10);
    const d = parseInt(digits, 10);
    if (isNaN(s) || isNaN(d) || d < 1 || d > 12) {
      setStatus('Bates: start must be a number and digits between 1 and 12');
      return;
    }
    state.bates = { prefix, start: s, digits: d, align: 'right', position: 'bottom', size: 9 };
  }
  markDirty();
  redrawAllAnnotations();
  updateToolbar();
  setStatus(state.bates
    ? `Bates numbering from ${batesLabel(0)} to ${batesLabel(state.pages.length - 1)}`
    : 'Bates numbering removed');
}

// ---------------- Redaction ----------------

function hasRedactions() {
  return state.pages.some(p => p.annotations.some(a => a.type === 'redact'));
}

function redactedPageIndices() {
  const out = [];
  state.pages.forEach((p, i) => {
    if (p.annotations.some(a => a.type === 'redact')) out.push(i);
  });
  return out;
}

// Covering text with a black box leaves the text in the file. The only way to
// be sure it is gone is to discard the page's real content: each redacted page
// is re-rendered to an image with the boxes burned in, and that image replaces
// the page. Redacted pages therefore stop being searchable text.
async function applyRedactionsAndSave({ skipConfirm = false } = {}) {
  if (!state.pages.length) return;
  const pages = redactedPageIndices();
  if (!pages.length) { setStatus('Nothing marked for redaction'); return; }

  const ok = skipConfirm || await confirmModal({
    title: 'Apply redactions',
    body: `${pages.length} page${pages.length === 1 ? '' : 's'} will be replaced by a flattened image with the marked areas blacked out. ` +
          'The text underneath is permanently removed, and those pages stop being selectable text. This cannot be undone in the saved file.',
    okLabel: 'Apply and save a copy'
  });
  if (!ok) return;

  setStatus('Applying redactions…');
  try {
    const srcDoc = await PDFDocument.load(state.originalBytes, {
      ignoreEncryption: true,
      ...(state.password ? { password: state.password } : {})
    });
    if (state.formFields.length) {
      try { const f = srcDoc.getForm(); f.updateFieldAppearances(); f.flatten(); } catch { /* none */ }
    }

    const out = await PDFDocument.create();
    const font = await out.embedFont(StandardFonts.Helvetica);

    const task = pdfjsLib.getDocument({
      data: state.originalBytes.slice(0),
      ...(state.password ? { password: state.password } : {})
    });
    const jsDoc = await task.promise;

    try {
      for (let i = 0; i < state.pages.length; i++) {
        const entry = state.pages[i];
        const redactions = entry.annotations.filter(a => a.type === 'redact');

        if (!redactions.length) {
          const [copied] = await out.copyPages(srcDoc, [entry.srcIndex]);
          out.addPage(copied);
          if (entry.extraRotation) {
            copied.setRotation(degrees(((copied.getRotation().angle || 0) + entry.extraRotation) % 360));
          }
          applyCropToPage(copied, entry);
          await drawAnnotationsOnPage(out, copied, entry, font, i);
          continue;
        }

        // Rasterise the page with the redaction boxes painted in.
        const page = await jsDoc.getPage(entry.srcIndex + 1);
        const rotation = (page.rotate + entry.extraRotation) % 360;
        const scale = 200 / 72;
        const viewport = page.getViewport({ scale, rotation });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;

        for (const r of redactions) {
          // Text replacements cover with the page colour, not black.
          ctx.fillStyle = r.coverColor || '#000000';
          const [ax, ay] = viewport.convertToViewportPoint(Math.min(r.x1, r.x2), Math.max(r.y1, r.y2));
          const [bx, by] = viewport.convertToViewportPoint(Math.max(r.x1, r.x2), Math.min(r.y1, r.y2));
          ctx.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
        }

        const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        const img = await out.embedPng(await blob.arrayBuffer());
        const unscaled = page.getViewport({ scale: 1, rotation });
        const newPage = out.addPage([unscaled.width, unscaled.height]);
        newPage.drawImage(img, { x: 0, y: 0, width: unscaled.width, height: unscaled.height });

        // Non-redaction markup still belongs on the page.
        const rest = { ...entry, annotations: entry.annotations.filter(a => a.type !== 'redact'), extraRotation: 0 };
        await drawAnnotationsOnPage(out, newPage, rest, font, i);
      }
    } finally {
      await jsDoc.destroy();
    }

    stampMetadata(out);
    const bytes = await out.save();
    const base = (basename(state.filePath) || 'document.pdf').replace(/\.pdf$/i, '');
    const saved = await window.api.savePdfAs(`${base}-redacted.pdf`, bytes);
    setStatus(saved
      ? `Redacted ${pages.length} page${pages.length === 1 ? '' : 's'} — saved as ${basename(saved)}`
      : '');
  } catch (err) {
    console.error(err);
    setStatus(`Redaction failed: ${err.message}`);
  }
}

// ---------------- Password protection ----------------

async function saveProtectedCopy() {
  if (!state.pages.length) return;
  const pw = await promptPassword({
    title: 'Protect with a password',
    note: 'The saved copy will require this password to open. Store it somewhere safe — it cannot be recovered from the file.'
  });
  if (!pw) return;

  setStatus('Encrypting…');
  try {
    const { bytes } = await buildPdfBytes();
    const base = (basename(state.filePath) || 'document.pdf').replace(/\.pdf$/i, '');
    const saved = await window.api.savePdfProtected(`${base}-protected.pdf`, bytes, pw);
    setStatus(saved ? `Password-protected copy saved as ${basename(saved)}` : '');
  } catch (err) {
    console.error(err);
    setStatus(`Could not protect: ${err.message}`);
  }
}

// ---------------- Small shared dialogs ----------------

function confirmModal({ title, body, okLabel = 'OK' }) {
  return new Promise((resolve) => {
    const modal = $('confirm-modal');
    $('confirm-title').textContent = title;
    $('confirm-body').textContent = body;
    $('confirm-ok').textContent = okLabel;
    modal.classList.remove('hidden');
    const done = (v) => {
      modal.classList.add('hidden');
      $('confirm-ok').removeEventListener('click', ok);
      $('confirm-cancel').removeEventListener('click', cancel);
      resolve(v);
    };
    const ok = () => done(true);
    const cancel = () => done(false);
    $('confirm-ok').addEventListener('click', ok);
    $('confirm-cancel').addEventListener('click', cancel);
  });
}

function promptPassword({ title, note }) {
  return new Promise((resolve) => {
    const modal = $('setpw-modal');
    $('setpw-title').textContent = title;
    $('setpw-note').textContent = note;
    const a = $('setpw-input');
    const b = $('setpw-confirm');
    const err = $('setpw-error');
    a.value = ''; b.value = '';
    err.classList.add('hidden');
    modal.classList.remove('hidden');
    setTimeout(() => a.focus(), 0);

    const done = (v) => {
      modal.classList.add('hidden');
      $('setpw-ok').removeEventListener('click', ok);
      $('setpw-cancel').removeEventListener('click', cancel);
      resolve(v);
    };
    const ok = () => {
      if (!a.value) { err.textContent = 'Enter a password.'; err.classList.remove('hidden'); return; }
      if (a.value !== b.value) { err.textContent = 'The two passwords do not match.'; err.classList.remove('hidden'); return; }
      done(a.value);
    };
    const cancel = () => done(null);
    $('setpw-ok').addEventListener('click', ok);
    $('setpw-cancel').addEventListener('click', cancel);
  });
}

// ---------------- Watermark ----------------

function addWatermark() {
  if (!state.pages.length) return;
  const text = prompt('Watermark text:', state.watermark?.text || 'CONFIDENTIAL');
  if (!text) return;
  state.watermark = { text };
  markDirty();
  redrawAllAnnotations();
}

function removeWatermark() {
  if (!state.watermark) return;
  state.watermark = null;
  markDirty();
  redrawAllAnnotations();
}

// ---------------- Toolbar / tabs ----------------

function updateToolbar() {
  const has = state.pages.length > 0;
  ['btn-save', 'btn-export', 'btn-rotate-l', 'btn-rotate-r', 'btn-page-up', 'btn-page-down',
   'btn-delete-page', 'btn-watermark', 'btn-sign2', 'btn-insert-blank', 'btn-extract',
   'btn-split', 'btn-insert-pdf', 'btn-export-images',
   'btn-to-word', 'btn-to-rtf', 'btn-to-txt', 'btn-to-images',
   'tool-redact', 'btn-protect', 'btn-bates', 'btn-header', 'btn-footer', 'tool-edittext',
   'btn-print', 'btn-crop', 'btn-crop-clear', 'btn-compress', 'btn-find-replace',
   'btn-attach', 'btn-list-attachments', 'btn-ocr', 'tool-note', 'btn-compare',
   'btn-cert-sign', 'btn-check-sig']
    .forEach(id => { const el = $(id); if (el) el.disabled = !has; });
  $('btn-save').disabled = !has || !state.filePath;
  $('btn-watermark-remove').disabled = !state.watermark;
  const marked = has && hasRedactions();
  $('btn-apply-redactions').disabled = !marked;
  $('btn-apply-textedits').disabled = !(has && hasTextEdits());
  $('protect-info').textContent = marked
    ? 'Marked areas are only removed by “Apply Redactions”; a normal save just paints over them.'
    : '';
  $('btn-fill-form').disabled = !has || !state.formFields.length;
  $('form-info').textContent = has
    ? (state.formFields.length ? `${state.formFields.length} fillable field${state.formFields.length === 1 ? '' : 's'} detected` : 'No form fields in this document')
    : '';
}

function setTool(tool) {
  state.tool = tool;
  document.querySelectorAll('.tool').forEach(b => {
    b.classList.remove('active');
    b.setAttribute('aria-pressed', 'false');
  });
  const activeBtn = $(`tool-${tool === 'ink' ? 'draw' : tool}`);
  activeBtn?.classList.add('active');
  activeBtn?.setAttribute('aria-pressed', 'true');
  document.querySelectorAll('.anno-layer').forEach(c => { c.className = `anno-layer tool-${tool}`; });
  applyToolPointerEventsAll();
  if (tool !== 'select') { state.selected = null; redrawAllAnnotations(); }
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => {
    const on = t.dataset.tab === name;
    t.classList.toggle('active', on);
    t.setAttribute('role', 'tab');
    t.setAttribute('aria-selected', String(on));
  });
  ['home', 'edit', 'organize', 'convert', 'form', 'protect', 'tools'].forEach(n =>
    $(`ribbon-${n}`).classList.toggle('hidden', n !== name));
}

async function setZoom(z) {
  state.zoom = Math.min(3, Math.max(0.4, z));
  $('zoom-level').textContent = `${Math.round(state.zoom * 100)}%`;
  if (state.pages.length) await renderAll();
}

async function openViaDialog() {
  const result = await window.api.openPdf();
  if (result) await loadPdf(result.filePath, result.data);
}

// ---------------- Wiring ----------------

function wireUp() {
  // tabs
  document.querySelectorAll('.tab').forEach(t =>
    t.addEventListener('click', () => switchTab(t.dataset.tab)));

  // left nav
  document.querySelectorAll('.nav-item[data-panel]').forEach(b =>
    b.addEventListener('click', () => switchPanel(b.dataset.panel)));
  $('nav-documents').addEventListener('click', openViaDialog);
  $('panel-close').addEventListener('click', () => $('side-panel').classList.add('hidden'));

  // file ops
  $('btn-open').addEventListener('click', openViaDialog);
  $('btn-open-big')?.addEventListener('click', openViaDialog);
  $('btn-save').addEventListener('click', () => save(false));
  $('btn-export').addEventListener('click', () => save(true));
  $('btn-merge').addEventListener('click', openMergeDialog);
  $('btn-merge2').addEventListener('click', openMergeDialog);
  // find bar
  let searchTimer = null;
  $('search-input').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value;
    searchTimer = setTimeout(() => runSearch(q), 220);
  });
  $('search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); gotoMatch(searchState.current + (e.shiftKey ? -1 : 1)); }
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
    e.stopPropagation();
  });
  $('search-case').addEventListener('change', (e) => {
    searchState.caseSensitive = e.target.checked;
    runSearch($('search-input').value);
  });
  $('search-prev').addEventListener('click', () => gotoMatch(searchState.current - 1));
  $('search-next').addEventListener('click', () => gotoMatch(searchState.current + 1));
  $('search-close').addEventListener('click', closeSearch);

  $('merge-add').addEventListener('click', addFilesToMerge);
  $('merge-cancel').addEventListener('click', closeMergeDialog);
  $('merge-go').addEventListener('click', runMerge);

  // tools
  $('tool-select').addEventListener('click', () => setTool('select'));
  $('tool-text').addEventListener('click', () => setTool('text'));
  $('tool-image').addEventListener('click', addImage);
  $('tool-highlight').addEventListener('click', () => setTool('highlight'));
  $('tool-rect').addEventListener('click', () => setTool('rect'));
  $('tool-ellipse').addEventListener('click', () => setTool('ellipse'));
  $('tool-draw').addEventListener('click', () => setTool('draw'));
  $('tool-eraser').addEventListener('click', () => setTool('eraser'));
  $('btn-sign').addEventListener('click', openSignatureModal);
  $('btn-sign2').addEventListener('click', openSignatureModal);
  $('btn-fill-form').addEventListener('click', () => toggleFormMode());
  $('chk-flatten').addEventListener('change', (e) => { state.flattenForms = e.target.checked; markDirty(); });
  $('doc-banner-close').addEventListener('click', hideBanner);
  $('btn-watermark').addEventListener('click', addWatermark);
  $('btn-watermark-remove').addEventListener('click', removeWatermark);

  $('color-picker').addEventListener('input', (e) => { state.color = e.target.value; });
  $('size-picker').addEventListener('change', (e) => { state.fontSize = parseInt(e.target.value, 10); });

  // page ops
  $('btn-rotate-l').addEventListener('click', () => rotateCurrent(-90));
  $('btn-rotate-r').addEventListener('click', () => rotateCurrent(90));
  $('btn-page-up').addEventListener('click', () => moveCurrentPage(-1));
  $('btn-page-down').addEventListener('click', () => moveCurrentPage(1));
  $('btn-delete-page').addEventListener('click', deleteCurrentPage);
  $('btn-insert-blank').addEventListener('click', insertBlankPage);
  $('btn-print').addEventListener('click', printDocument);
  $('btn-new-images').addEventListener('click', newFromImages);
  $('btn-new-blank').addEventListener('click', newBlankDocument);
  $('btn-crop').addEventListener('click', cropPages);
  $('btn-crop-clear').addEventListener('click', clearCrop);
  $('btn-ocr').addEventListener('click', runOcr);
  $('btn-compress').addEventListener('click', compressDocument);
  $('btn-find-replace').addEventListener('click', findAndReplace);
  $('btn-attach').addEventListener('click', attachFiles);
  $('btn-list-attachments').addEventListener('click', listAttachments);
  $('btn-extract').addEventListener('click', extractPages);
  $('btn-split').addEventListener('click', splitIntoFiles);
  $('btn-insert-pdf').addEventListener('click', insertPagesFromFile);
  $('btn-export-images').addEventListener('click', exportPagesAsImages);
  $('btn-to-word').addEventListener('click', () => exportAsText('docx'));
  $('btn-to-rtf').addEventListener('click', () => exportAsText('rtf'));
  $('btn-to-txt').addEventListener('click', () => exportAsText('txt'));
  $('btn-to-images').addEventListener('click', exportPagesAsImages);
  $('tool-note').addEventListener('click', () => setTool('note'));
  $('btn-compare').addEventListener('click', compareWithFile);
  $('tool-redact').addEventListener('click', () => setTool('redact'));
  $('tool-edittext').addEventListener('click', () => setTool('edittext'));
  $('btn-apply-textedits').addEventListener('click', applyTextEditsPermanently);
  $('btn-apply-redactions').addEventListener('click', applyRedactionsAndSave);
  $('btn-protect').addEventListener('click', saveProtectedCopy);
  $('btn-cert-sign').addEventListener('click', signWithCertificate);
  $('btn-check-sig').addEventListener('click', checkSignatures);
  $('btn-bates').addEventListener('click', configureBates);
  $('btn-header').addEventListener('click', () => configureHeaderFooter('header'));
  $('btn-footer').addEventListener('click', () => configureHeaderFooter('footer'));

  // theme
  const applyTheme = (dark) => {
    document.body.classList.toggle('dark', dark);
    $('btn-theme').textContent = dark ? '☀️' : '🌙';
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  };
  applyTheme(localStorage.getItem('theme') === 'dark');
  $('btn-theme').addEventListener('click', () =>
    applyTheme(!document.body.classList.contains('dark')));

  // undo/redo
  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);

  // page bar
  $('pb-prev').addEventListener('click', () => goToPage(state.currentPage - 1));
  $('pb-next').addEventListener('click', () => goToPage(state.currentPage + 1));
  $('pb-page').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const n = parseInt(e.target.value, 10);
      if (!isNaN(n)) goToPage(n - 1);
    }
    e.stopPropagation();
  });
  $('btn-zoom-in').addEventListener('click', () => setZoom(state.zoom + 0.15));
  $('btn-zoom-out').addEventListener('click', () => setZoom(state.zoom - 0.15));

  // right panel shortcuts
  $('rp-text').addEventListener('click', () => { switchTab('home'); setTool('text'); });
  $('rp-highlight').addEventListener('click', () => { switchTab('home'); setTool('highlight'); });
  $('rp-watermark').addEventListener('click', addWatermark);
  $('rp-merge').addEventListener('click', openMergeDialog);

  // keyboard
  document.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); openSearch(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'p') { e.preventDefault(); printDocument(); return; }
    if (e.key === 'Escape' && !$('search-bar').classList.contains('hidden')) { closeSearch(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.shiftKey && e.key === 'Z'))) { e.preventDefault(); redo(); }
    if (e.key === 'Delete' || e.key === 'Backspace') deleteSelectedAnnotation();
    if (e.key === 'v') setTool('select');
    if (e.key === 't') setTool('text');
    if (e.key === 'd') setTool('draw');
    if (e.key === 'h') setTool('highlight');
  });

  // scroll tracking
  $('viewer-wrap').addEventListener('scroll', () => {
    const wrap = $('viewer-wrap');
    const mid = wrap.scrollTop + wrap.clientHeight / 2;
    let best = 0, bestDist = Infinity;
    pageViews.forEach((v, i) => {
      if (!v) return;
      const center = v.container.offsetTop + v.container.offsetHeight / 2;
      const d = Math.abs(center - mid);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    if (best !== state.currentPage) setCurrentPage(best);
  }, { passive: true });

  // menu / open-with
  window.api.onOpenPath(async ({ filePath, data, selftest, hooks }) => {
    if (selftest || hooks) enableTestHooks();
    await loadPdf(filePath, data);
    if (selftest) runSelfTest();
  });
  window.api.onMenu('menu:open', openViaDialog);
  window.api.onMenu('menu:save', () => save(false));
  window.api.onMenu('menu:saveas', () => save(true));
  window.api.onMenu('menu:merge', openMergeDialog);
  window.api.onMenu('menu:print', printDocument);

  wireSignatureModal();
  switchPanel('recent');
  updateToolbar();
}

wireUp();
setStatus('Ready');

// Attached only under --selftest so release builds expose no internals.
function enableTestHooks() {
  window.__quickpdf = { state, buildPdfBytes, loadPdf, structureChanged, deleteCurrentPage,
    openMergeDialog, renderMergeList, runMerge, mergeQueueRef: () => mergeQueue,
    runSearchProxy: runSearch, gotoMatch, setToolProxy: setTool,
    searchStateRef: () => searchState,
    pdfjsRef: () => pdfjsLib,
    printDocument, newFromImages, newBlankDocument, cropPages, clearCrop,
    compressDocument, findAndReplace, attachFiles, listAttachments, runOcr, pagesNeedingOcr,
    addStickyNote, compareWithFile, diffWords, signWithCertificate, checkSignatures,
    extractTextBlocks, exportAsText, configureBates, configureHeaderFooter,
    applyRedactionsAndSave, saveProtectedCopy, hasRedactions, stampsForPage, batesLabel,
    beginTextEdit, applyTextEditsPermanently, hasTextEdits, groupTextLines,
    pageViewsRef: () => pageViews, saveProxy: save,
    parsePageRange, extractPages, splitIntoFiles, insertPagesFromFile,
    insertBlankPage, exportPagesAsImages };
}

// Exercises all three save paths against the loaded document. Run with --selftest.
async function runSelfTest() {
  const line = (m) => console.log('SELFTEST ' + m);
  // updateMetadata defaults to true and would rewrite Producer before we read it
  const reload = async (d) => PDFDocument.load(d, { updateMetadata: false });
  try {
    // Path 1 — in-place: form values written, fields must stay live
    if (state.formFields.length) {
      state.formFields[0].value = 'Selftest Value';
      if (state.formFields[1]) state.formFields[1].value = true;
    }
    let t = performance.now();
    let r = await buildPdfBytes();
    let d = await reload(r.bytes);
    line(`path1 mode=${r.mode} pages=${d.getPageCount()} liveFields=${d.getForm().getFields().length} ` +
         `producer="${d.getProducer()}" ` +
         `value="${state.formFields.length ? d.getForm().getTextField(state.formFields[0].name).getText() : 'n/a'}" ` +
         `ms=${Math.round(performance.now() - t)}`);

    // Path 2 — rebuild: delete a page so structure changes
    const keep = JSON.parse(JSON.stringify(state.pages));
    state.pages.splice(1, 1);
    t = performance.now();
    r = await buildPdfBytes();
    d = await reload(r.bytes);
    line(`path2 mode=${r.mode} pages=${d.getPageCount()} liveFields=${d.getForm().getFields().length} ms=${Math.round(performance.now() - t)}`);
    state.pages = keep;

    // Path 3 — rasterize: simulate an encrypted document
    state.docFlags.pdfLibUsable = false;
    state.watermark = { text: 'COPY' };
    t = performance.now();
    r = await buildPdfBytes();
    d = await reload(r.bytes);
    const p0 = d.getPage(0);
    line(`path3 mode=${r.mode} pages=${d.getPageCount()} size=${Math.round(p0.getWidth())}x${Math.round(p0.getHeight())} ` +
         `kb=${Math.round(r.bytes.length / 1024)} ms=${Math.round(performance.now() - t)}`);
    state.docFlags.pdfLibUsable = true;
    state.watermark = null;
    line('ALL PASS');
  } catch (e) {
    line('FAIL ' + e.message);
  }
}
