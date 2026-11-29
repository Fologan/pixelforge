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

test('el color de un cluster conserva la saturación de sus muestras', () => {
  const rgb = { r: 20, g: 40, b: 120 };
  const points = Array.from({ length: 30 }, () => ({ rgb, hsl: rgbToHsl(rgb.r, rgb.g, rgb.b) }));
  const [cluster] = kMeansHsl(points, 1, 9);
  assert.equal(rgbToHex(cluster.rgb), '#142878');
});
