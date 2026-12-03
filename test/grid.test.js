const test = require('node:test');
const assert = require('node:assert/strict');
const { detectGrid, reconstruct } = require('../grid.js');

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Arte nativo sintético: rectángulos de una paleta pequeña sobre fondo, sin periodicidad.
function nativeArt(width, height, seed, { transparentBackground = false } = {}) {
  const rnd = random(seed);
  const palette = Array.from({ length: 7 }, () => [rnd() * 255, rnd() * 255, rnd() * 255].map(Math.round));
  const art = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) art.set(transparentBackground ? [0, 0, 0, 0] : [20, 24, 30, 255], i * 4);
  for (let r = 0; r < width * height / 6; r++) {
    const w = 1 + Math.floor(rnd() * 4), h = 1 + Math.floor(rnd() * 4);
    const x0 = Math.floor(rnd() * width), y0 = Math.floor(rnd() * height);
    const color = palette[Math.floor(rnd() * palette.length)];
    for (let y = y0; y < Math.min(height, y0 + h); y++)
      for (let x = x0; x < Math.min(width, x0 + w); x++) art.set([...color, 255], (y * width + x) * 4);
  }
  return art;
}

// Escalado por vecino más cercano con paso arbitrario por eje y desfase opcional.
function upscale(art, width, height, sx, sy, { offsetX = 0, offsetY = 0 } = {}) {
  const W = Math.round(width * sx), H = Math.round(height * sy);
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const v = Math.min(height - 1, Math.max(0, Math.floor((y + 0.5 - offsetY) / sy)));
    for (let x = 0; x < W; x++) {
      const u = Math.min(width - 1, Math.max(0, Math.floor((x + 0.5 - offsetX) / sx)));
      out.set(art.subarray((v * width + u) * 4, (v * width + u) * 4 + 4), (y * W + x) * 4);
    }
  }
  return { rgba: out, width: W, height: H };
}

// Escalado bilineal: bordes suavizados entre celdas, como un reescalado sin vecino más cercano.
function upscaleBilinear(art, width, height, s) {
  const W = Math.round(width * s), H = Math.round(height * s);
  const out = new Uint8ClampedArray(W * H * 4);
  const at = (x, y, c) => art[(Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 4 + c];
  for (let y = 0; y < H; y++) {
    const fy = (y + 0.5) / s - 0.5, y0 = Math.floor(fy), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = (x + 0.5) / s - 0.5, x0 = Math.floor(fx), tx = fx - x0;
      for (let c = 0; c < 4; c++) {
        const top = at(x0, y0, c) * (1 - tx) + at(x0 + 1, y0, c) * tx;
        const bottom = at(x0, y0 + 1, c) * (1 - tx) + at(x0 + 1, y0 + 1, c) * tx;
        out[(y * W + x) * 4 + c] = top * (1 - ty) + bottom * ty;
      }
    }
  }
  return { rgba: out, width: W, height: H };
}

function gaussianBlur({ rgba, width, height }, sigma) {
  const radius = Math.ceil(3 * sigma);
  const kernel = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)));
  const norm = kernel.reduce((a, b) => a + b, 0);
  const pass = (src, horizontal) => {
    const dst = new Float32Array(src.length);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        for (let c = 0; c < 4; c++) {
          let acc = 0;
          for (let k = -radius; k <= radius; k++) {
            const xx = horizontal ? Math.min(width - 1, Math.max(0, x + k)) : x;
            const yy = horizontal ? y : Math.min(height - 1, Math.max(0, y + k));
            acc += kernel[k + radius] * src[(yy * width + xx) * 4 + c];
          }
          dst[(y * width + x) * 4 + c] = acc / norm;
        }
    return dst;
  };
  return { rgba: Uint8ClampedArray.from(pass(pass(rgba, true), false)), width, height };
}

function meanAbsoluteError(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function matchingPixels(a, b, tolerance) {
  let ok = 0;
  for (let i = 0; i < a.length; i += 4) {
    let worst = 0;
    for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[i + c] - b[i + c]));
    if (worst <= tolerance) ok++;
  }
  return ok / (a.length / 4);
}

test('escalado entero: detecta el grid y reconstruye el arte exacto', () => {
  const art = nativeArt(32, 24, 1);
  const img = upscale(art, 32, 24, 4, 4);
  const grid = detectGrid(img.rgba, img.width, img.height);
  assert.equal(grid.cols, 32);
  assert.equal(grid.rows, 24);
  assert.equal(grid.stepX, 4);
  assert.equal(grid.stepY, 4);
  const out = reconstruct(img.rgba, img.width, img.height, grid.cols, grid.rows);
  assert.equal(out.width, 32);
  assert.equal(out.height, 24);
  assert.deepEqual(Array.from(out.rgba), Array.from(art));
  assert.ok(out.support.every(v => v === 1));
});

test('paso no entero (6,38)', () => {
  const art = nativeArt(40, 30, 2);
  const img = upscale(art, 40, 30, 6.38, 6.38);
  const grid = detectGrid(img.rgba, img.width, img.height);
  assert.equal(grid.cols, 40);
  assert.equal(grid.rows, 30);
  assert.ok(Math.abs(grid.stepX - 6.38) < 0.02);
  const out = reconstruct(img.rgba, img.width, img.height, grid.cols, grid.rows);
  assert.ok(matchingPixels(out.rgba, art, 0) > 0.97);
});

test('celdas no cuadradas', () => {
  const art = nativeArt(36, 28, 3);
  const img = upscale(art, 36, 28, 5, 3.3);
  const grid = detectGrid(img.rgba, img.width, img.height);
  assert.equal(grid.cols, 36);
  assert.equal(grid.rows, 28);
  assert.ok(Math.abs(grid.stepX - 5) < 0.05 && Math.abs(grid.stepY - 3.3) < 0.05);
});

test('fase desplazada: el paso se mantiene y el conteo cubre la celda partida', () => {
  const art = nativeArt(32, 32, 4);
  const img = upscale(art, 32, 32, 5, 5, { offsetX: 2, offsetY: 3 });
  const grid = detectGrid(img.rgba, img.width, img.height);
  assert.ok(Math.abs(grid.stepX - 5) / 5 < 0.04, `stepX ${grid.stepX}`);
  assert.ok(Math.abs(grid.stepY - 5) / 5 < 0.04, `stepY ${grid.stepY}`);
  assert.ok(Math.abs(grid.cols - 32) <= 1 && Math.abs(grid.rows - 32) <= 1);
});

test('desenfoque gaussiano', () => {
  const art = nativeArt(32, 32, 5);
  const img = gaussianBlur(upscale(art, 32, 32, 5.5, 5.5), 1.2);
  const grid = detectGrid(img.rgba, img.width, img.height);
  assert.equal(grid.cols, 32);
  assert.equal(grid.rows, 32);
});

test('reconstrucción con bordes suavizados (bilineal)', () => {
  const art = nativeArt(32, 24, 6);
  const img = upscaleBilinear(art, 32, 24, 6);
  const grid = detectGrid(img.rgba, img.width, img.height);
  assert.equal(grid.cols, 32);
  assert.equal(grid.rows, 24);
  const out = reconstruct(img.rgba, img.width, img.height, grid.cols, grid.rows);
  // El bilineal no deja ningún pixel puro: se exige error medio pequeño, no exactitud.
  assert.ok(meanAbsoluteError(out.rgba, art) < 8, `error medio ${meanAbsoluteError(out.rgba, art)}`);
  assert.ok(matchingPixels(out.rgba, art, 32) > 0.9);
});

test('transparencia por mayoría de la celda', () => {
  const art = nativeArt(24, 24, 7, { transparentBackground: true });
  const img = upscale(art, 24, 24, 4, 4);
  const out = reconstruct(img.rgba, img.width, img.height, 24, 24);
  for (let i = 0; i < 24 * 24; i++) assert.equal(out.rgba[i * 4 + 3], art[i * 4 + 3]);
});

test('salida determinista con confianza y evidencia', () => {
  const art = nativeArt(30, 30, 8);
  const img = upscale(art, 30, 30, 4.7, 4.7);
  const a = detectGrid(img.rgba, img.width, img.height);
  const b = detectGrid(img.rgba, img.width, img.height);
  assert.deepEqual(a, b);
  assert.ok(a.confidence >= 0 && a.confidence <= 1);
  for (const axis of ['x', 'y']) {
    assert.ok(Array.isArray(a.evidence[axis].candidates) && a.evidence[axis].candidates.length > 0);
    assert.equal(typeof a.evidence[axis].decision, 'string');
  }
  assert.doesNotThrow(() => JSON.stringify(a));
  const r1 = reconstruct(img.rgba, img.width, img.height, a.cols, a.rows);
  const r2 = reconstruct(img.rgba, img.width, img.height, a.cols, a.rows);
  assert.deepEqual(r1, r2);
});

test('rechaza imágenes de más de 4 MP', () => {
  const big = { length: 2001 * 2000 * 4 };
  assert.throws(() => detectGrid(big, 2001, 2000), RangeError);
  assert.throws(() => reconstruct(big, 2001, 2000, 10, 10), RangeError);
});

test('colores raros: un color único de una celda limpia se conserva', () => {
  const art = nativeArt(24, 24, 5);
  art.set([250, 10, 200, 255], (11 * 24 + 7) * 4); // brillo de una sola celda
  const img = upscale(art, 24, 24, 6, 6);
  const out = reconstruct(img.rgba, img.width, img.height, 24, 24);
  assert.deepEqual(Array.from(out.rgba), Array.from(art));
});

test('colores raros: las mezclas de borde vuelven a colores de la paleta', () => {
  const art = nativeArt(40, 40, 9);
  const img = upscaleBilinear(art, 40, 40, 5.3);
  const palette = new Set();
  for (let i = 0; i < art.length; i += 4) palette.add(art.slice(i, i + 3).join());
  const foreign = rgba => { let n = 0; for (let i = 0; i < rgba.length; i += 4) if (!palette.has(Array.from(rgba.slice(i, i + 3)).join())) n++; return n; };
  const raw = reconstruct(img.rgba, img.width, img.height, 40, 40, { rareSnap: false });
  const snapped = reconstruct(img.rgba, img.width, img.height, 40, 40);
  assert.ok(foreign(snapped.rgba) < foreign(raw.rgba), `${foreign(snapped.rgba)} >= ${foreign(raw.rgba)}`);
  assert.ok(matchingPixels(snapped.rgba, art, 4) >= matchingPixels(raw.rgba, art, 4));
});

test('una imagen lisa sin rejilla no sale estirada: con confianza baja las celdas quedan cuadradas', () => {
  // Disco negro suavizado con dos brillos sobre blanco, como una captura de un dibujo vectorial.
  const W = 320, H = 240, rgba = new Uint8ClampedArray(W * H * 4);
  const cx = W * 0.49, cy = H * 0.52, r = Math.min(W, H) * 0.33;
  const shine = (dx, dy, ox, oy) => Math.hypot((dx - r * ox) / (r * 0.06), (dy + r * oy) / (r * 0.15)) < 1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const dx = x + (sx + 0.5) / 4 - cx, dy = y + (sy + 0.5) / 4 - cy;
      v += Math.hypot(dx, dy) < r && !shine(dx, dy, 0.35, 0.35) && !shine(dx, dy, 0.65, 0.3) ? 0 : 1;
    }
    const i = (y * W + x) * 4;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = Math.round(250 * v / 16) + 3;
    rgba[i + 3] = 255;
  }
  const before = detectGrid(rgba, W, H, { squareBeta: 0 });
  assert.ok(before.confidence < 0.5 && before.stepX / before.stepY > 1.2, 'el caso ya no reproduce el estiramiento');
  const g = detectGrid(rgba, W, H);
  assert.ok(g.squared);
  assert.ok(Math.abs(Math.log(g.stepX / g.stepY)) < Math.log(1.1), `celdas de ${g.stepX} × ${g.stepY}`);
});

test('celdas más de tres veces más largas que anchas se igualan al paso del eje más seguro', () => {
  // Bloques de color al azar de 8 × 2 px: la rejilla se detecta con celdas de 4:1, una
  // proporción que no sale de un pixel art real (pasa con renders lisos).
  const W = 320, H = 240, rgba = new Uint8ClampedArray(W * H * 4), rnd = random(7);
  const colors = Array.from({ length: (W / 8) * (H / 2) }, () => [rnd() * 255, rnd() * 255, rnd() * 255]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = colors[Math.floor(y / 2) * (W / 8) + Math.floor(x / 8)], i = (y * W + x) * 4;
    rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = 255;
  }
  const before = detectGrid(rgba, W, H, { squareBeta: 0 });
  assert.ok(before.stepX / before.stepY > 3, `el caso ya no reproduce el estiramiento (${before.stepX} × ${before.stepY})`);
  const g = detectGrid(rgba, W, H);
  assert.ok(g.squared);
  assert.ok(Math.abs(Math.log(g.stepX / g.stepY)) < Math.log(1.1), `celdas de ${g.stepX} × ${g.stepY}`);
});

test('una fila desplazada media casilla: se elige la rejilla que explica todos los bordes', () => {
  // Tablero de casillas de 80 px con la tercera fila corrida 60 px: los bordes de las demás
  // filas caben en una rejilla de 80 (o de 26,7), pero los de esa fila solo en una de 20.
  const W = 640, H = 640, rgba = new Uint8ClampedArray(W * H * 4).fill(255);
  const black = (x0, y0) => { for (let y = y0; y < y0 + 80; y++) for (let x = x0; x < x0 + 80; x++) rgba.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3); };
  for (const [x, y] of [[200, 120], [360, 120], [120, 200], [280, 200], [440, 200], [180, 280], [360, 280], [120, 360], [280, 360], [440, 360], [200, 440], [360, 440]]) black(x, y);
  const before = detectGrid(rgba, W, H, { align: false });
  assert.notEqual(before.cols, 32, 'el caso ya no reproduce el fallo');
  const g = detectGrid(rgba, W, H);
  assert.equal(g.cols, 32);
  assert.equal(g.rows, 32);
  const r = reconstruct(rgba, W, H, g.cols, g.rows);
  for (let y = 0; y < H; y += 7) for (let x = 0; x < W; x += 7) {
    const i = (Math.floor(y / 20) * 32 + Math.floor(x / 20)) * 4;
    assert.equal(r.rgba[i], rgba[(y * W + x) * 4], `pixel (${x}, ${y})`);
  }
});
