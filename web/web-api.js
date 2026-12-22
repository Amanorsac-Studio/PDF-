// Browser implementations of the desktop file APIs. Nothing is uploaded:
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
      download(String(filePath).split(/[\\/]/).pop(), bytes);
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
      const text = blocks.map(b => b.type === 'pagebreak' ? '\f' : b.text).join('\n');
      const name = String(suggestedName).replace(/\.(docx|rtf)$/i, '.txt');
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
      if (!openPathCb || !file || !/\.pdf$/i.test(file.name)) return;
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
