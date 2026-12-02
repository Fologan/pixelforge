#!/usr/bin/env node
// Páginas por idioma para los buscadores. index.html es la plantilla (en inglés, en la raíz) y
// i18n.js tiene los textos: este script rellena cada idioma en <idioma>/index.html con sus
// textos, su título, su descripción, su canonical y los enlaces hreflang entre todos, y
// escribe sitemap.xml y robots.txt. También pone al día la cabecera de index.html.
//
// Después de cambiar un texto en i18n.js o el HTML de index.html:
//   node tools/pages.js           escribe las páginas
//   node tools/pages.js --check   falla si alguna página no está al día (lo usan los tests)
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SITE = 'https://pixel.fologan.com/';
const REPO = 'https://github.com/Fologan/pixelforge';

function loadI18n() {
  const sandbox = { self: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'i18n.js'), 'utf8'), sandbox);
  return sandbox.self.PixelForgeI18n;
}

const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escText(s).replace(/"/g, '&quot;');
const pageUrl = (lang) => (lang === 'en' ? SITE : `${SITE}${lang}/`);

function headBlock(lang, I18N, nl) {
  const t = (key) => I18N.STRINGS[lang][key] ?? I18N.STRINGS.en[key];
  const url = pageUrl(lang);
  const alternates = Object.keys(I18N.LANGS).map(l => `  <link rel="alternate" hreflang="${I18N.LOCALES[l]}" href="${pageUrl(l)}" />`);
  // Las preguntas frecuentes del marcado son las mismas que se ven en la página.
  const faq = [1, 2, 3].map(n => ({
    '@type': 'Question', name: t(`land.q${n}`), acceptedAnswer: { '@type': 'Answer', text: t(`land.a${n}`) }
  }));
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebApplication', name: 'Pixel Forge', url, inLanguage: I18N.LOCALES[lang],
        description: t('seo.description'), applicationCategory: 'DesignApplication',
        operatingSystem: 'Any (web browser)', browserRequirements: 'Requires JavaScript', isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        license: 'https://opensource.org/licenses/MIT', codeRepository: REPO
      },
      { '@type': 'FAQPage', inLanguage: I18N.LOCALES[lang], mainEntity: faq }
    ]
  };
  return [
    '  <!-- pages:head (lo escribe tools/pages.js) -->',
    `  <link rel="canonical" href="${url}" />`,
    ...alternates,
    `  <link rel="alternate" hreflang="x-default" href="${SITE}" />`,
    '  <meta property="og:type" content="website" />',
    `  <meta property="og:url" content="${url}" />`,
    `  <meta property="og:title" content="${escAttr(t('seo.title'))}" />`,
    `  <meta property="og:description" content="${escAttr(t('seo.description'))}" />`,
    // Miniatura al compartir el enlace: la dibuja tools/og.js.
    `  <meta property="og:site_name" content="Pixel Forge" />`,
    `  <meta property="og:locale" content="${I18N.LOCALES[lang].replace('-', '_')}" />`,
    `  <meta property="og:image" content="${SITE}og/${lang}.png" />`,
    '  <meta property="og:image:width" content="1200" />',
    '  <meta property="og:image:height" content="630" />',
    `  <meta property="og:image:alt" content="${escAttr(t('land.title'))}" />`,
    '  <meta name="twitter:card" content="summary_large_image" />',
    '  <script type="application/ld+json">',
    JSON.stringify(ld, null, 2).split('\n').map(l => '  ' + l).join(nl),
    '  </script>',
    '  <!-- /pages:head -->'
  ].join(nl);
}

function render(template, lang, I18N) {
  const nl = template.includes('\r\n') ? '\r\n' : '\n';
  const t = (key) => {
    const text = I18N.STRINGS[lang][key] ?? I18N.STRINGS.en[key];
    if (text === undefined) throw new Error(`Falta el texto «${key}»`);
    return text;
  };
  let html = template;
  const replaceOnce = (re, fn) => {
    let n = 0;
    html = html.replace(re, (...m) => { n++; return fn(...m); });
    if (n !== 1) throw new Error(`Se esperaba una coincidencia de ${re}, hubo ${n}`);
  };

  const sub = lang === 'en' ? '' : `${lang}/`;
  replaceOnce(/<html[^>]*>/, () => (lang === 'en' ? '<html lang="en">' : `<html lang="${I18N.LOCALES[lang]}" data-lang="${lang}" data-root="../">`));
  replaceOnce(/<title>[^<]*<\/title>/, () => `<title>${escText(t('seo.title'))}</title>`);
  replaceOnce(/<meta name="description" content="[^"]*" \/>/, () => `<meta name="description" content="${escAttr(t('seo.description'))}" />`);
  replaceOnce(/  <!-- pages:head[\s\S]*?<!-- \/pages:head -->/, () => headBlock(lang, I18N, nl));

  // Textos de la interfaz: lo mismo que hace applyLanguage() en app.js, pero escrito en el HTML.
  html = html.replace(/(<([a-z0-9]+)\b[^>]*?\sdata-i18n="([^"]+)"[^>]*>)([^<]*)(<\/\2>)/g, (m, open, tag, key, text, close) => open + escText(t(key)) + close);
  html = html.replace(/(<([a-z0-9]+)\b[^>]*?\sdata-i18n-html="([^"]+)"[^>]*>)([\s\S]*?)(<\/\2>)/g, (m, open, tag, key, text, close) => open + t(key) + close);
  html = html.replace(/<[a-z][^>]*\sdata-i18n-(?:title|aria-label|alt|placeholder)="[^>]*>/g, (tag) => {
    for (const attr of ['title', 'aria-label', 'alt', 'placeholder']) {
      const key = new RegExp(`\\sdata-i18n-${attr}="([^"]+)"`).exec(tag);
      if (!key) continue;
      const re = new RegExp(`(\\s)${attr}="[^"]*"`);
      if (!re.test(tag)) throw new Error(`Falta el atributo ${attr} en ${tag}`);
      tag = tag.replace(re, `$1${attr}="${escAttr(t(key[1]))}"`);
    }
    return tag;
  });
  const left = (html.match(/\sdata-i18n="/g) || []).length;
  const done = (html.match(/(<([a-z0-9]+)\b[^>]*?\sdata-i18n="[^"]+"[^>]*>)[^<]*<\/\2>/g) || []).length;
  if (left !== done) throw new Error(`Hay ${left - done} elementos con data-i18n que no se pudieron rellenar (¿llevan etiquetas dentro?)`);

  // Las páginas de idioma viven un nivel abajo: sus rutas relativas apuntan a la raíz.
  if (sub) {
    html = html.replace(/(\s(?:href|src)=")(?!https?:|#|\/|\.\/|data:|mailto:)([^"]+")/g, '$1../$2');
  }
  return html;
}

function sitemap(I18N) {
  const langs = Object.keys(I18N.LANGS);
  const links = langs.map(l => `    <xhtml:link rel="alternate" hreflang="${I18N.LOCALES[l]}" href="${pageUrl(l)}" />`).join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...langs.map(l => `  <url>\n    <loc>${pageUrl(l)}</loc>\n${links}\n  </url>`),
    '</urlset>',
    ''
  ].join('\n');
}

function build() {
  const I18N = loadI18n();
  const template = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const files = new Map();
  for (const lang of Object.keys(I18N.LANGS)) {
    files.set(lang === 'en' ? 'index.html' : `${lang}/index.html`, render(template, lang, I18N));
  }
  files.set('sitemap.xml', sitemap(I18N));
  files.set('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE}sitemap.xml\n`);
  return files;
}

if (require.main === module) {
  const check = process.argv.includes('--check');
  const stale = [];
  for (const [file, content] of build()) {
    const full = path.join(ROOT, file);
    const current = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
    if (current === content) continue;
    stale.push(file);
    if (!check) { fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, content); }
  }
  if (check && stale.length) {
    console.error(`Páginas sin actualizar: ${stale.join(', ')}. Corre: node tools/pages.js`);
    process.exit(1);
  }
  console.log(stale.length ? `${check ? 'Sin actualizar' : 'Escritas'}: ${stale.join(', ')}` : 'Todo al día.');
}

module.exports = { build, loadI18n };
