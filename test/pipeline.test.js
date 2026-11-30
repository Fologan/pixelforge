// Regresión de la paleta y el voto de la app sobre el demo antiguo (RGBA de 640 × 640, deflate).
// Los ColorPromedioPixel de las 32 × 32 celdas salen de reconstruct() de grid.js, como en la
// app, y se guardan en el fixture: así el test mide solo core.js y no se rompe cuando cambia
// grid.js. Un cambio intencional de la paleta o el voto lo altera: se regenera con
// UPDATE_FIXTURE=1 node --test test/pipeline.test.js y se explica en el commit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { paletteFromColors, voteGrid, cellColors, rgbToHex, hexToRgb } = require('../core.js');

const dir = path.join(__dirname, 'fixtures');
const fixture = JSON.parse(fs.readFileSync(path.join(dir, 'demo-tokens.json'), 'utf8'));
const palette = { ...fixture.palette, manualTokens: [], removedByUser: [] };
const run = (colors) => {
  const { recommendedTokens } = paletteFromColors(colors, palette);
  const grid = voteGrid(colors, fixture.rows, fixture.cols, { overrides: new Map(), tokens: recommendedTokens, settings: fixture.settings });
  return { tokens: recommendedTokens, grid };
};
const cellsOf = (grid) => grid.map(p => {
  const r = p.results;
  return [p.selfToken, r.self.token, r.bonuses.token, r.chains.token, r.diagonals.token, r.final.token, r.final.confidence];
});

if (process.env.UPDATE_FIXTURE) {
  const { reconstruct } = require('../grid.js');
  const data = new Uint8Array(zlib.inflateSync(fs.readFileSync(path.join(dir, 'demo-source.deflate'))));
  const { rgba } = reconstruct(data, 640, 640, fixture.cols, fixture.rows);
  delete fixture.samples;
  delete fixture.transform;
  fixture.colors = cellColors(rgba).map(rgbToHex);
  const { tokens, grid } = run(fixture.colors.map(hexToRgb));
  fixture.tokens = tokens.map(t => ({ id: t.id, hex: t.hex }));
  fixture.cells = cellsOf(grid);
  fs.writeFileSync(path.join(dir, 'demo-tokens.json'), JSON.stringify(fixture));
}

const colors = fixture.colors.map(hexToRgb);

test('la paleta automática del demo sale igual', () => {
  assert.deepEqual(run(colors).tokens.map(t => ({ id: t.id, hex: t.hex })), fixture.tokens);
});

test('SelfToken, votos por capa y confianza del demo salen iguales celda a celda', () => {
  const { grid } = run(colors);
  assert.equal(grid.length, fixture.cells.length);
  cellsOf(grid).forEach((got, i) => assert.deepEqual(got, fixture.cells[i], `celda ${grid[i].row},${grid[i].col}`));
});
