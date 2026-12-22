const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#1e1e24',
    title: 'QuickPDF Editor',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Page rendering is driven by requestAnimationFrame, which Chromium stops
      // servicing for occluded windows. Without this, exporting images or saving
      // an encrypted file stalls as soon as the user switches to another app.
      backgroundThrottling: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  buildMenu();

  // Support "open with" / CLI: quickpdf some.pdf
  mainWindow.webContents.once('did-finish-load', () => {
    const pdfArg = process.argv.find((a) => a.toLowerCase().endsWith('.pdf') && fs.existsSync(a));
    if (pdfArg) {
      const data = fs.readFileSync(pdfArg);
      mainWindow.webContents.send('file:openpath', {
        filePath: path.resolve(pdfArg),
        data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
        selftest: process.argv.includes('--selftest')
      });
    }
  });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Open PDF…',
          accelerator: 'CmdOrCtrl+O',
          click: () => mainWindow.webContents.send('menu:open')
        },
        {
          label: 'Save',
          accelerator: 'CmdOrCtrl+S',
          click: () => mainWindow.webContents.send('menu:save')
        },
        {
          label: 'Save As…',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => mainWindow.webContents.send('menu:saveas')
        },
        { type: 'separator' },
        {
          label: 'Print…',
          accelerator: 'CmdOrCtrl+P',
          click: () => mainWindow.webContents.send('menu:print')
        },
        { type: 'separator' },
        {
          label: 'Merge PDFs…',
          click: () => mainWindow.webContents.send('menu:merge')
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC: file dialogs & disk I/O ----

ipcMain.handle('dialog:openPdf', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Open PDF',
    filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const data = fs.readFileSync(filePath);
  return { filePath, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
});

ipcMain.handle('dialog:openMultiplePdfs', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select PDFs to merge (in order)',
    filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
    properties: ['openFile', 'multiSelections']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths.map((filePath) => {
    const data = fs.readFileSync(filePath);
    return { filePath, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
  });
});

ipcMain.handle('dialog:savePdf', async (_evt, { suggestedName, bytes }) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save PDF',
    defaultPath: suggestedName || 'document.pdf',
    filters: [{ name: 'PDF Documents', extensions: ['pdf'] }]
  });
  if (result.canceled || !result.filePath) return null;
  fs.writeFileSync(result.filePath, Buffer.from(bytes));
  return result.filePath;
});

ipcMain.handle('file:write', async (_evt, { filePath, bytes }) => {
  fs.writeFileSync(filePath, Buffer.from(bytes));
  return filePath;
});

ipcMain.handle('dialog:openImage', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Insert image',
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const fmt = filePath.toLowerCase().endsWith('.png') ? 'png' : 'jpg';
  return { filePath, fmt, dataB64: fs.readFileSync(filePath).toString('base64') };
});

const { buildDocx, buildRtf, buildTxt } = require('./doc-writers');

// pdf-lib cannot write encrypted files, so the protected copy is produced by a
// fork that can. It runs here rather than in the renderer so the ordinary save
// paths keep using the library they were built and verified against.
ipcMain.handle('dialog:savePdfProtected', async (_evt, { suggestedName, bytes, password }) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save password-protected copy',
    defaultPath: suggestedName,
    filters: [{ name: 'PDF Documents', extensions: ['pdf'] }]
  });
  if (result.canceled || !result.filePath) return null;

  const { PDFDocument } = require('@cantoo/pdf-lib');
  const doc = await PDFDocument.load(Buffer.from(bytes), { ignoreEncryption: true });
  doc.encrypt({
    userPassword: password,
    ownerPassword: password,
    permissions: { printing: 'highResolution' }
  });
  fs.writeFileSync(result.filePath, Buffer.from(await doc.save()));
  return result.filePath;
});

ipcMain.handle('doc:export', async (_evt, { format, blocks, suggestedName, title }) => {
  const spec = {
    docx: { ext: 'docx', name: 'Word Document', build: buildDocx },
    rtf: { ext: 'rtf', name: 'Rich Text Format', build: buildRtf },
    txt: { ext: 'txt', name: 'Plain Text', build: buildTxt }
  }[format];
  if (!spec) throw new Error(`Unknown export format: ${format}`);

  const result = await dialog.showSaveDialog(mainWindow, {
    title: `Export as ${spec.name}`,
    defaultPath: suggestedName,
    filters: [{ name: spec.name, extensions: [spec.ext] }]
  });
  if (result.canceled || !result.filePath) return null;

  fs.writeFileSync(result.filePath, spec.build(blocks, title));
  return result.filePath;
});

// Printing the editor window would print the interface. Hand the finished PDF to
// Chrome's own viewer in an offscreen window and print that instead.
ipcMain.handle('print:pdf', async (_evt, { bytes }) => {
  const tmp = path.join(os.tmpdir(), `quickpdf-print-${Date.now()}.pdf`);
  fs.writeFileSync(tmp, Buffer.from(bytes));

  const printWin = new BrowserWindow({
    show: false,
    webPreferences: { plugins: true, backgroundThrottling: false }
  });

  const cleanup = () => {
    try { printWin.destroy(); } catch { /* already gone */ }
    fs.rm(tmp, { force: true }, () => {});
  };

  try {
    await printWin.loadURL(`file://${tmp.replace(/\\/g, '/')}`);
    // The embedded viewer needs a moment before the document is printable.
    await new Promise((r) => setTimeout(r, 900));
    const result = await new Promise((resolve) => {
      printWin.webContents.print({ silent: false, printBackground: true }, (ok, reason) =>
        resolve({ ok, reason }));
    });
    cleanup();
    return result;
  } catch (err) {
    cleanup();
    throw err;
  }
});

// A real digital signature: a PKCS#7 detached signature over the whole file,
// which readers check to prove who signed it and that nothing changed since.
// Distinct from the Sign tool, which places a drawn image and proves nothing.
ipcMain.handle('sign:certificate', async (_evt, { bytes, passphrase, reason, name, location }) => {
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose your signing certificate',
    filters: [{ name: 'PKCS#12 certificate', extensions: ['p12', 'pfx'] }],
    properties: ['openFile']
  });
  if (picked.canceled || !picked.filePaths.length) return { cancelled: true };
  const certPath = picked.filePaths[0];

  const target = await dialog.showSaveDialog(mainWindow, {
    title: 'Save signed document',
    defaultPath: 'signed.pdf',
    filters: [{ name: 'PDF Documents', extensions: ['pdf'] }]
  });
  if (target.canceled || !target.filePath) return { cancelled: true };

  const { PDFDocument } = require('pdf-lib');
  const { pdflibAddPlaceholder } = require('@signpdf/placeholder-pdf-lib');
  const { SignPdf } = require('@signpdf/signpdf');
  const { P12Signer } = require('@signpdf/signer-p12');

  const doc = await PDFDocument.load(Buffer.from(bytes), { ignoreEncryption: true });
  pdflibAddPlaceholder({
    pdfDoc: doc,
    reason: reason || 'Approved',
    contactInfo: name || '',
    name: name || 'Signer',
    location: location || ''
  });
  // Object streams would hide the signature dictionary from the signer.
  const withPlaceholder = Buffer.from(await doc.save({ useObjectStreams: false }));

  const signer = new P12Signer(fs.readFileSync(certPath), { passphrase: passphrase || '' });
  const signed = await new SignPdf().sign(withPlaceholder, signer);
  fs.writeFileSync(target.filePath, signed);
  return { filePath: target.filePath, certPath: path.basename(certPath) };
});

ipcMain.handle('dialog:openAnyFiles', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose files to attach',
    properties: ['openFile', 'multiSelections']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths.map((filePath) => ({
    filePath,
    name: path.basename(filePath),
    bytes: new Uint8Array(fs.readFileSync(filePath))
  }));
});

ipcMain.handle('dialog:openImages', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose images',
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }],
    properties: ['openFile', 'multiSelections']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths.map((filePath) => ({
    filePath,
    fmt: /\.png$/i.test(filePath) ? 'png' : 'jpg',
    bytes: new Uint8Array(fs.readFileSync(filePath))
  }));
});

ipcMain.handle('dialog:chooseFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose output folder',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// Writes several generated files (split pages, page images) in one go.
ipcMain.handle('file:writeMany', async (_evt, { dir, files }) => {
  const written = [];
  for (const f of files) {
    const target = path.join(dir, f.name);
    fs.writeFileSync(target, Buffer.from(f.bytes));
    written.push(target);
  }
  return written;
});

ipcMain.handle('file:stat', async (_evt, filePath) => {
  const st = fs.statSync(filePath);
  return { sizeBytes: st.size, modified: st.mtimeMs, created: st.birthtimeMs };
});

ipcMain.handle('file:read', async (_evt, filePath) => {
  const data = fs.readFileSync(filePath);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
