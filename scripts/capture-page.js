// Renders the marketing page in Electron and captures it in vertical slices.
//   npx electron scripts/capture-page.js <html> <outDir>
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const page = path.resolve(process.argv[2]);
const outDir = path.resolve(process.argv[3] || 'marketing/preview');
fs.mkdirSync(outDir, { recursive: true });
const wait = (ms) => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1340, height: 900, show: true, backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  await win.loadFile(page);
  await wait(3500);

  const height = await win.webContents.executeJavaScript('document.documentElement.scrollHeight', true);
  const vh = await win.webContents.executeJavaScript('innerHeight', true);
  console.log(`PAGE height=${height} viewport=${vh}`);

  let i = 0;
  for (let y = 0; y < height; y += vh) {
    await win.webContents.executeJavaScript(`scrollTo(0, ${y})`, true);
    await wait(900);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `slice-${String(++i).padStart(2, '0')}.png`), img.toPNG());
    console.log(`SLICE ${i} at y=${y}`);
  }
  console.log('PAGE_CAPTURE_DONE');
  app.quit();
});
