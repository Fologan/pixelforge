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

test('niveles: bajo el punto negro sale negro puro, sobre el blanco sale blanco puro', () => {
  const { applyLevels } = require('../core.js');
  const levels = { black: 30, white: 230 };
  assert.deepEqual(applyLevels({ r: 20, g: 18, b: 30 }, levels), { r: 0, g: 0, b: 0 });
  assert.deepEqual(applyLevels({ r: 10, g: 10, b: 10 }, levels), { r: 0, g: 0, b: 0 });
  assert.deepEqual(applyLevels({ r: 255, g: 243, b: 176 }, levels), { r: 255, g: 255, b: 255 });
  // En medio: más contraste, mismo tono.
  const dark = applyLevels({ r: 80, g: 80, b: 80 }, levels), light = applyLevels({ r: 180, g: 180, b: 180 }, levels);
  assert.ok(dark.r < 80 && light.r > 180);
  const red = applyLevels({ r: 200, g: 60, b: 50 }, levels);
  assert.ok(red.r > red.g && red.r > red.b);
  // Sin niveles (0 y 255) el color no cambia.
  assert.deepEqual(applyLevels({ r: 12, g: 34, b: 56 }, { black: 0, white: 255 }), { r: 12, g: 34, b: 56 });
});

test('familias: negros, blancos, grises y tonos', () => {
  const { colorFamily } = require('../core.js');
  const fam = (hex) => colorFamily(hex);
  assert.equal(fam('#1a1c2c'), 'negros');
  assert.equal(fam('#2d1522'), 'negros');
  assert.equal(fam('#074822'), 'verdes');
  assert.equal(fam('#4a0a0a'), 'negros');
  assert.equal(fam('#5a1010'), 'rojos');
  assert.equal(fam('#f4f4f4'), 'blancos');
  assert.equal(fam('#808080'), 'grises');
  assert.equal(fam('#ffd85a'), 'amarillos');
  assert.equal(fam('#6b4426'), 'cafes');
  assert.equal(fam('#6c6c35'), 'verdes'); // oliva: las hojas de una palmera con luz cálida
  assert.equal(fam('#3050c0'), 'azules');
  assert.equal(fam('#c8463b'), 'rojos');
});

test('refinePalette: con niveles, los casi negros se funden en un negro y sus celdas lo siguen', () => {
  const { refinePalette, makeToken, voteGrid, hexToRgb } = require('../core.js');
  const auto = (hex, id, count) => ({ ...makeToken(hex, id, 'auto', 'Brutal'), count });
  const tokens = [auto('#0a0a0a', 'N1', 5), auto('#1a1a24', 'N2', 9), auto('#c8463b', 'R1', 4), auto('#f6f6f0', 'B1', 3)];
  const { tokens: out, match } = refinePalette(tokens, { levels: { black: 30, white: 230 } });
  const black = out.filter(t => t.hex === '#000000');
  assert.equal(black.length, 1);
  assert.equal(black[0].id, 'N2');
  assert.deepEqual(black[0].members.map(m => m.id).sort(), ['N1', 'N2']);
  assert.equal(out.find(t => t.id === 'B1').hex, '#ffffff');
  assert.equal(match.length, 4);
  // Las celdas van al token final de su color original.
  const colors = ['#0b0b0b', '#1b1b25', '#c8463b', '#f5f5ef'].map(hexToRgb);
  const settings = { enableCardinal: false, enableChain: false, enableDiagonal: false, enableTopologyGuard: false, enableAccentGuard: false, selfWeight: 60, bonusWeight: 20, chainWeight: 5, diagonalWeight: 20, diagonalReinforcement: 5 };
  const grid = voteGrid(colors, 1, 4, { overrides: new Map(), tokens: out, settings, match });
  assert.deepEqual(grid.map(p => p.finalToken), ['N2', 'N2', 'R1', 'B1']);
});

test('refinePalette: el límite de una familia funde sus colores más parecidos y respeta los manuales', () => {
  const { refinePalette, makeToken } = require('../core.js');
  const auto = (hex, id, count) => ({ ...makeToken(hex, id, 'auto', 'Brutal'), count });
  const yellows = [auto('#ffd85a', 'Y1', 10), auto('#ffda5e', 'Y2', 2), auto('#ffe28a', 'Y3', 6), auto('#fff0b0', 'Y4', 1)];
  const manual = makeToken('#ffe000', 'Manual_FFE000', 'manual', 'Brutal');
  const all = [...yellows, auto('#3050c0', 'A1', 5), manual];
  const free = refinePalette(all);
  assert.deepEqual(free.families.find(f => f.key === 'amarillos'), { key: 'amarillos', label: 'Amarillos', available: 4, count: 4 });
  const { tokens, families } = refinePalette(all, { familyLimits: { amarillos: 2 } });
  const ys = tokens.filter(t => t.family === 'amarillos' && t.source !== 'manual');
  assert.equal(ys.length, 2);
  assert.equal(families.find(f => f.key === 'amarillos').count, 2);
  // Y1 y Y2 son casi iguales: sobrevive Y1, que cubre más celdas.
  assert.ok(ys.some(t => t.id === 'Y1' && t.hex === '#ffd85a' && t.members.some(m => m.id === 'Y2')));
  assert.ok(tokens.some(t => t.id === 'Manual_FFE000' && t.hex === '#ffe000'));
  assert.ok(tokens.some(t => t.id === 'A1'));
});

test('paletteFromColors: un tono minoritario sobre un fondo del mismo matiz no desaparece', () => {
  const { paletteFromColors, rgbToOklab, hexToRgb, DEFAULT_PALETTE } = require('../core.js');
  // Como una galaxia sobre el espacio: en cada matiz de 250° a 340° hay un fondo casi negro
  // (mayoría) y un magenta vivo (minoría), y cada columna de tono se queda con el fondo.
  const hsl = (h, s, l) => {
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
  };
  const colors = [];
  for (let h = 250; h <= 340; h += 2) {
    for (let i = 0; i < 300; i++) colors.push(hsl(h, 0.9, 0.06 + (i % 5) * 0.01));
    for (let i = 0; i < 30; i++) colors.push(hsl(h, 0.6, 0.42 + (i % 6) * 0.02));
  }
  for (let h = 0; h < 240; h += 8) for (let i = 0; i < 150; i++) colors.push(hsl(h, 0.9, 0.5));
  const { recommendedTokens } = paletteFromColors(colors, { ...DEFAULT_PALETTE, manualTokens: [], removedByUser: [] });
  const target = rgbToOklab(hsl(300, 0.6, 0.47));
  const nearest = Math.min(...recommendedTokens.map(t => {
    const lab = rgbToOklab(hexToRgb(t.hex));
    return Math.hypot(lab[0] - target[0], lab[1] - target[1], lab[2] - target[2]);
  }));
  assert.ok(nearest < 0.08, `el magenta quedó a ${nearest.toFixed(3)} del token más cercano`);
});

test('paleta: dos minorías verdes de tono muy distinto (oliva y verde azulado) sobreviven las dos', () => {
  const { paletteFromColors, colorFamily, DEFAULT_PALETTE } = require('../core.js');
  let seed = 3;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const hsl = (h, s, l) => {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return { r: Math.round(f(0) * 255), g: Math.round(f(8) * 255), b: Math.round(f(4) * 255) };
  };
  // Un fondo cálido con muchos tonos (como una isla con luz de atardecer), unas palmeras oliva
  // y un agua poco profunda verde azulada, cada una con menos del 1 % de las celdas.
  const cells = [];
  for (let i = 0; i < 20000; i++) cells.push(hsl(15 + rnd() * 45, 70, 25 + rnd() * 50));
  for (let i = 0; i < 150; i++) cells.push(hsl(64 + rnd() * 4, 33, 31 + rnd() * 4));
  for (let i = 0; i < 150; i++) cells.push(hsl(145 + rnd() * 6, 16, 46 + rnd() * 4));
  const { recommendedTokens } = paletteFromColors(cells, { ...DEFAULT_PALETTE, manualTokens: [], removedByUser: [] });
  const greens = recommendedTokens.filter(t => colorFamily(t.hex) === 'verdes');
  assert.ok(greens.some(t => t.hsl.h >= 60 && t.hsl.h < 90), 'falta el oliva');
  assert.ok(greens.some(t => t.hsl.h >= 135 && t.hsl.h < 165), 'falta el verde azulado');
});

test('cobertura: un pasto seco caqui no se funde con la tierra café de la misma luz', () => {
  const { paletteFromColors, rgbToOklab, hexToRgb, DEFAULT_PALETTE } = require('../core.js');
  let seed = 5;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const hsl = (h, s, l) => {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return { r: f(0) * 255, g: f(8) * 255, b: f(4) * 255 };
  };
  // Tierra, arena y rocas cálidas, y 100 celdas de pasto caqui repartidas en varios tonos: a
  // solo 0,05–0,07 (OKLab) de los cafés, pero unos 50° de tono más hacia el verde.
  const cells = [];
  const warm = [[0x63, 0x43, 0x39], [0x8d, 0x5f, 0x48], [0xec, 0x91, 0x4a], [0xfd, 0xc0, 0x4f], [0x3c, 0x29, 0x21]];
  for (let i = 0; i < 20000; i++) { const [r, g, b] = warm[i % 5]; cells.push({ r: r + rnd() * 10 - 5, g: g + rnd() * 10 - 5, b: b + rnd() * 10 - 5 }); }
  for (let i = 0; i < 100; i++) cells.push(hsl(44 + rnd() * 16, 45 + rnd() * 15, 24 + rnd() * 10));
  const { recommendedTokens } = paletteFromColors(cells, { ...DEFAULT_PALETTE, manualTokens: [], removedByUser: [] });
  const okHue = (hex) => { const [, a, b] = rgbToOklab(hexToRgb(hex)); return Math.atan2(b, a) * 180 / Math.PI; };
  const khaki = recommendedTokens.filter(t => okHue(t.hex) >= 90 && okHue(t.hex) < 115 && rgbToOklab(hexToRgb(t.hex))[0] < 0.6);
  assert.ok(khaki.length >= 1, recommendedTokens.map(t => t.hex).join(' '));
});
