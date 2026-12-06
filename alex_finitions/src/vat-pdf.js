'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { dirname, join, sep } = require('node:path');
(async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const fontDir = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + sep;
  const loading = pdfjs.getDocument({ data: workerData, isEvalSupported: false, useSystemFonts: false, stopAtErrors: true, standardFontDataUrl: fontDir });
  try {
    const pdf = await loading.promise;
    const lines = [];
    for (let n=1;n<=Math.min(pdf.numPages,3);n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const rows = new Map();
      for (const it of content.items.slice(0,4000)) {
        if (!it.transform || !it.str) continue;
        const y = Math.round(it.transform[5] / 3);
        if (!rows.has(y)) rows.set(y, []);
        rows.get(y).push(it);
      }
      for (const [,row] of [...rows].sort(([a],[b]) => b-a)) lines.push(row.sort((a,b) => a.transform[4]-b.transform[4]).map(item => item.str).join(' ').trim());
    }
    parentPort.postMessage(lines.join('\n').slice(0,60000));
  } finally { await loading.destroy(); }
})().catch(() => parentPort.postMessage(''));
