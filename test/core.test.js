const test = require('node:test');
const assert = require('node:assert/strict');
const { computeVote, kMeansHsl, rgbToHsl, rgbToHex } = require('../core.js');

// Pesos por defecto de pixel-forge-spec.md, sección 6.
const settings = {
  selfWeight: 60,
  bonusWeight: 20,
  chainWeight: 5,
  diagonalWeight: 20,
  diagonalReinforcement: 5
};
const allLayers = { cardinal: true, chain: true, diagonal: true };
const noNeighbors = () => null;

function pixel(selfToken, bonusTokens = {}, overrideColorPixel = null) {
  return {
    row: 1,
    col: 1,
    selfToken,
    overrideColorPixel,
    bonusTokens: { vertical: null, horizontal: null, diagDesc: null, diagAsc: null, ...bonusTokens }
  };
}

test('un override vota con el peso del self: gana por matemática, no por decreto', () => {
  const lone = computeVote(pixel('A', { vertical: 'B' }, '#ffffff'), allLayers, settings, noNeighbors);
  assert.equal(lone.token, 'A');
  assert.equal(lone.votes[0].reasons[0].reason, 'Override/SelfToken');

  const surrounded = pixel('A', { vertical: 'B', horizontal: 'B', diagDesc: 'B', diagAsc: 'B' }, '#ffffff');
  assert.equal(computeVote(surrounded, allLayers, settings, noNeighbors).token, 'B');
});

test('en un empate gana el SelfToken, no el orden alfabético', () => {
  const p = pixel('Z', { vertical: 'A', horizontal: 'A', diagDesc: 'A' });
  const result = computeVote(p, allLayers, settings, noNeighbors);
  assert.equal(result.token, 'Z');
  assert.equal(result.confidence, 0);
});

test('la confianza es el apoyo neto del ganador (ejemplos del spec, sección 5.2)', () => {
  const uniform = pixel('Cafe', { vertical: 'Cafe', horizontal: 'Cafe', diagDesc: 'Cafe', diagAsc: 'Cafe' });
  assert.equal(computeVote(uniform, allLayers, settings, noNeighbors).confidence, 100);

  const cornerOfL = computeVote(pixel('Cafe', { diagDesc: 'Blanco' }), allLayers, settings, noNeighbors);
  assert.equal(cornerOfL.token, 'Cafe');
  assert.equal(cornerOfL.confidence, 40);

  const unsupported = computeVote(pixel('Cafe'), allLayers, settings, noNeighbors);
  assert.equal(unsupported.confidence, 60);

  // Centro de una línea horizontal: los vecinos izquierdo y derecho refuerzan la cadena.
  const lineNeighbors = (row, col) =>
    row === 1 && (col === 0 || col === 2) ? { bonusHorizontal: true, bonusTokens: { horizontal: 'Cafe' } } : null;
  const lineCenter = pixel('Cafe', { horizontal: 'Cafe', vertical: 'Blanco', diagDesc: 'Blanco', diagAsc: 'Blanco' });
  const line = computeVote(lineCenter, allLayers, settings, lineNeighbors);
  assert.equal(line.token, 'Cafe');
  assert.equal(line.confidence, 30);
});

// Escenario de guardas: el pixel central 'A' pierde la votación contra 'B' (60 contra 80).
const guardSettings = { ...settings, bonusWeight: 40, enableTopologyGuard: true, enableAccentGuard: true };
const cardinalOnly = { cardinal: true, chain: false, diagonal: false };
const outvoted = () => pixel('A', { vertical: 'B', horizontal: 'B' });
// Anillo de vecinos alrededor de (1,1): todos 'B' salvo las posiciones indicadas.
const ringOf = (overrides = {}) => (row, col) => {
  if (row < 0 || row > 2 || col < 0 || col > 2 || (row === 1 && col === 1)) return null;
  return { selfToken: overrides[row + ',' + col] || 'B' };
};
const lowContrast = (a, b) => (a === b ? 0 : 5);
const highContrast = (a, b) => (a === b ? 0 : 50);

test('guarda de línea: el voto no corta una línea diagonal de 1 px', () => {
  const diagonal = ringOf({ '0,0': 'A', '2,2': 'A' });
  const guarded = computeVote(outvoted(), cardinalOnly, guardSettings, diagonal, lowContrast);
  assert.equal(guarded.token, 'A');
  assert.equal(guarded.guard, 'línea');
  assert.equal(guarded.confidence, 0);

  const unguarded = computeVote(outvoted(), cardinalOnly, { ...guardSettings, enableTopologyGuard: false }, diagonal, lowContrast);
  assert.equal(unguarded.token, 'B');
});

test('guarda de acento: un pixel aislado de alto contraste no se absorbe', () => {
  const accent = computeVote(outvoted(), cardinalOnly, guardSettings, ringOf(), highContrast);
  assert.equal(accent.token, 'A');
  assert.equal(accent.guard, 'acento');

  const off = computeVote(outvoted(), cardinalOnly, { ...guardSettings, enableAccentGuard: false }, ringOf(), highContrast);
  assert.equal(off.token, 'B');
});

test('las guardas no impiden limpiar una mota aislada de bajo contraste', () => {
  const speck = computeVote(outvoted(), cardinalOnly, guardSettings, ringOf(), lowContrast);
  assert.equal(speck.token, 'B');
  assert.equal(speck.guard, null);
  assert.equal(speck.confidence, 20);
});

test('el color de un cluster conserva la saturación de sus muestras', () => {
  const rgb = { r: 20, g: 40, b: 120 };
  const points = Array.from({ length: 30 }, () => ({ rgb, hsl: rgbToHsl(rgb.r, rgb.g, rgb.b) }));
  const [cluster] = kMeansHsl(points, 1, 9);
  assert.equal(rgbToHex(cluster.rgb), '#142878');
});

test('una celda protegida (locked) conserva su SelfToken aunque el voto la cambiaría', () => {
  const { voteGrid, makeToken, hexToRgb, DEFAULT_SETTINGS } = require('../core.js');
  const tokens = [makeToken('#6080a0', 'A', 'auto', 'Brutal'), makeToken('#6c8cac', 'B', 'auto', 'Brutal')];
  const colors = Array.from({ length: 9 }, (_, i) => hexToRgb(i === 4 ? '#6c8cac' : '#6080a0'));
  const free = voteGrid(colors, 3, 3, { overrides: null, tokens, settings: DEFAULT_SETTINGS });
  assert.equal(free[4].selfToken, 'B');
  assert.equal(free[4].finalToken, 'A');
  const kept = voteGrid(colors, 3, 3, { overrides: null, tokens, settings: DEFAULT_SETTINGS, locked: new Set(['1,1']) });
  assert.equal(kept[4].finalToken, 'B');
  assert.equal(kept[0].finalToken, 'A');
});

test('el color de un token es el más denso de su cluster, no la media con los bordes', () => {
  const { hexToRgb } = require('../core.js');
  const sample = (hex) => { const rgb = hexToRgb(hex); return { rgb, hsl: rgbToHsl(rgb.r, rgb.g, rgb.b) }; };
  const points = [
    ...Array.from({ length: 20 }, () => sample('#c84040')),
    ...['#d06060', '#d87070', '#e08888', '#c85050', '#d46868'].map(sample)
  ];
  const [cluster] = kMeansHsl(points, 1, 9);
  assert.equal(rgbToHex(cluster.rgb), '#c84040');
  assert.deepEqual(cluster.hsl, rgbToHsl(200, 64, 64));
});

test('el HSL de cada token automático es el de su propio color', () => {
  const { paletteFromColors, hexToRgb } = require('../core.js');
  const colors = ['#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179']
    .flatMap(hex => Array.from({ length: 30 }, () => hexToRgb(hex)));
  const { recommendedTokens } = paletteFromColors(colors, { hueGranularity: 'Brutal', compressionAggression: 66 });
  assert.ok(recommendedTokens.length >= 8);
  recommendedTokens.forEach(t => {
    const rgb = hexToRgb(t.hex);
    assert.deepEqual(t.hsl, rgbToHsl(rgb.r, rgb.g, rgb.b));
  });
});

test('el SelfToken es el más cercano en OKLab y en empate gana el id menor', () => {
  const { closestToken, makeToken, rgbToOklab } = require('../core.js');
  const tokens = ['#000000', '#ffffff', '#3050c0'].map((hex, i) => makeToken(hex, 'T' + i, 'auto', 'Brutal'));
  assert.equal(closestToken(tokens, { r: 48, g: 80, b: 192 }).id, 'T2');
  assert.equal(closestToken(tokens, { r: 20, g: 20, b: 30 }).id, 'T0');
  const twins = [makeToken('#808080', 'B', 'auto', 'Brutal'), makeToken('#808080', 'A', 'auto', 'Brutal')];
  assert.equal(closestToken(twins, { r: 128, g: 128, b: 128 }).id, 'A');
  // Gris medio: en OKLab, #777777 queda casi a mitad de camino (L ≈ 0.57), más cerca del blanco que del negro.
  const [L] = rgbToOklab({ r: 119, g: 119, b: 119 });
  assert.ok(L > 0.5 && L < 0.6);
});

test('cellColors compone la transparencia sobre blanco y artRgba la conserva', () => {
  const { cellColors, artRgba, makeToken } = require('../core.js');
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255, 128]);
  const colors = cellColors(rgba);
  assert.deepEqual(colors[0], { r: 255, g: 0, b: 0 });
  assert.deepEqual(colors[1], { r: 255, g: 255, b: 255 });
  assert.equal(Math.round(colors[2].b), 255);
  assert.equal(Math.round(colors[2].r), 127);
  const tokens = [makeToken('#ff0000', 'R', 'auto', 'Brutal')];
  const art = artRgba([{ finalToken: 'R' }, { finalToken: 'R' }, { finalToken: 'R' }], tokens, rgba);
  assert.deepEqual([...art], [255, 0, 0, 255, 255, 0, 0, 0, 255, 0, 0, 128]);
});

test('parsePaletteText lee .hex, .gpl y JSON sin repetir', () => {
  const { parsePaletteText } = require('../core.js');
  assert.deepEqual(parsePaletteText('ff0000\n00FF00\nff0000\n'), ['#ff0000', '#00ff00']);
  assert.deepEqual(parsePaletteText('GIMP Palette\nName: x\n#\n255   0   0\tRojo\n  0 128 255 Azul\n'), ['#ff0000', '#0080ff']);
  assert.deepEqual(parsePaletteText('{"colors":["#123456","#abcdef"]}'), ['#123456', '#abcdef']);
  assert.deepEqual(parsePaletteText('#1234567'), []);
});

test('detectAndReconstruct reconstruye con el grid detectado, el dado o el de respaldo', () => {
  const { detectAndReconstruct } = require('../core.js');
  const calls = [];
  const fakeGrid = (detect) => ({
    detectGrid: () => detect(),
    reconstruct: (data, w, h, cols, rows, options) => {
      calls.push([cols, rows, options.cutsX]);
      return { rgba: new Uint8ClampedArray(cols * rows * 4), support: new Float32Array(cols * rows) };
    }
  });
  const image = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
  const detected = detectAndReconstruct(fakeGrid(() => ({ cols: 4, rows: 3, stepX: 2, stepY: 2, confidence: 0.9, cutsX: [0, 1, 2, 3, 4] })), { image });
  assert.deepEqual([detected.detection.cols, detected.detection.rows, detected.recon.cols, detected.recon.rows], [4, 3, 4, 3]);
  assert.deepEqual(calls.pop(), [4, 3, [0, 1, 2, 3, 4]]);

  const manual = detectAndReconstruct(fakeGrid(() => { throw new Error('no debería detectar'); }), { image, cols: 5, rows: 2 });
  assert.equal(manual.detection, undefined);
  assert.deepEqual([manual.recon.cols, manual.recon.rows], [5, 2]);

  const failed = detectAndReconstruct(fakeGrid(() => { throw new RangeError('imagen demasiado grande'); }), { image, fallback: { cols: 8, rows: 6 } });
  assert.equal(failed.detectError, 'imagen demasiado grande');
  assert.deepEqual([failed.recon.cols, failed.recon.rows], [8, 6]);
});
