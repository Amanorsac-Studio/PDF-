// Captures marketing screenshots from the real app.
//   npx electron scripts/capture-screenshots.js <pdf> <outDir>
// Runs the shipping renderer under a minimal main process, drives it through a
// few representative states, and writes one PNG per state.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const pdfPath = path.resolve(process.argv[2] || 'test.pdf');
const outDir = path.resolve(process.argv[3] || 'screenshots');
const root = path.join(__dirname, '..');

fs.mkdirSync(outDir, { recursive: true });

const toArrayBuffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

ipcMain.handle('file:stat', async (_e, p) => {
  const st = fs.statSync(p);
  return { sizeBytes: st.size, modified: st.mtimeMs, created: st.birthtimeMs };
});
ipcMain.handle('file:read', async (_e, p) => toArrayBuffer(fs.readFileSync(p)));
ipcMain.handle('file:write', async () => null);
ipcMain.handle('dialog:savePdf', async () => null);
ipcMain.handle('dialog:openPdf', async () => null);
ipcMain.handle('dialog:openMultiplePdfs', async () => null);
ipcMain.handle('dialog:openImage', async () => null);

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1500,
    height: 940,
    show: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(root, 'src', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
    const { width, height } = img.getSize();
    console.log(`CAPTURED ${name} ${width}x${height}`);
  };
  // Annotations are pushed straight into state, so nudge zoom to force a repaint
  // through the normal render path.
  const repaint = async () => {
    await js(`document.getElementById('btn-zoom-in').click(); true`);
    await wait(1200);
    await js(`document.getElementById('btn-zoom-out').click(); true`);
    await wait(1600);
  };

  await win.loadFile(path.join(root, 'src', 'renderer', 'index.html'));
  // The physical cursor can sit over a control and bake a hover state into the shot.
  const killHover = `(() => {
    const st = document.createElement('style');
    st.textContent = '.rtool:hover:not(:disabled),.nav-item:hover,.rp-btn:hover,.icon-btn:hover,.thumb:hover,.recent-item:hover{background:transparent!important;border-color:var(--border)!important}';
    document.head.appendChild(st); return 'ok';
  })()`;
  await js(`localStorage.setItem('theme','light'); localStorage.removeItem('recentFiles'); true`);
  await win.webContents.reload();
  await wait(1500);
  await js(killHover);

  win.webContents.send('file:openpath', {
    filePath: pdfPath,
    data: toArrayBuffer(fs.readFileSync(pdfPath)),
    hooks: true
  });
  await wait(4000);

  await shot('01-editor');

  // Markup tools
  await js(`(() => {
    const p = window.__quickpdf.state.pages[1];
    p.annotations.push({ type:'highlight', color:'#ffd43b', opacity:0.38, width:15,
      points:[{x:64,y:600},{x:230,y:600},{x:400,y:600},{x:520,y:600}] });
    p.annotations.push({ type:'text', x:64, y:352, size:15, color:'#e03131',
      text:'Confirm 30-day window with legal' });
    p.annotations.push({ type:'rect', x1:56, y1:330, x2:556, y2:420, color:'#6c5ce7', width:2 });
    p.annotations.push({ type:'ink', color:'#1a1a6e', opacity:1, width:2.5,
      points:[{x:70,y:300},{x:110,y:322},{x:150,y:292},{x:196,y:318},{x:240,y:296},{x:280,y:312}] });
    window.__quickpdf.state.currentPage = 1;
    document.getElementById('tool-highlight').click();
    return 'ok';
  })()`);
  await repaint();
  await js(`document.querySelectorAll('.page-container')[1]?.scrollIntoView({block:'center'}); true`);
  await wait(1200);
  await shot('02-annotations');

  // Form filling
  await js(`document.querySelector('[data-tab="form"]').click(); true`);
  await wait(500);
  await js(`(() => {
    const set = (n, v) => {
      const f = window.__quickpdf.state.formFields.find(x => x.name === n);
      if (f) f.value = v;
    };
    set('fullName', 'Jordan A. Rivera');
    set('jobTitle', 'Chief Operating Officer');
    set('country', 'United States');
    set('agreeTerms', true);
    document.getElementById('btn-fill-form').click();
    return 'ok';
  })()`);
  await wait(1000);
  await js(`document.querySelectorAll('.page-container')[3]?.scrollIntoView({block:'center'}); true`);
  await wait(1800);
  await shot('03-forms');

  // Dark mode
  await js(`document.getElementById('btn-theme').click(); true`);
  await wait(700);
  await js(`document.querySelector('[data-tab="home"]').click(); true`);
  await wait(400);
  await js(`document.querySelectorAll('.page-container')[0]?.scrollIntoView({block:'start'}); true`);
  await wait(1600);
  await shot('04-dark-mode');

  // Page organisation
  await js(`document.getElementById('btn-theme').click(); true`);
  await wait(600);
  await js(`document.querySelector('[data-tab="organize"]').click(); true`);
  await wait(1400);
  await shot('05-organize');

  // Protect tab, with an area marked for redaction
  await js(`(() => {
    const p = window.__quickpdf.state.pages[1];
    p.annotations.push({ type: 'redact', x1: 64, y1: 596, x2: 420, y2: 624 });
    document.querySelector('[data-tab="protect"]').click();
    return 'ok';
  })()`);
  await repaint();
  await js(`document.querySelectorAll('.page-container')[1]?.scrollIntoView({ block: 'center' }); true`);
  await wait(1200);
  await shot('06-protect');

  // Convert tab
  await js(`document.querySelector('[data-tab="convert"]').click(); true`);
  await wait(900);
  await js(`document.querySelectorAll('.page-container')[0]?.scrollIntoView({ block: 'start' }); true`);
  await wait(1400);
  await shot('07-convert');

  console.log('CAPTURE_DONE');
  app.quit();
});
