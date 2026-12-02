const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { build } = require('../tools/pages.js');

// Las páginas de cada idioma salen de index.html y de i18n.js: si cambia un texto, hay que
// volver a correr node tools/pages.js.
test('las páginas por idioma están al día', () => {
  const root = path.join(__dirname, '..');
  // Git puede cambiar los saltos de línea al sacar los archivos; solo importa el contenido.
  const norm = (s) => s.replace(/\r\n/g, '\n');
  for (const [file, content] of build()) {
    const full = path.join(root, file);
    assert.ok(fs.existsSync(full), `Falta ${file}. Corre: node tools/pages.js`);
    assert.strictEqual(norm(fs.readFileSync(full, 'utf8')), norm(content), `${file} no está al día. Corre: node tools/pages.js`);
  }
});
