#!/usr/bin/env node
// Imágenes de vista previa para redes sociales (la miniatura que sale al pegar el enlace en X,
// WhatsApp, Discord…). Una por idioma, de 1200 × 630, en og/<idioma>.png. Dibuja la página de
// cada una y la captura con Edge o Chrome sin ventana.
//
// Solo hace falta correrlo si cambia land.title en i18n.js o el diseño de la imagen:
//   node tools/og.js
// Si el navegador no está en su lugar habitual: BROWSER=ruta\al\navegador node tools/og.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const { loadI18n } = require('./pages.js');

const ROOT = path.join(__dirname, '..');
const W = 1200, H = 630;

const BROWSERS = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge'
].filter(Boolean);

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// El wordmark y Chispa son los mismos de app.js.
const DRAW = `
const glyphs = {
  P: ['11110','10001','10001','11110','10000','10000','10000'], I: ['11111','00100','00100','00100','00100','00100','11111'],
  X: ['10001','10001','01010','00100','01010','10001','10001'], E: ['11111','10000','10000','11110','10000','10000','11111'],
  L: ['10000','10000','10000','10000','10000','10000','11111'], F: ['11111','10000','10000','11110','10000','10000','10000'],
  O: ['01110','10001','10001','10001','10001','10001','01110'], R: ['11110','10001','10001','11110','10100','10010','10001'],
  G: ['01110','10001','10000','10111','10001','10001','01111']
};
const w = document.getElementById('wordmark').getContext('2d');
for (const [dx, dy, color] of [[1, 1, '#2f4a8f'], [0, 0, '#e9e9eb']]) {
  let x = 0;
  for (const ch of 'PIXEL FORGE') {
    if (ch === ' ') { x += 4; continue; }
    glyphs[ch].forEach((line, y) => [...line].forEach((bit, i) => { if (bit === '1') { w.fillStyle = color; w.fillRect(x + i + dx, y + dy, 1, 1); } }));
    x += 6;
  }
}
const MASCOT = ['......o.....','.....ofo....','.....ofo....','....ofhfo...','...ofhhfo.o.','..ofhhhfoofo','.ofhhyhhffo.',
  '.ofhyyyhhfo.','ofhheyyehhfo','ofhhyyyyhhfo','ofhhhymyhhfo','.ofhhyyhhfo.','..offhhhffo.','...oooooo...'];
const COLORS = { o: '#d9480f', f: '#ff8a3d', h: '#ffb347', y: '#ffe58a', e: '#2a1a12', m: '#d9480f' };
const m = document.getElementById('chispa').getContext('2d');
MASCOT.forEach((line, y) => [...line].forEach((c, x) => { if (c !== '.') { m.fillStyle = COLORS[c]; m.fillRect(x, y, 1, 1); } }));
`;

function page(lang, I18N) {
  const t = (key) => I18N.STRINGS[lang][key] ?? I18N.STRINGS.en[key];
  const img = (file) => pathToFileURL(path.join(ROOT, file)).href;
  return `<!doctype html>
<html lang="${I18N.LOCALES[lang]}"><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: #141517; color: #e9e9eb;
    font-family: system-ui, "Segoe UI", "Yu Gothic UI", "Microsoft YaHei UI", sans-serif; }
  canvas, img { image-rendering: pixelated; display: block; }
  .demo { position: absolute; left: 48px; top: 48px; width: 526px; height: 526px; border: 4px solid #ff8a3d;
    box-shadow: 10px 10px 0 #d9480f; overflow: hidden; background: #0f1012; }
  /* De cerca, para que se note la diferencia: a la izquierda la imagen original, a la derecha el resultado. */
  .demo img { position: absolute; left: -130px; top: -560px; width: 1262px; height: 1262px; image-rendering: auto; }
  .demo .after { height: 1268px; image-rendering: pixelated; }
  .demo .after { clip-path: inset(0 0 0 50%); }
  .demo .cut { position: absolute; top: 0; bottom: 0; left: calc(50% - 2px); width: 4px; background: #ff8a3d; }
  .side { position: absolute; left: 640px; right: 56px; top: 56px; bottom: 56px; display: flex; flex-direction: column; }
  .head { display: flex; align-items: flex-end; gap: 28px; }
  #chispa { width: 96px; height: 112px; }
  #wordmark { width: 384px; height: 48px; margin-bottom: 8px; }
  h1 { margin: auto 0; font-size: 50px; line-height: 1.15; font-weight: 800; letter-spacing: -.01em; text-wrap: balance; }
  .url { font: 600 24px ui-monospace, "Cascadia Mono", Consolas, monospace; color: #ff8a3d; }
</style></head><body>
  <div class="demo"><img src="${img('demo/space.png')}" alt=""><img class="after" src="${img('landing/space-pixel.png')}" alt=""><div class="cut"></div></div>
  <div class="side">
    <div class="head"><canvas id="chispa" width="12" height="14"></canvas><canvas id="wordmark" width="64" height="8"></canvas></div>
    <h1>${esc(t('land.title'))}</h1>
    <div class="url">pixel.fologan.com</div>
  </div>
  <script>${DRAW}</script>
</body></html>`;
}

function main() {
  const browser = BROWSERS.find(b => fs.existsSync(b));
  if (!browser) throw new Error('No encontré Edge ni Chrome. Indica la ruta con BROWSER=…');
  const I18N = loadI18n();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-og-'));
  fs.mkdirSync(path.join(ROOT, 'og'), { recursive: true });
  try {
    for (const lang of Object.keys(I18N.LANGS)) {
      const html = path.join(tmp, `${lang}.html`);
      fs.writeFileSync(html, page(lang, I18N));
      const out = path.join(ROOT, 'og', `${lang}.png`);
      execFileSync(browser, ['--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
        `--user-data-dir=${path.join(tmp, 'profile')}`, '--allow-file-access-from-files',
        `--window-size=${W},${H}`, `--screenshot=${out}`, pathToFileURL(html).href], { stdio: 'ignore' });
      console.log(`og/${lang}.png`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
