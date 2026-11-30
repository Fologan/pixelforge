const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { decodePng, encodePng } = require('../cli.js');

function artAndUpscale(cols, rows, scale) {
  // Rectángulos de una paleta pequeña sobre fondo, como el arte de test/grid.test.js.
  let seed = 7;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const palette = Array.from({ length: 6 }, () => [rnd(), rnd(), rnd()].map(v => Math.round(v * 255)));
  const art = new Uint8Array(cols * rows * 4);
  for (let i = 0; i < cols * rows; i++) art.set([20, 24, 30, 255], i * 4);
  for (let r = 0; r < cols * rows / 6; r++) {
    const w = 1 + Math.floor(rnd() * 4), h = 1 + Math.floor(rnd() * 4), x0 = Math.floor(rnd() * cols), y0 = Math.floor(rnd() * rows);
    const color = palette[Math.floor(rnd() * palette.length)];
    for (let y = y0; y < Math.min(rows, y0 + h); y++) for (let x = x0; x < Math.min(cols, x0 + w); x++) art.set([...color, 255], (y * cols + x) * 4);
  }
  const big = new Uint8Array(cols * scale * rows * scale * 4);
  for (let y = 0; y < rows * scale; y++) for (let x = 0; x < cols * scale; x++) {
    const s = (Math.floor(y / scale) * cols + Math.floor(x / scale)) * 4, d = (y * cols * scale + x) * 4;
    big.set(art.subarray(s, s + 4), d);
  }
  return { art, big };
}

test('cli: PNG RGBA de ida y vuelta', () => {
  const { big } = artAndUpscale(5, 3, 2);
  const back = decodePng(encodePng(big, 10, 6));
  assert.strictEqual(back.width, 10);
  assert.strictEqual(back.height, 6);
  assert.deepStrictEqual(Array.from(back.rgba), Array.from(big));
});

test('cli: una PNG ampliada vuelve a un pixel por celda', () => {
  const { art, big } = artAndUpscale(24, 18, 6);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-'));
  const input = path.join(dir, 'in.png'), output = path.join(dir, 'out.png');
  fs.writeFileSync(input, encodePng(big, 24 * 6, 18 * 6));
  const info = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, '..', 'cli.js'), input, '-o', output, '--json']));
  assert.strictEqual(info.cols, 24);
  assert.strictEqual(info.rows, 18);
  const out = decodePng(fs.readFileSync(output));
  assert.deepStrictEqual(Array.from(out.rgba), Array.from(art));
  fs.rmSync(dir, { recursive: true });
});
