// Correcciones del SelfToken antes del voto (reacomodo 0.5× y respaldo de tono), con imágenes
// sintéticas: todo se mide en celdas de la rejilla, así que el mismo dibujo debe dar lo mismo a
// cualquier tamaño de celda en que se pueda medir media celda.
const test = require('node:test');
const assert = require('node:assert/strict');
const { voteGrid, makeToken, hexToRgb, DEFAULT_SETTINGS, REALIGN } = require('../core.js');

const WHITE = makeToken('#ffffff', 'Blanco');
const BLACK = makeToken('#000000', 'Negro');

// Imagen de cols × rows celdas de `cell` pixeles; paint(x, y) en unidades de celda → hex.
function image(cols, rows, cell, paint) {
  const width = cols * cell, height = rows * cell;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const { r, g, b } = hexToRgb(paint((x + 0.5) / cell, (y + 0.5) / cell));
      data.set([r, g, b, 255], (y * width + x) * 4);
    }
  }
  // ColorPromedioPixel: el promedio de cada celda.
  const colors = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const sum = [0, 0, 0];
      for (let y = r * cell; y < (r + 1) * cell; y++) {
        for (let x = c * cell; x < (c + 1) * cell; x++) for (let k = 0; k < 3; k++) sum[k] += data[(y * width + x) * 4 + k];
      }
      colors.push({ r: sum[0] / cell / cell, g: sum[1] / cell / cell, b: sum[2] / cell / cell });
    }
  }
  return { colors, pixels: { data, width, height, cutsX: null, cutsY: null, levels: null } };
}

const vote = (colors, rows, cols, tokens, pixels, settings = {}) =>
  voteGrid(colors, rows, cols, { overrides: new Map(), tokens, settings: { ...DEFAULT_SETTINGS, ...settings }, locked: new Set(), pixels });

// Una línea negra de una celda de grueso, de la fila 1.5 a la 2.5: la mitad en cada fila.
const halfLine = (x, y) => (y >= 1.5 && y < 2.5 ? '#000000' : '#ffffff');

test('reacomodo 0.5×: una línea a media celda no desaparece, queda entera en una fila', () => {
  for (const cell of [10, 12, 16]) {
    const { colors, pixels } = image(4, 4, cell, halfLine);
    const plain = vote(colors, 4, 4, [WHITE, BLACK]);
    assert.ok(plain.every(p => p.finalToken === 'Blanco'), `sin pixeles la línea se pierde (celda ${cell})`);
    const grid = vote(colors, 4, 4, [WHITE, BLACK], pixels);
    const rowsOf = grid.map(p => p.finalToken);
    for (let r = 0; r < 4; r++) {
      const want = r === 2 ? 'Negro' : 'Blanco';
      assert.deepEqual(rowsOf.slice(r * 4, r * 4 + 4), Array(4).fill(want), `fila ${r} con celdas de ${cell} px`);
    }
    assert.equal(grid[8].selfFixes[0].kind, 'reacomodo');
    assert.equal(grid[8].colorToken, 'Blanco');
  }
});

test('reacomodo 0.5×: con celdas de menos pixeles que REALIGN.minCell no se aplica', () => {
  for (const cell of [1, 2, 4, REALIGN.minCell - 1]) {
    const { colors, pixels } = image(4, 4, cell, halfLine);
    const grid = vote(colors, 4, 4, [WHITE, BLACK], pixels);
    assert.ok(grid.every(p => !(p.selfFixes || []).some(f => f.kind === 'reacomodo')), `celda de ${cell} px`);
  }
});

test('reacomodo 0.5×: una paleta con varios negros casi iguales no rompe la línea', () => {
  // La línea alterna tres grises oscuros casi iguales, y la paleta tiene un token para cada uno:
  // ninguno domina solo, pero son la misma línea.
  const darks = ['#202020', '#262626', '#2c2c2c'];
  const tokens = [WHITE, ...darks.map((h, i) => makeToken(h, 'Oscuro' + i))];
  const { colors, pixels } = image(6, 4, 12, (x, y) => (y >= 1.5 && y < 2.5 ? darks[Math.floor(x * 12) % 3] : '#ffffff'));
  const grid = vote(colors, 4, 6, tokens, pixels);
  for (let r = 0; r < 4; r++) {
    const row = grid.slice(r * 6, r * 6 + 6).map(p => p.finalToken);
    assert.ok(row.every(t => (r === 2 ? t.startsWith('Oscuro') : t === 'Blanco')), `fila ${r}: ${row.join(' ')}`);
  }
});

test('reacomodo 0.5×: una línea fina que no llega a pintar su celda se le da a esa celda', () => {
  // Como el párpado: 7 pixeles de 12, 5 en la fila 2 (42 %) y 2 en la 1, con borde negro puro y
  // relleno casi negro. Sin la regla la fila 2 sale blanca.
  const tokens = [WHITE, BLACK, makeToken('#101010', 'CasiNegro')];
  const { colors, pixels } = image(6, 4, 12, (x, y) => (y >= 1.85 && y < 2.45 ? (y < 1.95 || y >= 2.35 ? '#000000' : '#101010') : '#ffffff'));
  assert.ok(vote(colors, 4, 6, tokens).slice(12, 18).every(p => p.finalToken === 'Blanco'), 'sin pixeles la fila 2 sale blanca');
  const grid = vote(colors, 4, 6, tokens, pixels);
  for (let r = 0; r < 4; r++) {
    const row = grid.slice(r * 6, r * 6 + 6).map(p => p.finalToken);
    assert.ok(row.every(t => (r === 2 ? t !== 'Blanco' : t === 'Blanco')), `fila ${r}: ${row.join(' ')}`);
  }
});

test('reacomodo 0.5×: una línea que ya cae dentro de una fila no se toca', () => {
  const { colors, pixels } = image(4, 4, 10, (x, y) => (y >= 2 && y < 3 ? '#000000' : '#ffffff'));
  const grid = vote(colors, 4, 4, [WHITE, BLACK], pixels);
  assert.ok(grid.every(p => !p.selfFixes));
});

test('respaldo de tono: un café no se le da a una celda verde azulada', () => {
  const brown = makeToken('#4a3424', 'Cafe'), teal = makeToken('#1a5560', 'Verdeazul');
  const { colors, pixels } = image(3, 3, 8, () => '#1e3a3c');
  const plain = vote(colors, 3, 3, [brown, teal, BLACK]);
  assert.ok(plain.every(p => p.selfToken === 'Cafe'), 'el café es el más cercano por color');
  const grid = vote(colors, 3, 3, [brown, teal, BLACK], pixels);
  assert.ok(grid.every(p => p.selfToken === 'Verdeazul' && p.selfFixes[0].kind === 'tono'));
  // Funciona igual con celdas de un pixel.
  const one = image(3, 3, 1, () => '#1e3a3c');
  assert.ok(vote(one.colors, 3, 3, [brown, teal, BLACK], one.pixels).every(p => p.selfToken === 'Verdeazul'));
});

test('respaldo de tono: el reemplazo tiene el tono propio de la celda, no el de unos pocos pixeles', () => {
  // 88 % verde azulado y 12 % verde: el verde junta el 10 % que basta para no contradecir, pero
  // no es el tono de la celda; el reemplazo es el verde azulado.
  const brown = makeToken('#4a3424', 'Cafe'), green = makeToken('#203400', 'Verde'), teal = makeToken('#1a5560', 'Verdeazul');
  const { colors, pixels } = image(2, 2, 10, (x, y) => ((y % 1) * 10 < 1.2 ? '#2a6a20' : '#1e3a3c'));
  const tokens = [brown, green, teal, BLACK];
  assert.ok(vote(colors, 2, 2, tokens).every(p => p.selfToken === 'Cafe'), 'el café es el más cercano por color');
  assert.ok(vote(colors, 2, 2, tokens, pixels).every(p => p.selfToken === 'Verdeazul'));
});

test('respaldo de tono: sin un reemplazo cercano se queda el más cercano', () => {
  const brown = makeToken('#4a3424', 'Cafe');
  const { colors, pixels } = image(2, 2, 8, () => '#1e3a3c');
  const grid = vote(colors, 2, 2, [brown, WHITE, BLACK], pixels);
  assert.ok(grid.every(p => p.selfToken === 'Cafe' && !p.selfFixes));
});

test('con las dos reglas apagadas, o sin pixeles, el voto sale igual que antes', () => {
  const { colors, pixels } = image(4, 4, 10, halfLine);
  const base = vote(colors, 4, 4, [WHITE, BLACK]).map(p => [p.selfToken, p.finalToken, p.confidence]);
  const off = vote(colors, 4, 4, [WHITE, BLACK], pixels, { enableRealign: false, enableHueSupport: false });
  assert.deepEqual(off.map(p => [p.selfToken, p.finalToken, p.confidence]), base);
});

test('una celda protegida o retocada no se corrige', () => {
  const { colors, pixels } = image(4, 4, 10, halfLine);
  const grid = voteGrid(colors, 4, 4, { overrides: new Map(), tokens: [WHITE, BLACK], settings: DEFAULT_SETTINGS, locked: new Set(['2,1']), pixels });
  assert.equal(grid[9].selfFixes, null);
  assert.equal(grid[9].selfToken, 'Blanco');
});
