// Run by Electron (report.mjs): puts NN-what-mac.png and NN-what-windows.png side by side into NN-what.png,
// each under its label. No window is shown.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const out = process.argv[2];
app.setPath('userData', process.argv[4]);
app.dock?.hide();
const LABELS = JSON.parse(process.argv[3]);
const GAP = 24;
const TOP = 56;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true } });
  await win.loadURL('about:blank');
  const names = fs.readdirSync(out).filter((n) => /^\d\d-.*-mac\.png$/.test(n)).map((n) => n.replace(/-mac\.png$/, ''));
  for (const name of names) {
    const sides = Object.keys(LABELS).filter((side) => fs.existsSync(path.join(out, `${name}-${side}.png`)))
      .map((side) => ({ label: LABELS[side], src: `data:image/png;base64,${fs.readFileSync(path.join(out, `${name}-${side}.png`)).toString('base64')}` }));
    // All as high as the highest: the Mac's have two dots for each point of the screen, those of Windows one.
    const url = await win.webContents.executeJavaScript(`(async (sides) => {
      const images = await Promise.all(sides.map(async ({ src }) => { const i = new Image(); i.src = src; await i.decode(); return i; }));
      const canvas = document.createElement('canvas');
      const high = Math.max(...images.map((i) => i.height));
      const wide = (i) => Math.round(i.width * high / i.height);
      canvas.width = images.reduce((w, i) => w + wide(i) + ${GAP}, ${GAP});
      canvas.height = high + ${TOP + GAP};
      const c = canvas.getContext('2d');
      c.imageSmoothingQuality = 'high';
      c.fillStyle = '#dfe3e8';
      c.fillRect(0, 0, canvas.width, canvas.height);
      c.fillStyle = '#1b2530';
      c.font = '600 26px sans-serif';
      let x = ${GAP};
      images.forEach((image, n) => { c.fillText(sides[n].label, x, 38); c.drawImage(image, x, ${TOP}, wide(image), high); x += wide(image) + ${GAP}; });
      return canvas.toDataURL('image/png');
    })(${JSON.stringify(sides)})`);
    fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
  }
  app.exit(0);
}).catch((err) => { console.log(`the pictures could not be joined: ${err.message}`); app.exit(1); });
