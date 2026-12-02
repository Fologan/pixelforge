// Interfaz de Pixel Forge. Solo orquesta: la lógica pura está en core.js y grid.js.
(() => {
  'use strict';
  const Core = PixelForgeCore;
  const I18N = PixelForgeI18n;
  const $ = (id) => document.getElementById(id);

  // ---- Idioma de la interfaz: inglés por defecto; la elección se recuerda entre visitas ----
  // Las páginas de cada idioma (/es/, /pt/…, las escribe tools/pages.js) empiezan en su idioma
  // y viven un nivel abajo: ROOT lleva a los archivos de la raíz.
  const LANG_KEY = 'pixelforge.lang';
  let ROOT = document.documentElement.dataset.root || '';
  let lang = 'en';
  if (I18N.STRINGS[document.documentElement.dataset.lang]) lang = document.documentElement.dataset.lang;
  else try { const saved = localStorage.getItem(LANG_KEY); if (I18N.STRINGS[saved]) lang = saved; } catch {}
  // Texto de la clave en el idioma actual, con {variables}; si falta, el inglés.
  function t(key, vars) {
    const text = I18N.STRINGS[lang][key] ?? I18N.STRINGS.en[key] ?? key;
    return vars ? text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : text;
  }
  const locale = () => I18N.LOCALES[lang];
  function applyLanguage() {
    document.documentElement.lang = locale();
    document.title = t('seo.title');
    document.querySelector('meta[name="description"]').content = t('seo.description');
    document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-html]').forEach(el => { el.innerHTML = t(el.dataset.i18nHtml); });
    document.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = t(el.dataset.i18nTitle); });
    document.querySelectorAll('[data-i18n-aria-label]').forEach(el => { el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel)); });
    document.querySelectorAll('[data-i18n-alt]').forEach(el => { el.alt = t(el.dataset.i18nAlt); });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => { el.placeholder = t(el.dataset.i18nPlaceholder); });
    document.querySelectorAll('#brushSeg [data-brush]').forEach(b => { b.title = t('brush.title', { n: b.dataset.brush }); });
  }

  const STEPS = [
    ['average', 'step.average'], ['self', 'step.self'], ['bonuses', 'step.bonuses'],
    ['chains', 'step.chains'], ['diagonals', 'step.diagonals'], ['final', 'step.final']
  ];
  // Motivos del voto y guardas como los escribe core.js → su clave de traducción.
  const REASONS = {
    'Refuerzo vertical ↑': ['reason.chainV', '↑'], 'Refuerzo vertical ↓': ['reason.chainV', '↓'],
    'Refuerzo horizontal ←': ['reason.chainH', '←'], 'Refuerzo horizontal →': ['reason.chainH', '→'],
    'Refuerzo diag desc NW': ['reason.diagDesc', 'NW'], 'Refuerzo diag desc SE': ['reason.diagDesc', 'SE'],
    'Refuerzo diag asc NE': ['reason.diagAsc', 'NE'], 'Refuerzo diag asc SW': ['reason.diagAsc', 'SW']
  };
  const reasonText = (reason) => (REASONS[reason] ? t(REASONS[reason][0], { dir: REASONS[reason][1] }) : reason);
  const GUARDS = { 'línea': 'guard.line', 'acento': 'guard.accent' };
  const guardText = (guard) => (GUARDS[guard] ? t(GUARDS[guard]) : guard);
  // Corrección de antes del voto, escrita con los datos que da core.js.
  function fixText(f) {
    if (!f.info) return f.reason;
    if (f.kind === 'tono') return t('fix.hue', f.info);
    return t(`fix.realign.${f.info.dir === 'h' ? 'row' : 'col'}.${f.info.here ? 'here' : 'there'}`, f.info);
  }
  const BRUSH_TOOLS = new Set(['paint', 'erase', 'protect']);
  const identity = () => ({ x: 0, y: 0, scale: 1, rotation: 0 });
  const isIdentity = (t) => t.x === 0 && t.y === 0 && t.scale === 1 && t.rotation === 0;
  const keyOf = (row, col) => row + ',' + col;

  const state = {
    name: t('file.image'),
    original: null,
    reducedBy: 1,
    source: null,
    transform: identity(),
    draft: null,
    auto: true,
    detection: null,
    // Empujón de la rejilla en medias celdas (-1, 0 o 1 por eje); se vuelve a 0 al detectar.
    nudge: { x: 0, y: 0 },
    // «Más precisión»: cada celda detectada se parte en 4 (el doble de columnas y filas).
    // state.cols y state.rows siguen siendo los de la rejilla detectada o escrita a mano.
    fine: false,
    // Precisión ×4 (experimental): se enciende manteniendo «Precisión» 5 s. Por ahora solo
    // queda marcada; la rejilla ×4 todavía no existe.
    finePlus: false,
    detectError: null,
    reconError: null,
    // Peso del archivo que se abrió y del PNG nativo del resultado, para el antes y después.
    sourceBytes: null,
    resultBytes: null,
    recon: null,
    palette: { ...Core.DEFAULT_PALETTE, predefinedTokens: [], recommendedTokens: [], manualTokens: [], removedByUser: [], offTokens: [], familyLimits: {}, families: [] },
    levels: { ...Core.DEFAULT_LEVELS },
    // Ajustes de color de cada modo de niveles ('image' y 'palette'): niveles, cantidad de
    // colores y límites por familia. Los del modo activo son state.levels,
    // state.palette.compressionAggression y state.palette.familyLimits.
    colorModes: null,
    // Paleta avanzada: niveles y reducción por familia. Apagada, la paleta sale automática y
    // los ajustes se guardan para cuando se vuelva a encender.
    advancedPalette: false,
    // Líneas de la rejilla sobre la imagen (botón junto al ojo). Empiezan apagadas y no se guardan;
    // en el encuadre siempre se ven.
    gridLines: false,
    match: null,
    settings: { ...Core.DEFAULT_SETTINGS },
    overrides: new Map(),
    locked: new Set(),
    grid: [],
    view: 'result',
    // Lo que muestra el ojo ('result' o 'source'). Confianza es otra vista y no lo cambia: al
    // salir de ella se vuelve a lo que tenía el ojo.
    eye: 'result',
    compare: false,
    split: 0.5,
    tool: 'inspect',
    brush: 1,
    exportScale: 8,
    step: STEPS.length - 1,
    selected: null,
    token: null,
    hover: null,
    busy: false
  };

  const view = $('view');
  const ctx = view.getContext('2d');
  const originalCanvas = document.createElement('canvas');
  const sourceCanvas = document.createElement('canvas');
  const layerCanvas = document.createElement('canvas');
  let layerDirty = true;

  // ---- Detección y reconstrucción: en worker.js, o aquí si el navegador no lo permite ----
  const engine = (() => {
    let worker = null;
    let pending = null;
    let seq = 0;
    const runHere = (request) => Core.detectAndReconstruct(PixelForgeGrid, request);
    function spawn() {
      try {
        worker = new Worker(ROOT + 'worker.js');
        worker.onmessage = (event) => {
          if (!pending || event.data.id !== pending.id) return;
          const { resolve } = pending;
          pending = null;
          resolve(event.data);
        };
        worker.onerror = (event) => {
          event.preventDefault();
          worker.terminate();
          worker = false;
          if (!pending) return;
          const { resolve, request } = pending;
          pending = null;
          resolve(runHere(request));
        };
      } catch {
        worker = false;
      }
    }
    return {
      run(request) {
        if (worker === null) spawn();
        if (pending) {
          pending.resolve(null);
          pending = null;
          if (worker) { worker.terminate(); spawn(); }
        }
        if (!worker) return new Promise(resolve => setTimeout(() => resolve(runHere(request)), 40));
        return new Promise(resolve => {
          pending = { id: ++seq, resolve, request };
          worker.postMessage({ id: seq, ...request });
        });
      }
    };
  })();

  let runId = 0;
  async function processSource(detect) {
    const image = state.source;
    const request = { image: { data: image.data, width: image.width, height: image.height } };
    if (detect) {
      state.nudge = { x: 0, y: 0 };
      request.fallback = fallbackGrid();
    } else {
      const d = state.detection, f = fineFactor();
      const fineX = f > 1 ? splitCuts(state.cols, image.width, d && d.cutsX, f) : d && d.cutsX;
      const fineY = f > 1 ? splitCuts(state.rows, image.height, d && d.cutsY, f) : d && d.cutsY;
      Object.assign(request, {
        cols: state.cols * f, rows: state.rows * f,
        cutsX: nudgedCuts(state.cols * f, image.width, fineX, state.nudge.x),
        cutsY: nudgedCuts(state.rows * f, image.height, fineY, state.nudge.y)
      });
    }
    const id = ++runId;
    setBusy(true);
    const result = await engine.run(request);
    if (!result || id !== runId) return;
    // «Trabajando» sigue visible mientras se arman la paleta y el voto, que corren aquí y con
    // rejillas grandes (Precisión ×4) tardan unos segundos.

    if (detect) {
      state.detection = result.detection || null;
      state.detectError = result.detectError || null;
      state.auto = !result.detectError;
      // Con «Más precisión» puesta, la rejilla nueva se vuelve a partir antes de mostrarse.
      if (state.fine && result.recon) {
        Object.assign(state, { cols: result.recon.cols, rows: result.recon.rows });
        if (fineFactor() > 1) return processSource(false);
        state.fine = false;
      }
    }
    state.reconError = result.reconError || null;
    if (!result.recon) {
      state.recon = null;
      state.grid = [];
      if (detect) Object.assign(state, request.fallback);
      setBusy(false);
      refresh();
      return;
    }
    const r = result.recon;
    if (!state.recon || state.recon.cols !== r.cols || state.recon.rows !== r.rows) {
      state.overrides.clear();
      state.locked.clear();
      state.selected = null;
    }
    const f = detect ? 1 : fineFactor();
    state.cols = Math.round(r.cols / f);
    state.rows = Math.round(r.rows / f);
    state.recon = { ...r, raw: Core.cellColors(r.rgba) };
    regeneratePalette();
    revote();
    setBusy(false);
    refresh();
  }

  // Cortes de la rejilla movidos media celda (s = -1 o 1). Los bordes de la imagen no se mueven:
  // la primera o la última celda absorbe la media celda que sobra o que falta.
  function nudgedCuts(n, limit, cuts, s) {
    const valid = cuts && cuts.length === n + 1;
    if (!s) return valid ? cuts : null;
    const base = valid ? cuts : Array.from({ length: n + 1 }, (_, k) => k * limit / n);
    const half = s * limit / n / 2;
    const out = base.map((v, k) => (k === 0 ? 0 : k === n ? limit : Math.round(v + half)));
    for (let k = 1; k <= n; k++) out[k] = Math.max(out[k], out[k - 1] + 1);
    for (let k = n - 1; k >= 1; k--) out[k] = Math.min(out[k], out[k + 1] - 1);
    return out;
  }

  // Cuántas partes por eje lleva cada celda: 4 con Precisión ×4, 2 con «Precisión», 1 sin ella.
  // Cada celda partida debe tener al menos un pixel; si ×4 no cabe se queda en 2.
  function fineFactor() {
    const src = state.source;
    const fits = (f) => state.cols * f <= src.width && state.rows * f <= src.height;
    if (!state.fine || !src) return 1;
    if (state.finePlus && fits(4)) return 4;
    return fits(2) ? 2 : 1;
  }

  // Cortes de la rejilla partidos en f partes iguales: f - 1 cortes nuevos dentro de cada celda.
  function splitCuts(n, limit, cuts, f) {
    const base = cuts && cuts.length === n + 1 ? cuts : Array.from({ length: n + 1 }, (_, k) => Math.round(k * limit / n));
    const out = [];
    for (let k = 0; k < n; k++) for (let j = 0; j < f; j++) out.push(Math.round(base[k] + (base[k + 1] - base[k]) * j / f));
    out.push(base[n]);
    for (let k = 1; k < out.length; k++) out[k] = Math.max(out[k], out[k - 1] + 1);
    for (let k = out.length - 2; k >= 1; k--) out[k] = Math.min(out[k], out[k + 1] - 1);
    return out;
  }

  function nudge(dx, dy) {
    if (!state.source || state.busy) return;
    const x = Math.max(-1, Math.min(1, state.nudge.x + dx)), y = Math.max(-1, Math.min(1, state.nudge.y + dy));
    if (x === state.nudge.x && y === state.nudge.y) return;
    state.nudge = { x, y };
    processSource(false);
  }

  function fallbackGrid() {
    if (state.recon) return { cols: state.cols, rows: state.rows };
    const { width, height } = state.source;
    const cols = Math.min(width, width >= height ? 32 : Math.max(1, Math.round(32 * width / height)));
    return { cols, rows: Math.min(height, Math.max(1, Math.round(cols * height / width))) };
  }

  // Paleta: niveles sobre los colores de las celdas (modo imagen) o sobre los tokens (modo
  // paleta), paleta automática, fusión de iguales y reducción por familia.
  function regeneratePalette() {
    const advanced = state.advancedPalette;
    const onImage = advanced && state.levels.target === 'image';
    state.recon.colors = onImage ? state.recon.raw.map(c => Core.applyLevels(c, state.levels)) : state.recon.raw;
    // Los pixeles de la imagen, para corregir el SelfToken antes del voto (ver voteGrid).
    const { data, width, height } = state.source;
    state.recon.pixels = { data, width, height, cutsX: state.recon.cutsX, cutsY: state.recon.cutsY, levels: onImage ? { ...state.levels } : null };
    const { predefinedTokens, recommendedTokens } = Core.paletteFromColors(state.recon.colors, state.palette);
    const refined = Core.refinePalette(recommendedTokens, { levels: advanced && !onImage ? state.levels : null, familyLimits: advanced ? state.palette.familyLimits : {} });
    Object.assign(state.palette, { predefinedTokens, recommendedTokens: refined.tokens, families: refined.families });
    state.match = refined.match;
    if (!tokenById(state.token)) state.token = null;
    if (state.hover && !tokenById(state.hover)) state.hover = null;
  }

  const fixCache = {};
  function revote() {
    const { cols, rows, colors } = state.recon;
    state.grid = Core.voteGrid(colors, rows, cols, {
      overrides: state.overrides,
      tokens: state.palette.recommendedTokens,
      settings: state.settings,
      locked: state.locked,
      match: state.match,
      pixels: state.recon.pixels,
      fixCache
    });
    if (!state.token) state.token = mostUsedToken();
    layerDirty = true;
    measureResult();
  }

  // Peso del PNG de un pixel por celda (el que se exporta), medido poco después del último cambio.
  let measureTimer = 0;
  function measureResult() {
    clearTimeout(measureTimer);
    measureTimer = setTimeout(() => {
      if (!state.recon) return;
      artPng(1).then(blob => {
        if (!blob || !state.recon) return;
        state.resultBytes = blob.size;
        refreshStatus();
        refreshChrome();
      });
    }, 200);
  }
  function formatBytes(n) {
    const num = (v) => v.toLocaleString(locale(), { maximumFractionDigits: 1 });
    return n < 1024 ? n + ' B' : n < 1048576 ? num(n / 1024) + ' KB' : num(n / 1048576) + ' MB';
  }
  // «4,1 KB (−99,8 %)»: el peso del PNG y cuánto baja frente al archivo abierto, o nada
  // mientras falte alguno de los dos pesos.
  function sizeText() {
    const { sourceBytes: a, resultBytes: b } = state;
    if (!a || !b) return '';
    const change = new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(b / a - 1);
    return `${formatBytes(b)} (${change})`;
  }

  async function loadDemo(name) {
    showStatus(escapeHtml(t('busy')));
    try {
      const response = await fetch(`${ROOT}demo/${name}.png`);
      if (!response.ok) throw new Error(String(response.status));
      await loadBlob(await response.blob(), 'demo-' + name);
    } catch {
      showStatus(`<span class="bad">${escapeHtml(t('status.readError'))}</span>`);
    }
  }

  const tokenById = (id) => state.palette.recommendedTokens.find(t => t.id === id) || null;
  const tokenRgb = (id) => Core.hexToRgb(tokenById(id)?.hex || '#ff00ff');
  const pixelAt = (row, col) => state.grid[row * state.recon.cols + col] || null;

  function tokenUsage() {
    const usage = new Map();
    state.grid.forEach(p => usage.set(p.finalToken, (usage.get(p.finalToken) || 0) + 1));
    return usage;
  }

  function mostUsedToken() {
    let best = null;
    let max = 0;
    tokenUsage().forEach((n, id) => { if (n > max) { max = n; best = id; } });
    return best;
  }

  // ---- Carga de imágenes ----
  async function loadBlob(blob, name) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      showStatus(`<span class="bad">${escapeHtml(t('status.readError'))}</span>`);
      return;
    }
    const c = document.createElement('canvas');
    c.width = bitmap.width;
    c.height = bitmap.height;
    c.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close?.();
    state.sourceBytes = blob.size;
    setImage(c, name || blob.name || t('file.image'));
  }

  // El detector acepta hasta 4 MP (grid.js). Una imagen mayor se reduce por el menor factor
  // entero que la deja dentro, con la media de cada bloque de k × k ponderada por alfa: las
  // celdas de pixel art siguen enteras si miden k px o más.
  const MAX_PIXELS = 4000000;
  function reduceToLimit(imageData) {
    const { width, height, data } = imageData;
    let k = 1;
    while (Math.ceil(width / k) * Math.ceil(height / k) > MAX_PIXELS) k++;
    if (k === 1) return { image: imageData, k };
    const w = Math.ceil(width / k), h = Math.ceil(height / k);
    const out = new ImageData(w, h);
    const acc = new Float64Array(w * 5);
    for (let by = 0; by < h; by++) {
      acc.fill(0);
      for (let y = by * k; y < Math.min(height, by * k + k); y++) {
        for (let x = 0; x < width; x++) {
          const p = (y * width + x) * 4, o = Math.floor(x / k) * 5, a = data[p + 3];
          acc[o] += data[p] * a; acc[o + 1] += data[p + 1] * a; acc[o + 2] += data[p + 2] * a; acc[o + 3] += a; acc[o + 4]++;
        }
      }
      for (let bx = 0; bx < w; bx++) {
        const o = bx * 5, q = (by * w + bx) * 4, a = acc[o + 3];
        if (a > 0) { out.data[q] = acc[o] / a; out.data[q + 1] = acc[o + 1] / a; out.data[q + 2] = acc[o + 2] / a; }
        out.data[q + 3] = a / acc[o + 4];
      }
    }
    return { image: out, k };
  }

  function setImage(canvas, name) {
    state.name = name.replace(/\.[a-z0-9]+$/i, '') || t('file.image');
    const reduced = reduceToLimit(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height));
    state.original = reduced.image;
    state.reducedBy = reduced.k;
    copyToCanvas(originalCanvas, state.original);
    state.transform = identity();
    state.draft = null;
    state.fine = false;
    state.finePlus = false;
    lastNote = '';
    state.recon = null;
    state.resultBytes = null;
    resetZoom();
    state.grid = [];
    state.detection = null;
    state.overrides.clear();
    state.locked.clear();
    state.selected = null;
    state.palette.manualTokens = [];
    state.palette.removedByUser = [];
    state.palette.offTokens = [];
    // Niveles, cantidad de colores y límites por familia dependen de la imagen: vuelven a los
    // de fábrica en los dos modos.
    resetColorModes(state.levels.target);
    state.token = null;
    if (state.tool === 'frame') {
      view.removeEventListener('wheel', onWheel);
      state.tool = 'inspect';
    }
    setSource(state.original);
    document.body.classList.remove('is-empty');
    $('empty').hidden = true;
    $('frame').hidden = false;
    refresh();
    processSource(true);
  }

  function setSource(imageData) {
    state.source = imageData;
    copyToCanvas(sourceCanvas, imageData);
  }

  function copyToCanvas(canvas, imageData) {
    canvas.width = imageData.width;
    canvas.height = imageData.height;
    canvas.getContext('2d').putImageData(imageData, 0, 0);
  }

  // ---- Encuadre ----
  // El encuadre mueve la imagen original dentro de su propio marco (ancho × alto). x, y en
  // fracciones del marco, scale y rotation (grados) alrededor del centro de la imagen.
  function applyTransform(c, t, width, height) {
    c.translate(width / 2 + t.x * width, height / 2 + t.y * height);
    c.rotate(t.rotation * Math.PI / 180);
    c.scale(t.scale, t.scale);
    c.translate(-width / 2, -height / 2);
  }

  function transformedSource(t) {
    const { width, height } = state.original;
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const tctx = c.getContext('2d');
    // Sin suavizado solo a escala entera: ampliar ×1,35 por vecino más cercano duplica un
    // pixel de cada tres y el detector ve ese patrón como rejilla.
    tctx.imageSmoothingEnabled = t.rotation !== 0 || !Number.isInteger(t.scale);
    tctx.imageSmoothingQuality = 'high';
    applyTransform(tctx, t, width, height);
    tctx.drawImage(originalCanvas, 0, 0);
    return tctx.getImageData(0, 0, width, height);
  }

  function enterFrame() {
    state.draft = { ...state.transform };
    view.addEventListener('wheel', onWheel, { passive: false });
    syncFrameControls();
  }

  function leaveFrame() {
    view.removeEventListener('wheel', onWheel);
    const draft = state.draft;
    state.draft = null;
    const t = state.transform;
    if (!draft || (draft.x === t.x && draft.y === t.y && draft.scale === t.scale && draft.rotation === t.rotation)) return;
    state.transform = draft;
    setSource(isIdentity(draft) ? state.original : transformedSource(draft));
    processSource(state.auto);
  }

  function zoomAt(clientX, clientY, factor) {
    const d = state.draft;
    const rect = view.getBoundingClientRect();
    const scale = Core.clamp(d.scale * factor, 0.1, 10);
    const f = scale / d.scale;
    const px = (clientX - rect.left) / rect.width - 0.5;
    const py = (clientY - rect.top) / rect.height - 0.5;
    d.x = (1 - f) * px + f * d.x;
    d.y = (1 - f) * py + f * d.y;
    d.scale = scale;
  }

  function onWheel(event) {
    event.preventDefault();
    zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.0015));
    syncFrameControls();
    render();
  }

  const framePointers = new Map();
  let pinch = null;
  function frameDown(event) {
    view.setPointerCapture(event.pointerId);
    framePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    view.classList.add('dragging');
    pinch = null;
  }

  function frameMove(event) {
    const prev = framePointers.get(event.pointerId);
    if (!prev) return;
    const rect = view.getBoundingClientRect();
    const d = state.draft;
    framePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (framePointers.size === 1) {
      d.x += (event.clientX - prev.x) / rect.width;
      d.y += (event.clientY - prev.y) / rect.height;
    } else {
      const [a, b] = [...framePointers.values()];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) {
        d.x += (mid.x - pinch.mid.x) / rect.width;
        d.y += (mid.y - pinch.mid.y) / rect.height;
        if (pinch.dist > 0) zoomAt(mid.x, mid.y, dist / pinch.dist);
      }
      pinch = { mid, dist };
    }
    syncFrameControls();
    render();
  }

  function frameUp(event) {
    framePointers.delete(event.pointerId);
    pinch = null;
    if (!framePointers.size) view.classList.remove('dragging');
  }

  function syncFrameControls() {
    const d = state.draft || state.transform;
    $('rotation').value = String(d.rotation);
    $('rotationOut').textContent = d.rotation.toLocaleString(locale(), { maximumFractionDigits: 1 }) + '°';
    $('zoomOut').textContent = Math.round(d.scale * 100) + ' %';
  }

  // ---- Lienzo ----
  // Proporción cols:rows con pixeles cuadrados; sin resultado, la de la imagen.
  function artSize() {
    if (state.recon) return { cols: state.recon.cols, rows: state.recon.rows };
    if (state.source) return { cols: state.source.width, rows: state.source.height };
    return { cols: 1, rows: 1 };
  }

  function layout() {
    if (!state.source) return;
    const { cols, rows } = artSize();
    const viewport = $('viewport');
    viewport.style.setProperty('--aspect', String(rows / cols));
    const style = getComputedStyle(viewport);
    const availW = viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const availH = viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const s = Math.max(0, Math.min(availW / cols, availH / rows));
    const cssW = Math.max(1, Math.floor(cols * s));
    const cssH = Math.max(1, Math.floor(rows * s));
    const frame = $('frame');
    frame.style.width = cssW + 'px';
    frame.style.height = cssH + 'px';
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
    if (zoom.level > zoomMax()) zoom.level = zoomMax();
    syncZoom();
    render();
  }

  // ---- Zoom de la vista ----
  // El lienzo conserva su tamaño y muestra una parte de la imagen ampliada: el comparador y sus
  // etiquetas siguen en su sitio. Con zoom, cada celda mide un número entero de pixeles de
  // pantalla y se dibuja sin suavizado, para que todas salgan iguales (pixel perfect).
  const zoom = { level: 1, cx: 0.5, cy: 0.5 };
  const ZOOM_STEPS = 1000;
  const zooming = () => zoom.level > 1 && !state.draft;
  function zoomMax() {
    const { cols } = artSize();
    const cell = $('frame').clientWidth / cols;
    return Math.max(4, 48 / Math.max(cell, 0.01));
  }
  // Tamaño de la imagen entera en pixeles del lienzo y la esquina que se ve.
  function viewBox() {
    const W = view.width, H = view.height;
    if (!zooming()) return { VW: W, VH: H, ox: 0, oy: 0 };
    const { cols, rows } = artSize();
    const k = Math.max(Math.ceil(W / cols), Math.round(zoom.level * W / cols));
    const VW = cols * k, VH = rows * k;
    const ox = Math.round(Core.clamp(zoom.cx * VW - W / 2, 0, Math.max(0, VW - W)));
    const oy = Math.round(Core.clamp(zoom.cy * VH - H / 2, 0, Math.max(0, VH - H)));
    return { VW, VH, ox, oy };
  }
  function setZoom(level, anchor) {
    const before = viewBox();
    // El punto bajo el ancla (en pixeles del lienzo) se queda donde está.
    const ax = anchor ? anchor.x : view.width / 2, ay = anchor ? anchor.y : view.height / 2;
    const u = (ax + before.ox) / before.VW, v = (ay + before.oy) / before.VH;
    zoom.level = Core.clamp(level, 1, zoomMax());
    const after = viewBox();
    zoom.cx = after.VW ? (u * after.VW - ax + view.width / 2) / after.VW : 0.5;
    zoom.cy = after.VH ? (v * after.VH - ay + view.height / 2) / after.VH : 0.5;
    syncZoom();
    render();
  }
  function resetZoom() {
    zoom.level = 1;
    zoom.cx = zoom.cy = 0.5;
    syncZoom();
  }
  function syncZoom() {
    const ctl = $('zoomCtl');
    ctl.hidden = !state.source || Boolean(state.draft);
    if (ctl.hidden) return;
    const max = zoomMax();
    const v = zoom.level <= 1 ? 0 : Math.round(Math.log(zoom.level) / Math.log(max) * ZOOM_STEPS);
    $('zoomRange').value = String(v);
    ctl.style.setProperty('--p', (v / ZOOM_STEPS * 100) + '%');
    const { VW } = viewBox();
    $('zoomOut2').textContent = (Math.round(VW / view.width * 10) / 10).toLocaleString(locale()) + '×';
    view.classList.toggle('zoomed', zooming());
  }

  function paintLayer() {
    if (!layerDirty || !state.recon) return;
    layerDirty = false;
    const { cols, rows, rgba } = state.recon;
    layerCanvas.width = cols;
    layerCanvas.height = rows;
    const img = new ImageData(cols, rows);
    const step = STEPS[state.step][0];
    state.grid.forEach((p, i) => {
      let rgb;
      if (state.view === 'confidence') {
        rgb = heat(p.confidence);
      } else if (step === 'average') {
        rgb = p.colorPromedioPixel;
      } else {
        rgb = tokenRgb(p.results[step].token);
      }
      const o = i * 4;
      img.data[o] = rgb.r; img.data[o + 1] = rgb.g; img.data[o + 2] = rgb.b;
      img.data[o + 3] = state.view === 'confidence' ? 255 : rgba[o + 3];
    });
    layerCanvas.getContext('2d').putImageData(img, 0, 0);
  }

  // Confianza de 0 (rojo) a 100 (verde).
  function heat(confidence) {
    const h = confidence * 1.2 / 360, s = 0.62, l = 0.46;
    const q = l + s - l * s, p = 2 * l - q;
    const f = (t) => {
      t = Core.mod(t, 1);
      const v = t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
      return Math.round(v * 255);
    };
    return { r: f(h + 1 / 3), g: f(h), b: f(h - 1 / 3) };
  }

  function drawSource(W, H) {
    ctx.imageSmoothingEnabled = W < state.source.width;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, 0, W, H);
  }

  function render() {
    if (!state.source) return;
    const W = view.width, H = view.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const { cols, rows } = artSize();
    const { VW, VH, ox, oy } = viewBox();

    if (state.draft) {
      const { width, height } = state.original;
      ctx.save();
      ctx.scale(W / width, H / height);
      ctx.imageSmoothingEnabled = state.draft.rotation !== 0 || W < width * state.draft.scale;
      ctx.imageSmoothingQuality = 'high';
      applyTransform(ctx, state.draft, width, height);
      ctx.drawImage(originalCanvas, 0, 0);
      ctx.restore();
      if (state.recon) drawGridLines(W, H, cols, rows, false);
      return;
    }

    ctx.setTransform(1, 0, 0, 1, -ox, -oy);
    const showResult = state.recon && (state.view !== 'source' || state.compare);
    if (showResult) {
      paintLayer();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(layerCanvas, 0, 0, VW, VH);
      drawMarks(VW, VH, cols, rows);
      // Sobre el resultado las celdas son parejas: la rejilla va sin los cortes de la fuente.
      if (state.gridLines && !state.compare) drawGridLines(VW, VH, cols, rows, false);
    } else {
      drawSource(VW, VH);
      if (state.recon && state.gridLines) drawGridLines(VW, VH, cols, rows, true);
    }

    if (state.compare && state.recon) {
      // El divisor está en la pantalla: a su izquierda, el original de la misma zona.
      const x = Math.round(state.split * W);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      ctx.rect(0, 0, x, H);
      ctx.clip();
      ctx.clearRect(0, 0, x, H);
      ctx.setTransform(1, 0, 0, 1, -ox, -oy);
      drawSource(VW, VH);
      ctx.restore();
    }
    drawSelection(VW, VH, cols, rows);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // Líneas del grid sobre el original: los cortes reales si la rejilla está deformada.
  function drawGridLines(W, H, cols, rows, useCuts) {
    if (W / cols < 6 * (window.devicePixelRatio || 1)) return;
    const { width, height } = state.source;
    const cutsX = useCuts && state.recon.cutsX;
    const cutsY = useCuts && state.recon.cutsY;
    ctx.save();
    // En «diferencia» la línea invierte lo que tiene debajo: se ve igual sobre claros y oscuros.
    // Blanca y translúcida se perdía sobre los colores claros y parecía que faltaban filas.
    ctx.globalCompositeOperation = 'difference';
    ctx.strokeStyle = 'rgba(255, 255, 255, .45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= cols; i++) {
      const x = Math.round((cutsX ? cutsX[i] / width : i / cols) * W) + 0.5;
      ctx.moveTo(x, 0); ctx.lineTo(x, H);
    }
    for (let j = 0; j <= rows; j++) {
      const y = Math.round((cutsY ? cutsY[j] / height : j / rows) * H) + 0.5;
      ctx.moveTo(0, y); ctx.lineTo(W, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  const cellRect = (row, col, W, H, cols, rows) => {
    const x0 = Math.round(col * W / cols), y0 = Math.round(row * H / rows);
    return [x0, y0, Math.round((col + 1) * W / cols) - x0, Math.round((row + 1) * H / rows) - y0];
  };

  // Retoques (punto arriba a la derecha), protección (barra abajo) y color resaltado.
  function drawMarks(W, H, cols, rows) {
    const cell = W / cols;
    const marks = cell >= 10 * (window.devicePixelRatio || 1);
    if (!state.hover && !marks) return;
    for (const p of state.grid) {
      const [x, y, w, h] = cellRect(p.row, p.col, W, H, cols, rows);
      if (state.hover && p.finalToken !== state.hover) {
        ctx.fillStyle = 'rgba(15, 16, 18, .72)';
        ctx.fillRect(x, y, w, h);
      }
      if (!marks) continue;
      const k = keyOf(p.row, p.col);
      const m = Math.max(2, Math.round(cell * 0.18));
      if (state.locked.has(k)) {
        ctx.fillStyle = 'rgba(15, 16, 18, .7)';
        ctx.fillRect(x + 1, y + h - m - 1, w - 2, m);
      } else if (p.overrideColorPixel) {
        ctx.fillStyle = 'rgba(255, 255, 255, .8)';
        ctx.fillRect(x + w - m - 1, y + 1, m, m);
        ctx.fillStyle = 'rgba(15, 16, 18, .8)';
        ctx.fillRect(x + w - m, y + 2, m - 2, m - 2);
      }
    }
  }

  // Celda seleccionada: al elegirla aparece un contorno tornasol que se borra en el sentido de las
  // manecillas del reloj. Después, cada 3 s se alternan dos efectos: un reflejo tornasol que cruza el
  // área en diagonal (como una carta holográfica) y un trazo tornasol que recorre el contorno. Cada
  // uno se repite cada 6 s. No oscurece nada alrededor; una línea de 1 px en color invertido marca
  // siempre la celda. Con movimiento reducido el contorno se queda fijo.
  const SEL = { hold: 350, erase: 600, start: 2000, every: 3000, sweep: 700, lap: 900 };
  const HOLO = ['#ff7ad9', '#c58bff', '#6ef3ff', '#9dffcf', '#fff3a0', '#ff7ad9'];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let selStart = 0, selFrame = 0, selTimer = 0;
  const ease = (k) => 1 - (1 - k) ** 3;
  const easeInOut = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2);

  // Fase de la animación: el tramo visible del contorno [desde, hasta] como fracción del perímetro
  // (null si no se ve) y el avance del reflejo sobre el área (null si no pasa).
  function selectionPhase(now) {
    if (reduceMotion.matches) return { trace: [0, 1], sweep: null };
    const t = now - selStart;
    if (t < SEL.hold + SEL.erase) {
      return { trace: [t < SEL.hold ? 0 : ease((t - SEL.hold) / SEL.erase), 1], sweep: null };
    }
    const s = t - SEL.start;
    if (s < 0) return { trace: null, sweep: null };
    const k = s % SEL.every;
    if (Math.floor(s / SEL.every) % 2 === 0) return { trace: null, sweep: k < SEL.sweep ? k / SEL.sweep : null };
    if (k >= SEL.lap) return { trace: null, sweep: null };
    // El trazo crece desde la esquina de arriba a la izquierda y se borra detrás de sí, siempre en sentido horario.
    const q = easeInOut(k / SEL.lap) * 1.5;
    return { trace: [Math.max(0, q - 0.5), Math.min(1, q)], sweep: null };
  }

  // Solo se repinta mientras algo se mueve; entre efectos, un temporizador espera al siguiente.
  function animateSelection() {
    cancelAnimationFrame(selFrame);
    clearTimeout(selTimer);
    if (!state.selected || reduceMotion.matches) return;
    const now = performance.now(), ph = selectionPhase(now);
    if (ph.trace || ph.sweep !== null) {
      selFrame = requestAnimationFrame(() => { render(); animateSelection(); });
      return;
    }
    const s = now - selStart - SEL.start;
    const wait = s < 0 ? -s : SEL.every - (s % SEL.every);
    selTimer = setTimeout(() => { render(); animateSelection(); }, wait);
  }

  // Traza el tramo [a, b] del perímetro de un rectángulo, empezando en la esquina de arriba a la
  // izquierda y en sentido horario.
  function perimeterPath(x, y, w, h, a, b) {
    const P = 2 * (w + h);
    const pt = (d) => (d <= w ? [x + d, y] : d <= w + h ? [x + w, y + d - w]
      : d <= 2 * w + h ? [x + w - (d - w - h), y + h] : [x, y + h - (d - 2 * w - h)]);
    const corners = [w, w + h, 2 * w + h];
    ctx.beginPath();
    ctx.moveTo(...pt(a * P));
    for (const c of corners) if (c > a * P && c < b * P) ctx.lineTo(...pt(c));
    ctx.lineTo(...pt(b * P));
    if (a === 0 && b === 1) ctx.closePath();
  }

  function drawSelection(W, H, cols, rows) {
    if (!state.selected || !state.recon) return;
    const [row, col] = state.selected.split(',').map(Number);
    const [x, y, w, h] = cellRect(row, col, W, H, cols, rows);
    const ph = selectionPhase(performance.now());
    ctx.save();
    // Guía fija: una línea de 1 px justo por fuera de la celda que invierte el color de lo que tiene
    // debajo (sobre amarillo se ve azul, sobre negro se ve blanco). Solo orienta; no tapa nada.
    ctx.globalCompositeOperation = 'difference';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(x) - 0.5, Math.round(y) - 0.5, Math.round(w) + 1, Math.round(h) + 1);
    ctx.restore();
    if (!ph.trace && ph.sweep === null) return;
    // Con celdas diminutas el efecto se pinta en un mínimo de 8 px para que se alcance a ver.
    const min = 8 * (window.devicePixelRatio || 1);
    const rw = Math.max(w, min), rh = Math.max(h, min), rx = x - (rw - w) / 2, ry = y - (rh - h) / 2;
    ctx.save();
    if (ph.sweep !== null) {
      ctx.beginPath();
      ctx.rect(rx, ry, rw, rh);
      ctx.clip();
      // Una franja diagonal que entra por la esquina de arriba a la izquierda y sale por la de abajo.
      const k = easeInOut(ph.sweep);
      const d = rw + rh, c = -0.6 * d + k * 1.7 * d;
      const g = ctx.createLinearGradient(rx + c - d * 0.55, ry + c - d * 0.55, rx + c + d * 0.55, ry + c + d * 0.55);
      HOLO.forEach((color, i) => g.addColorStop(0.15 + i * 0.14, color));
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      const fade = Math.sin(Math.PI * ph.sweep);
      ctx.globalAlpha = 0.6 * fade;
      ctx.fillStyle = g;
      ctx.fillRect(rx, ry, rw, rh);
      // El destello: una línea blanca fina en el centro de la franja.
      const s = ctx.createLinearGradient(rx + c - d * 0.08, ry + c - d * 0.08, rx + c + d * 0.08, ry + c + d * 0.08);
      s.addColorStop(0, 'rgba(255,255,255,0)');
      s.addColorStop(0.5, 'rgba(255,255,255,.95)');
      s.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = fade;
      ctx.fillStyle = s;
      ctx.fillRect(rx, ry, rw, rh);
    }
    if (ph.trace) {
      // Contorno fino en tornasol: los colores giran alrededor de la celda.
      const [a, b] = ph.trace;
      const lw = Math.max(2, Math.round(W / cols / 12));
      const ox = rx - lw / 2, oy = ry - lw / 2, ow = rw + lw, oh = rh + lw;
      // Al empezar y terminar el tramo mide casi nada: sin esto quedaría un puntito suelto.
      ctx.globalAlpha = Math.min(1, ((b - a) * 2 * (ow + oh)) / (lw * 3));
      const g = ctx.createConicGradient(-0.75 * Math.PI, ox + ow / 2, oy + oh / 2);
      HOLO.forEach((color, i) => g.addColorStop(i / (HOLO.length - 1), color));
      ctx.lineJoin = 'round';
      ctx.lineCap = a === 0 && b === 1 ? 'butt' : 'round';
      perimeterPath(ox, oy, ow, oh, a, b);
      ctx.lineWidth = lw;
      ctx.strokeStyle = g;
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---- Edición sobre el lienzo ----
  function cellFromEvent(event) {
    const rect = view.getBoundingClientRect();
    const { cols, rows } = state.recon;
    const { VW, VH, ox, oy } = viewBox();
    const x = (event.clientX - rect.left) / rect.width * view.width + ox;
    const y = (event.clientY - rect.top) / rect.height * view.height + oy;
    const col = Core.clamp(Math.floor(x / VW * cols), 0, cols - 1);
    const row = Core.clamp(Math.floor(y / VH * rows), 0, rows - 1);
    return { row, col };
  }

  // Celdas bajo el pincel: un disco de diámetro `brush` centrado en la celda.
  function brushCells(row, col) {
    const r = (state.brush - 1) / 2;
    const reach = Math.ceil(r);
    const keys = [];
    for (let dr = -reach; dr <= reach; dr++) {
      for (let dc = -reach; dc <= reach; dc++) {
        const y = row + dr, x = col + dc;
        if (y < 0 || x < 0 || y >= state.recon.rows || x >= state.recon.cols || dr * dr + dc * dc > r * r + r) continue;
        keys.push(keyOf(y, x));
      }
    }
    return keys;
  }

  // Celdas de la recta entre dos celdas, para que un trazo rápido no deje huecos.
  function lineCells(from, to) {
    const n = Math.max(Math.abs(to.row - from.row), Math.abs(to.col - from.col));
    const cells = [];
    for (let i = 1; i <= n; i++) {
      cells.push({ row: Math.round(from.row + (to.row - from.row) * i / n), col: Math.round(from.col + (to.col - from.col) * i / n) });
    }
    return n ? cells : [to];
  }

  let stroke = null;
  function strokeAt(event) {
    const cell = cellFromEvent(event);
    const key = keyOf(cell.row, cell.col);
    if (stroke.last && keyOf(stroke.last.row, stroke.last.col) === key) return;
    const path = stroke.last ? lineCells(stroke.last, cell) : [cell];
    stroke.last = cell;
    const keys = [...new Set(path.flatMap(c => brushCells(c.row, c.col)))];
    if (state.tool === 'paint') {
      const token = tokenById(state.token);
      if (!token) return;
      keys.forEach(k => state.overrides.set(k, token.hex));
    } else if (state.tool === 'erase') {
      keys.forEach(k => { state.overrides.delete(k); state.locked.delete(k); });
    } else {
      // Proteger fija el color que se ve: el final pasa a ser el override y la celda sale del voto.
      keys.forEach(k => {
        if (state.locked.has(k)) return;
        const [r, c] = k.split(',').map(Number);
        state.overrides.set(k, state.overrides.get(k) || tokenById(pixelAt(r, c).finalToken).hex);
        state.locked.add(k);
      });
    }
    scheduleRevote();
  }

  let revoteFrame = 0;
  function scheduleRevote() {
    if (revoteFrame) return;
    revoteFrame = requestAnimationFrame(() => {
      revoteFrame = 0;
      revote();
      refresh();
    });
  }

  function selectCell(event) {
    const { row, col } = cellFromEvent(event);
    const key = keyOf(row, col);
    state.selected = state.selected === key ? null : key;
    selStart = performance.now();
    refreshCell();
    render();
    animateSelection();
  }

  // ---- Panel ----
  function showStatus(html) {
    $('status').innerHTML = html;
    // Sin imagen la barra de la imagen no se ve: un error de lectura sale en la pantalla de inicio.
    const empty = !state.source && /class="bad"/.test(html);
    $('emptyNote').innerHTML = empty ? html : '';
    $('emptyNote').hidden = !empty;
  }

  function refreshStatus() {
    if (state.busy) return showStatus(escapeHtml(t('busy')));
    if (!state.source) return showStatus('');
    if (!state.recon) return showStatus(`<span class="bad">${escapeHtml(t('status.noResult'))}</span>`);
    // Solo lo que se está viendo: con el ojo tachado, el original; si no, el pixel. Su tamaño en
    // pixeles y su peso; el pixel, además, cuánto baja frente al original.
    const { sourceBytes: a, resultBytes: b } = state;
    const part = (label, w, h, bytes) => `<b>${escapeHtml(t(label))}</b> ${w} × ${h} px${bytes ? ' · ' + formatBytes(bytes) : ''}`;
    if (state.view === 'source' && !state.compare) showStatus(part('view.source', state.source.width, state.source.height, a));
    else {
      const change = a && b ? new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(b / a - 1) : '';
      showStatus(part('view.pixel', state.recon.cols, state.recon.rows, b) + (change ? ` <span class="good">${change}</span>` : ''));
    }
    $('status').title = state.detection
      ? t('status.detected', { cols: state.detection.cols, rows: state.detection.rows, stepX: state.detection.stepX.toFixed(2), stepY: state.detection.stepY.toFixed(2), confidence: state.detection.confidence.toFixed(2) })
      : '';
  }

  let lastNote = '';
  function refreshGrid() {
    const cols = state.cols, rows = state.rows;
    if (document.activeElement !== $('colsInput')) $('colsInput').value = cols || '';
    if (document.activeElement !== $('rowsInput')) $('rowsInput').value = rows || '';
    const note = $('gridNote');
    let text = '';
    let bad = false;
    if (state.reconError) { text = t('grid.error', { error: state.reconError }); bad = true; }
    else if (state.detectError) { text = t('grid.notDetected'); bad = true; }
    else if (state.auto && state.detection && state.detection.confidence < 0.5) text = t('grid.lowConfidence');
    else if (state.reducedBy > 1) text = t('grid.reduced', { n: state.reducedBy });
    note.textContent = text;
    note.title = state.detectError || '';
    note.classList.toggle('bad', bad);
    note.hidden = !text;
    // En pantalla ancha el aviso lo da la mascota, una vez por imagen y aviso; en móvil queda en el panel.
    if (text && text !== lastNote) showTip(text, bad ? 'bad' : 'warn');
    lastNote = text;
    // Joystick: cada flecha se apaga cuando la rejilla ya está media celda hacia ese lado.
    const { x, y } = state.nudge;
    const can = { '-1,0': x > -1, '1,0': x < 1, '0,-1': y > -1, '0,1': y < 1 };
    document.querySelectorAll('[data-nudge]').forEach(b => { b.disabled = state.busy || !state.recon || !can[b.dataset.nudge]; });
    $('nudgeReset').disabled = state.busy || (!x && !y);
    // El punto del centro se corre hacia donde se movió la rejilla.
    $('nudgeReset').style.setProperty('--nx', x);
    $('nudgeReset').style.setProperty('--ny', y);
    // El encabezado muestra el tamaño que sale; cada subdivisión solo si cada celda partida cabe.
    $('gridSummary').textContent = state.recon ? `${state.recon.cols} × ${state.recon.rows}` : '';
    const fits = (f) => !!state.source && state.cols * f <= state.source.width && state.rows * f <= state.source.height;
    const f = fineFactor();
    $('fine2').setAttribute('aria-pressed', String(f === 2));
    $('fine4').setAttribute('aria-pressed', String(f === 4));
    $('fine2').disabled = state.busy || !state.recon || !fits(2);
    $('fine4').disabled = state.busy || !state.recon || !fits(4);
  }

  const hslText = (hsl) => `H ${Math.round(hsl.h)} · S ${Math.round(hsl.s)} · L ${Math.round(hsl.l)}`;

  function swatchButton(token, usage) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (usage.has(token.id) ? '' : ' unused');
    b.style.background = token.hex;
    b.dataset.token = token.id;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(token.id === state.token));
    const n = usage.get(token.id) || 0;
    const joined = token.members && token.members.length > 1 ? ' · ' + t('swatch.joined', { n: token.members.length }) : '';
    b.title = `${token.id} · ${token.hex.toUpperCase()} · ${hslText(token.hsl)} · ${t(n === 1 ? 'swatch.cells.one' : 'swatch.cells.other', { n })}${joined}`;
    b.setAttribute('aria-label', b.title);
    return b;
  }

  // Color apagado con clic derecho: sigue en su sitio, tachado, y otro clic derecho lo enciende.
  function offSwatch(off) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch off';
    b.style.background = off.hex;
    b.dataset.off = off.id;
    b.title = `${off.id} · ${off.hex.toUpperCase()} · ${t('swatch.off')}`;
    b.setAttribute('aria-label', b.title);
    return b;
  }
  const familyOrder = (key) => Core.FAMILIES.findIndex(([k]) => k === key);
  const paletteSwatch = (token, usage) => (token.off ? offSwatch(token) : swatchButton(token, usage));

  // Paleta simple: una sola cuadrícula, los neutros por luz y luego los tonos por matiz.
  function sortedTokens() {
    const low = (t) => Core.hslChroma(t.hsl) < 8;
    return [...state.palette.recommendedTokens, ...state.palette.offTokens].sort((a, b) =>
      (low(b) - low(a)) || (low(a) ? a.hsl.l - b.hsl.l : a.hsl.h - b.hsl.h || a.hsl.l - b.hsl.l));
  }

  // Paleta avanzada: una tira por familia con su nombre, cuántos colores quedan y un slider que
  // solo reduce (su máximo es lo que dio la paleta automática). Las filas se reutilizan para no
  // cortar el arrastre de un slider mientras se repinta.
  function refreshPalette() {
    const usage = tokenUsage();
    const box = $('swatches');
    box.className = state.advancedPalette ? 'families' : 'swatches';
    const rows = new Map([...box.children].filter(row => row.dataset.family).map(row => [row.dataset.family, row]));
    const order = [];
    if (!state.advancedPalette) order.push(...sortedTokens().map(t => paletteSwatch(t, usage)));
    // Una familia con todos sus colores apagados sigue con su fila, para poder encenderlos.
    else for (const fam of [...state.palette.families, ...[...new Set(state.palette.offTokens.map(o => o.family))]
      .filter(key => !state.palette.families.some(f => f.key === key)).map(key => ({ key, available: 0, count: 0 }))]
      .sort((a, b) => familyOrder(a.key) - familyOrder(b.key))) {
      let row = rows.get(fam.key);
      if (!row) {
        row = document.createElement('div');
        row.className = 'family';
        row.dataset.family = fam.key;
        row.innerHTML = '<div class="family-head"><span class="name"></span><output></output><input type="range" min="1" step="1" /></div><div class="swatches"></div>';
      }
      const tokens = [...state.palette.recommendedTokens, ...state.palette.offTokens].filter(t => t.family === fam.key).sort((a, b) => a.hsl.l - b.hsl.l);
      row.querySelector('.name').textContent = t('family.' + fam.key);
      row.querySelector('output').textContent = String(tokens.filter(t => !t.off).length);
      const slider = row.querySelector('input');
      slider.max = String(fam.available);
      slider.value = String(fam.count);
      slider.hidden = fam.available < 2;
      slider.setAttribute('aria-label', t('family.slider', { family: t('family.' + fam.key) }));
      row.querySelector('.swatches').replaceChildren(...tokens.map(t => paletteSwatch(t, usage)));
      order.push(row);
    }
    box.replaceChildren(...order);
    $('colorCount').textContent = String(state.palette.recommendedTokens.length);
    $('amount').value = String(100 - state.palette.compressionAggression);
    const ink = tokenById(state.token);
    $('ink').style.background = ink ? ink.hex : 'transparent';
  }

  function refreshLevels() {
    const { black, white, target } = state.levels;
    $('levelBlack').value = String(black);
    $('levelWhite').value = String(white);
    $('levelBlackOut').textContent = String(black);
    $('levelWhiteOut').textContent = String(white);
    $('levelsCutBlack').style.width = `calc((100% - 14px) * ${black / 255})`;
    $('levelsCutWhite').style.width = `calc((100% - 14px) * ${(255 - white) / 255})`;
    document.querySelectorAll('#levelsTarget [data-target]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.target === target)));
    $('colorSec').classList.toggle('advanced', state.advancedPalette);
    $('paletteAdvancedBtn').setAttribute('aria-pressed', String(state.advancedPalette));
  }

  // Cada modo de niveles guarda sus propios ajustes: cambiar de modo no borra los del otro.
  // Duran lo que dura la pestaña y vuelven a los de fábrica con cada imagen nueva, porque
  // niveles, cantidad de colores y límites por familia dependen de la imagen.
  const freshColorMode = () => ({ black: Core.DEFAULT_LEVELS.black, white: Core.DEFAULT_LEVELS.white, compression: Core.DEFAULT_PALETTE.compressionAggression, familyLimits: {} });

  function stashColorMode() {
    const m = state.colorModes[state.levels.target];
    Object.assign(m, { black: state.levels.black, white: state.levels.white, compression: state.palette.compressionAggression, familyLimits: state.palette.familyLimits });
  }

  function useColorMode(target) {
    const m = state.colorModes[target];
    state.levels = { black: m.black, white: m.white, target };
    state.palette.compressionAggression = m.compression;
    state.palette.familyLimits = m.familyLimits;
  }

  function resetColorModes(target = 'image') {
    state.colorModes = { image: freshColorMode(), palette: freshColorMode() };
    useColorMode(target);
  }

  function refreshCell() {
    const sec = $('cellSec');
    const p = state.selected && state.recon ? pixelAt(...state.selected.split(',').map(Number)) : null;
    sec.hidden = !p;
    if (!p) return;
    const self = tokenById(p.selfToken);
    const final = tokenById(p.finalToken);
    const key = keyOf(p.row, p.col);
    $('cellPos').textContent = t('cell.pos', { row: p.row + 1, col: p.col + 1 });
    $('cellColor').style.background = Core.rgbToHex(p.colorPromedioPixel);
    $('cellColor').title = 'ColorPromedioPixel ' + Core.rgbToHex(p.colorPromedioPixel).toUpperCase();
    $('cellSelf').style.background = self.hex;
    $('cellSelf').title = 'SelfToken ' + self.id;
    $('cellFinal').style.background = final.hex;
    $('cellFinal').title = 'FinalToken ' + final.id;
    $('cellToken').textContent = `${final.id} · ${hslText(final.hsl)}`;
    $('cellConfBar').style.width = p.confidence + '%';
    $('cellConf').textContent = p.confidence + ' %';

    const flags = [];
    if (state.locked.has(key)) flags.push(t('cell.locked'));
    else if (p.overrideColorPixel) flags.push(t('cell.edited'));
    if (p.results.final.guard) flags.push(t('cell.guard', { guard: guardText(p.results.final.guard) }));
    $('cellFlags').textContent = flags.join(' · ');
    $('cellFlags').hidden = !flags.length;
    $('cellReset').hidden = !p.overrideColorPixel && !state.locked.has(key);

    const source = p.overrideColorPixel ? Core.hexToRgb(p.overrideColorPixel) : p.colorPromedioPixel;
    const candidates = state.palette.recommendedTokens
      .map(token => ({ token, d: Core.tokenDistanceOklab(source, token) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 6);
    $('cellCandidates').replaceChildren(...candidates.map(({ token, d }) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch' + (token.id === p.finalToken ? ' final' : '');
      b.style.background = token.hex;
      b.dataset.token = token.id;
      b.title = t('cell.pin', { token: token.id, distance: d.toFixed(1) });
      b.setAttribute('aria-label', b.title);
      return b;
    }));

    const rows = STEPS.slice(1).map(([k, label]) => {
      const r = p.results[k];
      const tok = tokenById(r.token);
      return `<div class="vote"><span>${escapeHtml(t(label))}</span><i class="mini-chip" style="background:${tok.hex}"></i><span>${r.confidence} %</span><small>${escapeHtml(r.guard ? t('vote.guard', { guard: guardText(r.guard) }) : tok.id)}</small></div>`;
    });
    const reasons = p.results.final.votes.map(v => {
      const tok = tokenById(v.token);
      return `<li><i class="mini-chip" style="display:inline-block;vertical-align:-2px;background:${tok.hex}"></i> ${Math.round(v.weight)}: ${v.reasons.map(r => escapeHtml(reasonText(r.reason)) + ' ' + Math.round(r.weight)).join(', ')}</li>`;
    });
    // Correcciones del SelfToken con los pixeles de la imagen, antes del voto.
    const fixes = (p.selfFixes || []).map(f => {
      const tok = tokenById(f.token);
      return `<li><i class="mini-chip" style="display:inline-block;vertical-align:-2px;background:${tok.hex}"></i> ${escapeHtml(fixText(f))}</li>`;
    });
    $('cellVotes').innerHTML = (fixes.length ? `<ul class="reasons">${fixes.join('')}</ul>` : '') + rows.join('') + `<ul class="reasons">${reasons.join('')}</ul>`;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>'"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch]));
  }

  function refreshAdvanced() {
    document.querySelectorAll('[data-setting]').forEach(input => {
      const v = state.settings[input.dataset.setting];
      if (input.type === 'checkbox') input.checked = v;
      else if (document.activeElement !== input) input.value = String(v);
    });
    $('processStep').value = String(state.step);
    $('processOut').textContent = t(STEPS[state.step][1]);
  }

  function refreshChrome() {
    const ready = Boolean(state.recon) && !state.busy;
    document.body.classList.toggle('no-result', !state.recon);
    $('exportBtn').disabled = !ready;
    // El PNG nativo: su tamaño, su peso y cuánto baja frente al archivo abierto.
    const size = sizeText();
    $('exportSize').textContent = state.recon ? `${state.recon.cols} × ${state.recon.rows}${size ? ' · ' + size : ''}` : '';
    // El ojo: abierto muestra el pixel; tachado, el original. Confianza es aparte.
    const original = state.view === 'source';
    $('eyeBtn').setAttribute('aria-pressed', String(original));
    $('eyeBtn').querySelector('use').setAttribute('href', state.eye === 'source' ? '#i-eye-off' : '#i-eye');
    $('confBtn').setAttribute('aria-pressed', String(state.view === 'confidence'));
    $('linesBtn').setAttribute('aria-pressed', String(state.gridLines));
    $('linesBtn').disabled = state.compare;
    document.querySelectorAll('#toolSeg [data-tool]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.tool === state.tool)));
    document.querySelectorAll('#brushSeg [data-brush]').forEach(b => b.setAttribute('aria-checked', String(Number(b.dataset.brush) === state.brush)));
    document.querySelectorAll('#exportMenu [data-scale]').forEach(b => b.setAttribute('aria-checked', String(Number(b.dataset.scale) === state.exportScale)));
    $('compareBtn').setAttribute('aria-pressed', String(state.compare));
    $('brushOpts').hidden = !BRUSH_TOOLS.has(state.tool);
    $('frameOpts').hidden = state.tool !== 'frame';
    const comparing = state.compare && Boolean(state.recon) && !state.draft;
    $('splitter').hidden = !comparing;
    $('sideLeft').hidden = !comparing;
    $('sideRight').hidden = !comparing;
    const withSize = (label, bytes) => (bytes ? `${label} · ${formatBytes(bytes)}` : label);
    $('sideLeft').textContent = withSize(t('view.source'), state.sourceBytes);
    $('sideRight').textContent = state.view === 'confidence' ? t('view.confidence') : withSize(t('view.result'), state.resultBytes);
    $('splitter').style.left = state.split * 100 + '%';
    $('splitter').setAttribute('aria-valuenow', String(Math.round(state.split * 100)));
    view.classList.toggle('draws', BRUSH_TOOLS.has(state.tool));
    view.classList.toggle('frames', state.tool === 'frame');
    const processing = state.step !== STEPS.length - 1 && state.view === 'result' && !state.draft;
    $('badge').hidden = !processing && !state.draft;
    $('badge').textContent = state.draft ? t('tool.frame') : t('badge.process', { step: t(STEPS[state.step][1]) });
    view.setAttribute('aria-label', t(state.view === 'source' ? 'view.source' : state.view === 'confidence' ? 'view.confidence' : 'view.result'));
    const legend = state.view === 'confidence' && Boolean(state.recon);
    $('confLegend').classList.toggle('open', legend);
    $('confLegend').inert = !legend;
  }

  function refresh() {
    refreshStatus();
    refreshGrid();
    if (state.recon) {
      refreshPalette();
      refreshCell();
    } else {
      $('cellSec').hidden = true;
    }
    refreshLevels();
    refreshAdvanced();
    refreshChrome();
    layout();
  }

  function setBusy(busy) {
    state.busy = busy;
    $('busy').hidden = !busy;
    $('detectBtn').disabled = busy;
    refreshGrid();
    refreshStatus();
    refreshChrome();
  }

  // ---- Exportación ----
  function artCanvas(scale) {
    const { cols, rows, rgba } = state.recon;
    const art = document.createElement('canvas');
    art.width = cols;
    art.height = rows;
    art.getContext('2d').putImageData(new ImageData(Core.artRgba(state.grid, state.palette.recommendedTokens, rgba), cols, rows), 0, 0);
    if (scale === 1) return art;
    const big = document.createElement('canvas');
    big.width = cols * scale;
    big.height = rows * scale;
    const bctx = big.getContext('2d');
    bctx.imageSmoothingEnabled = false;
    bctx.drawImage(art, 0, 0, big.width, big.height);
    return big;
  }

  // Lo exportado dice de dónde salió: el PNG lleva un campo de texto «Software» con la dirección
  // de la app (lo muestran los visores y editores que leen la metadata del PNG).
  const MADE_WITH = 'Pixel Forge - https://pixel.fologan.com';
  const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (bytes) => {
    let c = 0xffffffff;
    for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  function pngText(keyword, text) {
    const body = new TextEncoder().encode(`tEXt${keyword}\0${text}`); // solo ASCII: tEXt es Latin-1
    const chunk = new Uint8Array(body.length + 8);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, body.length - 4);
    chunk.set(body, 4);
    view.setUint32(body.length + 4, crc32(body));
    return chunk;
  }
  async function artPng(scale) {
    const blob = await new Promise(resolve => artCanvas(scale).toBlob(resolve, 'image/png'));
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const afterHeader = 8 + 25; // firma + IHDR, que siempre va primero
    return new Blob([bytes.subarray(0, afterHeader), pngText('Software', MADE_WITH), bytes.subarray(afterHeader)], { type: 'image/png' });
  }

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = filename;
    link.href = url;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const baseName = () => `${state.name}-${state.recon.cols}x${state.recon.rows}`;
  const paletteHex = () => state.palette.recommendedTokens.map(t => t.hex.slice(1).toLowerCase()).join('\n') + '\n';

  function exportAs(kind) {
    if (!state.recon) return;
    if (kind === 'png' || kind === 'png-scaled') {
      const scale = kind === 'png' ? 1 : state.exportScale;
      artPng(scale).then(blob => blob && download(blob, `${baseName()}${scale > 1 ? '-x' + scale : ''}.png`));
    } else if (kind === 'hex') {
      download(new Blob([paletteHex()], { type: 'text/plain' }), `${state.name}-${t('file.palette')}.hex`);
    } else if (kind === 'svg') {
      download(new Blob([svgText()], { type: 'image/svg+xml' }), `${baseName()}.svg`);
    } else if (kind === 'json') {
      download(new Blob([JSON.stringify(modelJson(), null, 2)], { type: 'application/json' }), `${baseName()}.json`);
    }
  }

  // SVG por tramos horizontales del mismo token; las celdas transparentes no se dibujan.
  function svgText() {
    const { cols, rows, rgba } = state.recon;
    const rects = [];
    for (let row = 0; row < rows; row++) {
      let col = 0;
      while (col < cols) {
        const start = col;
        const token = pixelAt(row, col).finalToken;
        const clear = rgba[(row * cols + col) * 4 + 3] < 128;
        while (col < cols && pixelAt(row, col).finalToken === token && (rgba[(row * cols + col) * 4 + 3] < 128) === clear) col++;
        if (!clear) rects.push(`<rect x="${start}" y="${row}" width="${col - start}" height="1" fill="${tokenById(token).hex}"/>`);
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${cols}" height="${rows}" viewBox="0 0 ${cols} ${rows}" shape-rendering="crispEdges">\n<desc>${MADE_WITH}</desc>\n${rects.join('\n')}\n</svg>\n`;
  }

  function modelJson() {
    const { cols, rows } = state.recon;
    return {
      generator: MADE_WITH,
      source: { name: state.name, width: state.original.width, height: state.original.height, reducedBy: state.reducedBy, transform: state.transform },
      grid: { cols, rows, auto: state.auto, detection: state.detection && { ...state.detection, cutsX: undefined, cutsY: undefined } },
      settings: state.settings,
      levels: state.advancedPalette ? state.levels : null,
      palette: state.palette.recommendedTokens.map(({ id, hex, hsl, family, source, members }) => ({ id, hex, hsl, family, source, members: members && members.map(m => m.hex) })),
      pixels: state.grid.map(p => ({
        id: p.id, row: p.row, col: p.col,
        colorPromedioPixel: Core.rgbToHex(p.colorPromedioPixel),
        overrideColorPixel: p.overrideColorPixel,
        protected: state.locked.has(keyOf(p.row, p.col)),
        selfToken: p.selfToken, finalToken: p.finalToken, confidence: p.confidence,
        bonusVertical: p.bonusVertical, bonusHorizontal: p.bonusHorizontal,
        bonusDiagonalDescendente: p.bonusDiagonalDescendente, bonusDiagonalAscendente: p.bonusDiagonalAscendente
      }))
    };
  }

  // ---- Paleta: añadir, quitar, importar ----
  function addManual(hex) {
    hex = hex.toLowerCase();
    if (!state.palette.manualTokens.some(t => t.hex === hex) && !state.palette.recommendedTokens.some(t => t.hex === hex)) {
      state.palette.manualTokens.push(Core.makeToken(hex, 'Manual_' + hex.slice(1).toUpperCase(), 'manual', state.palette.hueGranularity));
    }
    return 'Manual_' + hex.slice(1).toUpperCase();
  }

  function paletteChanged() {
    if (!state.recon) return;
    regeneratePalette();
    revote();
    refresh();
  }

  function removeToken(id) {
    const token = tokenById(id);
    if (!token || state.palette.recommendedTokens.length <= 2) return;
    if (token.source === 'manual') state.palette.manualTokens = state.palette.manualTokens.filter(t => t.id !== id);
    else {
      // El núcleo quita también los colores casi iguales (a menos de 7.5 en HSL): todos se
      // muestran tachados, y encender cualquiera de ellos enciende el grupo.
      const members = (token.members || [token]).map(({ id, hex, hsl }) => ({ id, hex, hsl }));
      state.palette.removedByUser.push(...members);
      const gone = state.palette.recommendedTokens.filter(t => t.source !== 'manual' &&
        (t.id === id || members.some(m => Core.hslDistance(t.hsl, m.hsl) < 7.5)));
      state.palette.offTokens.push(...gone.map(t => ({ id: t.id, hex: t.hex, hsl: t.hsl, family: t.family || Core.colorFamily(t.hex), group: id, members: members.map(m => m.id), off: true })));
    }
    if (state.token === id) state.token = null;
    paletteChanged();
  }

  function restoreToken(id) {
    const off = state.palette.offTokens.find(o => o.id === id);
    if (!off) return;
    state.palette.offTokens = state.palette.offTokens.filter(o => o.group !== off.group);
    state.palette.removedByUser = state.palette.removedByUser.filter(r => !off.members.includes(r.id));
    paletteChanged();
  }

  // ---- Ventana emergente junto a su botón ----
  function placePopover(popover, button) {
    const r = button.getBoundingClientRect();
    const w = popover.offsetWidth;
    const left = Core.clamp(r.right - w, 8, window.innerWidth - w - 8);
    popover.style.left = left + 'px';
    popover.style.top = Math.min(r.bottom + 6, window.innerHeight - popover.offsetHeight - 8) + 'px';
  }

  // ---- Versión e historial: los commits de main se leen de GitHub al abrir la ventana ----
  const REPO_API = 'https://api.github.com/repos/Fologan/pixelforge/commits?sha=main';
  let changelog = null;
  let changelogFailed = false;
  async function loadChangelog() {
    if (changelog) return;
    changelogFailed = false;
    $('logVersion').textContent = t('log.loading');
    try {
      // Con un commit por página, el número de la última página es el total de commits.
      const [first, list] = await Promise.all([fetch(REPO_API + '&per_page=1'), fetch(REPO_API + '&per_page=100')]);
      if (!first.ok || !list.ok) throw new Error(String(list.status));
      const last = /[?&]page=(\d+)>; rel="last"/.exec(first.headers.get('link') || '');
      const commits = await list.json();
      changelog = { commits, total: last ? Number(last[1]) : commits.length };
    } catch {
      changelogFailed = true;
    }
    renderChangelog();
  }
  // El mensaje va en inglés; cada traducción empieza con una línea «[es] Título» y sigue con su
  // descripción. Un idioma que el commit no trae se muestra en inglés.
  function commitText(message) {
    const sections = { en: [] };
    let current = 'en';
    for (const line of message.split('\n')) {
      if (/^Co-Authored-By:/i.test(line)) continue;
      const m = /^\[([a-z]{2})\] (.+)$/.exec(line);
      if (m && I18N.STRINGS[m[1]]) { current = m[1]; sections[current] = [m[2]]; } else sections[current].push(line);
    }
    const [title, ...rest] = sections[lang] || sections.en;
    const body = rest.join('\n').trim().replace(/([^\n])\n(?!\n|- )\s*/g, '$1 '); // une las líneas cortadas a 72 columnas
    return { title, body };
  }
  function renderChangelog() {
    if (changelogFailed) {
      $('logVersion').textContent = t(navigator.onLine ? 'log.error' : 'log.offline');
      return;
    }
    if (!changelog) return;
    const { commits, total } = changelog;
    const date = (c) => new Date(c.commit.committer.date).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
    $('logVersion').textContent = t('log.version', { n: total, sha: commits[0].sha.slice(0, 7), date: date(commits[0]) });
    // Los commits de mantenimiento (con la línea «Changelog: skip») no se listan; los demás
    // conservan su número.
    $('logList').innerHTML = commits.map((c, i) => {
      if (/^Changelog: skip$/m.test(c.commit.message)) return '';
      const { title, body } = commitText(c.commit.message);
      return `<li><span class="when">#${total - i} · ${c.sha.slice(0, 7)} · ${date(c)}</span><span class="title">${escapeHtml(title)}</span>${body ? `<p>${escapeHtml(body)}</p>` : ''}</li>`;
    }).join('');
  }

  // ---- Wordmark de 64 × 8 con una fuente de 5 × 7 ----
  function drawWordmark() {
    const glyphs = {
      P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
      I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
      X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
      E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
      L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
      F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
      O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
      R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
      G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111']
    };
    const wctx = $('wordmark').getContext('2d');
    for (const [dx, dy, color] of [[1, 1, '#2f4a8f'], [0, 0, '#e9e9eb']]) {
      let x = 0;
      for (const ch of 'PIXEL FORGE') {
        if (ch === ' ') { x += 4; continue; }
        glyphs[ch].forEach((line, y) => [...line].forEach((bit, i) => {
          if (bit === '1') { wctx.fillStyle = color; wctx.fillRect(x + i + dx, y + dy, 1, 1); }
        }));
        x += 6;
      }
    }
  }

  // Mascota: una chispa de la forja. La punta de la llama se mece y de vez en cuando parpadea.
  const MASCOT = [
    '......o.....',
    '.....ofo....',
    '.....ofo....',
    '....ofhfo...',
    '...ofhhfo.o.',
    '..ofhhhfoofo',
    '.ofhhyhhffo.',
    '.ofhyyyhhfo.',
    'ofhheyyehhfo',
    'ofhhyyyyhhfo',
    'ofhhhymyhhfo',
    '.ofhhyyhhfo.',
    '..offhhhffo.',
    '...oooooo...'
  ];
  const MASCOT_COLORS = { o: '#d9480f', f: '#ff8a3d', h: '#ffb347', y: '#ffe58a', e: '#2a1a12', m: '#d9480f' };
  function drawMascot(frame, canvas = $('mascot')) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 12, 14);
    const sway = frame % 4 === 1 ? 1 : frame % 4 === 3 ? -1 : 0, blink = frame % 16 === 15;
    MASCOT.forEach((line, y) => [...line].forEach((c, x) => {
      if (c === '.') return;
      ctx.fillStyle = MASCOT_COLORS[blink && c === 'e' ? 'y' : c];
      ctx.fillRect(x + (y < 2 ? sway : 0), y, 1, 1);
    }));
  }

  // La chispa en reposo es gris y quieta; al hablar, o mientras su ventana (ayuda, idioma)
  // está abierta, se pinta, salta y la llama se mece.
  let tipTimer = 0, tipFrames = 0;
  const talking = () => $('tip').classList.contains('talk') && !$('tip').classList.contains('out');
  function wakeMascot(ms) {
    const tip = $('tip');
    tip.classList.remove('talk', 'out');
    void tip.offsetWidth; // vuelve a empezar la animación de entrada
    tip.classList.add('talk');
    let frame = 0;
    drawMascot(frame);
    clearInterval(tipFrames);
    tipFrames = setInterval(() => drawMascot(++frame), 180);
    clearTimeout(tipTimer);
    if (ms) tipTimer = setTimeout(hideTip, ms);
  }
  function showTip(text, tone = '') {
    const el = $('tipText');
    el.textContent = text;
    $('tip').dataset.tone = tone;
    // La ventana de Chispa lo repite, por si el globo se cerró antes de leerlo.
    $('lastTipText').textContent = text;
    $('lastTip').dataset.tone = tone;
    $('lastTip').hidden = false;
    el.hidden = false;
    // Si el globo no cabe (en móvil), el texto se desliza solo y Chispa espera a que se lea.
    const extra = el.scrollWidth - el.clientWidth;
    wakeMascot(extra > 0 ? Math.max(5000, 2 * TIP_PAUSE + extra / TIP_SPEED * 1000 + 1500) : 5000);
    scrollTip();
  }
  // Desliza el texto del globo hasta el final, espera y vuelve a empezar mientras siga visible.
  // Al tocarlo se detiene; con movimiento reducido no se mueve solo.
  const TIP_SPEED = 45, TIP_PAUSE = 900; // px por segundo, ms
  let tipScroll = 0;
  function scrollTip() {
    const el = $('tipText');
    cancelAnimationFrame(tipScroll);
    el.scrollLeft = 0;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let start = 0;
    const step = (now) => {
      const max = el.scrollWidth - el.clientWidth;
      if (el.hidden || max <= 0) return;
      if (!start) start = now;
      const run = max / TIP_SPEED * 1000, t = now - start;
      if (t >= 2 * TIP_PAUSE + run) start = now;
      el.scrollLeft = Math.min(max, Math.max(0, t - TIP_PAUSE) / 1000 * TIP_SPEED);
      tipScroll = requestAnimationFrame(step);
    };
    tipScroll = requestAnimationFrame(step);
  }
  function hideTip() {
    const tip = $('tip');
    clearTimeout(tipTimer);
    tip.classList.add('out');
    tipTimer = setTimeout(() => {
      $('tipText').hidden = true;
      tip.classList.remove('out');
      if ($('about').matches(':popover-open')) return; // sigue pintada mientras su ventana esté abierta
      tip.classList.remove('talk');
      clearInterval(tipFrames);
      drawMascot(0);
    }, 250);
  }

  // ---- Eventos ----
  function setTool(tool) {
    if (tool === state.tool) return;
    const leaving = state.tool === 'frame';
    state.tool = tool;
    if (tool === 'frame') { resetZoom(); enterFrame(); }
    if (leaving) leaveFrame();
    if (tool === 'paint' && !state.token) state.token = mostUsedToken();
    refresh();
  }

  let playTimer = 0;
  function stopPlay() {
    clearTimeout(playTimer);
    playTimer = 0;
  }

  function bind() {
    $('openBtn').addEventListener('click', () => $('fileInput').click());
    $('emptyOpen').addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', (event) => {
      const file = event.target.files[0];
      event.target.value = '';
      if (file) loadBlob(file, file.name);
    });
    document.querySelectorAll('[data-demo]').forEach(b => b.addEventListener('click', () => loadDemo(b.dataset.demo)));

    let dragDepth = 0;
    const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
    window.addEventListener('dragenter', (event) => { if (hasFiles(event)) { dragDepth++; $('dropHint').hidden = false; } });
    window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dropHint').hidden = true; } });
    window.addEventListener('dragover', (event) => { if (hasFiles(event)) event.preventDefault(); });
    window.addEventListener('drop', (event) => {
      dragDepth = 0;
      $('dropHint').hidden = true;
      const file = [...(event.dataTransfer?.files || [])].find(f => f.type.startsWith('image/'));
      if (!file) return;
      event.preventDefault();
      loadBlob(file, file.name);
    });
    window.addEventListener('paste', (event) => {
      const item = [...(event.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
      const file = item && item.getAsFile();
      if (file) loadBlob(file, file.name && file.name !== 'image.png' ? file.name : t('file.pasted'));
    });

    // El ojo (original) y Confianza son vistas sueltas; Comparar es otro modo de vista: al
    // entrar deja la vista en el pixel, y tocar el ojo o Confianza sale de comparar.
    const setView = (view) => {
      state.view = view;
      state.compare = false;
      layerDirty = true;
      refreshChrome();
      refreshStatus();
      render();
    };
    // El ojo alterna original y resultado; desde Confianza o Comparar solo vuelve a lo que tenía.
    $('eyeBtn').addEventListener('click', () => {
      if (state.view !== 'confidence' && !state.compare) state.eye = state.eye === 'source' ? 'result' : 'source';
      setView(state.eye);
    });
    $('confBtn').addEventListener('click', () => setView(state.view === 'confidence' && !state.compare ? state.eye : 'confidence'));
    $('linesBtn').addEventListener('click', () => {
      state.gridLines = !state.gridLines;
      refreshChrome();
      render();
    });
    $('compareBtn').addEventListener('click', () => {
      state.compare = !state.compare;
      if (state.compare) state.view = state.eye = 'result';
      layerDirty = true;
      refreshChrome();
      refreshStatus();
      render();
    });

    $('toolSeg').addEventListener('click', (event) => {
      const b = event.target.closest('[data-tool]');
      if (b) setTool(b.dataset.tool);
    });
    $('brushSeg').addEventListener('click', (event) => {
      const b = event.target.closest('[data-brush]');
      if (!b) return;
      state.brush = Number(b.dataset.brush);
      refreshChrome();
    });
    $('rotation').addEventListener('input', (event) => {
      if (!state.draft) return;
      state.draft.rotation = Number(event.target.value);
      syncFrameControls();
      render();
    });
    $('frameReset').addEventListener('click', () => {
      if (!state.draft) return;
      state.draft = identity();
      syncFrameControls();
      render();
    });
    $('frameApply').addEventListener('click', () => setTool('inspect'));
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.tool === 'frame' && !document.querySelector(':popover-open')) setTool('inspect');
    });

    let pan = null;
    let panned = false;
    const canvasPoint = (event) => {
      const rect = view.getBoundingClientRect();
      return { x: (event.clientX - rect.left) / rect.width * view.width, y: (event.clientY - rect.top) / rect.height * view.height, scale: view.width / rect.width };
    };
    view.addEventListener('pointerdown', (event) => {
      if (state.tool !== 'frame' && zooming() && (event.button === 1 || (event.button === 0 && state.tool === 'inspect'))) {
        pan = { x: event.clientX, y: event.clientY, cx: zoom.cx, cy: zoom.cy, moved: event.button === 1, id: event.pointerId };
        panned = false;
        if (event.button === 1) { event.preventDefault(); view.setPointerCapture(event.pointerId); view.classList.add('panning'); }
        return;
      }
    }, true);
    view.addEventListener('pointermove', (event) => {
      if (!pan || event.pointerId !== pan.id) return;
      const dx = event.clientX - pan.x, dy = event.clientY - pan.y;
      if (!pan.moved && Math.hypot(dx, dy) < 4) return;
      if (!pan.moved) { pan.moved = true; view.setPointerCapture(event.pointerId); view.classList.add('panning'); }
      const { VW, VH } = viewBox(), s = view.width / view.getBoundingClientRect().width;
      zoom.cx = pan.cx - dx * s / VW;
      zoom.cy = pan.cy - dy * s / VH;
      // Que el centro no se salga de lo que se puede mostrar.
      zoom.cx = Core.clamp(zoom.cx, view.width / 2 / VW, 1 - view.width / 2 / VW);
      zoom.cy = Core.clamp(zoom.cy, view.height / 2 / VH, 1 - view.height / 2 / VH);
      render();
    });
    const endPan = (event) => {
      if (!pan || event.pointerId !== pan.id) return;
      panned = pan.moved;
      pan = null;
      view.classList.remove('panning');
    };
    view.addEventListener('pointerup', endPan);
    view.addEventListener('pointercancel', endPan);
    view.addEventListener('wheel', (event) => {
      if (state.tool === 'frame' || state.draft || !state.source) return;
      event.preventDefault();
      setZoom(zoom.level * Math.exp(-event.deltaY * 0.0015), canvasPoint(event));
    }, { passive: false });
    const zoomRange = $('zoomRange');
    zoomRange.addEventListener('input', () => setZoom(Math.pow(zoomMax(), Number(zoomRange.value) / ZOOM_STEPS)));

    view.addEventListener('pointerdown', (event) => {
      if (state.tool === 'frame') return frameDown(event);
      if (!state.recon || !BRUSH_TOOLS.has(state.tool) || event.button > 0) return;
      event.preventDefault();
      view.setPointerCapture(event.pointerId);
      stroke = { last: null };
      strokeAt(event);
    });
    view.addEventListener('pointermove', (event) => {
      if (state.tool === 'frame') return frameMove(event);
      if (stroke) strokeAt(event);
    });
    const endPointer = (event) => {
      if (state.tool === 'frame') return frameUp(event);
      stroke = null;
    };
    view.addEventListener('pointerup', endPointer);
    view.addEventListener('pointercancel', endPointer);
    view.addEventListener('click', (event) => {
      if (panned) { panned = false; return; }
      if (state.tool === 'inspect' && state.recon) selectCell(event);
    });

    const splitter = $('splitter');
    const moveSplit = (clientX) => {
      const rect = $('frame').getBoundingClientRect();
      state.split = Core.clamp((clientX - rect.left) / rect.width, 0, 1);
      refreshChrome();
      render();
    };
    splitter.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      splitter.setPointerCapture(event.pointerId);
      moveSplit(event.clientX);
    });
    splitter.addEventListener('pointermove', (event) => { if (splitter.hasPointerCapture(event.pointerId)) moveSplit(event.clientX); });
    splitter.addEventListener('keydown', (event) => {
      const steps = { ArrowLeft: -0.05, ArrowDown: -0.05, ArrowRight: 0.05, ArrowUp: 0.05, PageDown: -0.25, PageUp: 0.25 };
      if (event.key in steps) state.split = Core.clamp(state.split + steps[event.key], 0, 1);
      else if (event.key === 'Home') state.split = 0;
      else if (event.key === 'End') state.split = 1;
      else return;
      event.preventDefault();
      refreshChrome();
      render();
    });

    const gridInput = (changed) => {
      const cols = Math.round(Number($('colsInput').value));
      let rows = Math.round(Number($('rowsInput').value));
      if (!(cols >= 1) || !(rows >= 1) || !state.source) return refreshGrid();
      const current = state.recon || state;
      if (changed === 'cols' && $('ratioLock').getAttribute('aria-pressed') === 'true' && current.cols) {
        rows = Math.max(1, Math.round(cols * current.rows / current.cols));
      } else if (changed === 'rows' && $('ratioLock').getAttribute('aria-pressed') === 'true' && current.rows) {
        $('colsInput').value = String(Math.max(1, Math.round(rows * current.cols / current.rows)));
      }
      // Como mucho una celda por pixel de la imagen.
      state.cols = Math.min(1024, state.source.width, Math.round(Number($('colsInput').value)));
      state.rows = Math.min(1024, state.source.height, rows);
      $('colsInput').value = String(state.cols);
      $('rowsInput').value = String(state.rows);
      state.auto = false;
      state.detectError = null;
      processSource(false);
    };
    $('colsInput').addEventListener('change', () => gridInput('cols'));
    $('rowsInput').addEventListener('change', () => gridInput('rows'));
    $('ratioLock').addEventListener('click', (event) => {
      const b = event.currentTarget;
      b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    });
    $('detectBtn').addEventListener('click', () => { if (state.source) processSource(true); });
    document.querySelectorAll('[data-nudge]').forEach(b => b.addEventListener('click', () => {
      const [dx, dy] = b.dataset.nudge.split(',').map(Number);
      nudge(dx, dy);
    }));
    $('nudgeReset').addEventListener('click', () => nudge(-state.nudge.x, -state.nudge.y));
    $('tipText').addEventListener('click', hideTip);
    $('tipText').addEventListener('pointerdown', () => cancelAnimationFrame(tipScroll));
    $('about').addEventListener('toggle', (event) => {
      if (event.newState === 'open') { $('tipText').hidden = true; wakeMascot(0); } else hideTip();
    });
    $('gridBtn').addEventListener('click', () => {
      const open = $('gridBtn').getAttribute('aria-expanded') !== 'true';
      $('gridBtn').setAttribute('aria-expanded', String(open));
      $('gridBody').classList.toggle('open', open);
      $('gridBody').inert = !open;
    });
    // Subdividir: ×2 parte cada celda en 2 × 2 con un clic; ×4 (experimental, 4 × 4) se enciende
    // manteniéndolo 3 s, y entonces el clic de soltar no cuenta. Un clic en el que está encendido
    // lo apaga.
    const setFine = (fine, plus) => {
      state.fine = fine;
      state.finePlus = plus;
      state.nudge = { x: 0, y: 0 };
      processSource(false);
    };
    $('fine2').addEventListener('click', () => {
      if (!state.source || state.busy) return;
      const on = fineFactor() !== 2;
      if (on) showTip(t('grid.fine.tip'));
      else if (talking()) hideTip();
      setFine(on, false);
    });
    const FINE_HOLD = 3000;
    let fineHold = 0, fineHeld = false;
    const endFineHold = () => { clearTimeout(fineHold); $('fine4').classList.remove('holding'); };
    $('fine4').addEventListener('pointerdown', (event) => {
      fineHeld = false;
      if (event.button !== 0 || $('fine4').disabled || fineFactor() === 4) return;
      $('fine4').classList.add('holding');
      fineHold = setTimeout(() => {
        endFineHold();
        fineHeld = true;
        showTip(t('grid.fine.plus'), 'warn');
        wakeMascot(8000);
        setFine(true, true);
      }, FINE_HOLD);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(type => $('fine4').addEventListener(type, endFineHold));
    $('fine4').addEventListener('click', () => {
      if (fineHeld) { fineHeld = false; return; }
      if (!state.source || state.busy) return;
      if (fineFactor() === 4) { if (talking()) hideTip(); setFine(false, false); return; }
      // Un clic suelto no lo enciende: Chispa explica que hay que mantenerlo.
      showTip(t('grid.fine.hold'));
    });

    $('swatches').addEventListener('click', (event) => {
      const b = event.target.closest('[data-token]');
      if (!b) return;
      state.token = b.dataset.token;
      refreshPalette();
    });
    // Cada franja de la leyenda de confianza: Chispa explica qué significa ese color.
    $('confLegend').addEventListener('click', (event) => {
      const b = event.target.closest('[data-band]');
      if (b) showTip(t('conf.band' + b.dataset.band), Number(b.dataset.band) === 0 ? 'warn' : '');
    });
    $('swatches').addEventListener('contextmenu', (event) => {
      const b = event.target.closest('[data-token], [data-off]');
      if (!b) return;
      event.preventDefault();
      if (b.dataset.off) restoreToken(b.dataset.off);
      else removeToken(b.dataset.token);
    });
    $('swatches').addEventListener('pointerover', (event) => {
      if (event.pointerType !== 'mouse') return;
      const b = event.target.closest('[data-token]');
      const id = b ? b.dataset.token : null;
      if (id === state.hover) return;
      state.hover = id;
      render();
    });
    $('swatches').addEventListener('pointerleave', () => { if (state.hover) { state.hover = null; render(); } });
    let amountFrame = 0;
    $('amount').addEventListener('input', (event) => {
      state.palette.compressionAggression = 100 - Number(event.target.value);
      stashColorMode();
      cancelAnimationFrame(amountFrame);
      amountFrame = requestAnimationFrame(paletteChanged);
    });
    $('swatches').addEventListener('input', (event) => {
      const row = event.target.closest('.family');
      if (!row || event.target.type !== 'range') return;
      state.palette.familyLimits[row.dataset.family] = Number(event.target.value);
      cancelAnimationFrame(amountFrame);
      amountFrame = requestAnimationFrame(paletteChanged);
    });
    // Niveles: las manijas no se cruzan (negro < blanco).
    const levelInput = (which) => {
      const v = Number($(which === 'black' ? 'levelBlack' : 'levelWhite').value);
      if (which === 'black') state.levels.black = Math.min(v, state.levels.white - 1);
      else state.levels.white = Math.max(v, state.levels.black + 1);
      refreshLevels();
      stashColorMode();
      cancelAnimationFrame(amountFrame);
      amountFrame = requestAnimationFrame(paletteChanged);
    };
    $('levelBlack').addEventListener('input', () => levelInput('black'));
    $('levelWhite').addEventListener('input', () => levelInput('white'));
    $('levelsTarget').addEventListener('click', (event) => {
      const b = event.target.closest('[data-target]');
      if (!b || b.dataset.target === state.levels.target) return;
      stashColorMode();
      useColorMode(b.dataset.target);
      stashColorMode();
      refreshLevels();
      paletteChanged();
    });
    $('paletteAdvancedBtn').addEventListener('click', () => {
      state.advancedPalette = !state.advancedPalette;
      stashColorMode();
      refreshLevels();
      paletteChanged();
    });
    $('levelsReset').addEventListener('click', () => {
      Object.assign(state.levels, { black: Core.DEFAULT_LEVELS.black, white: Core.DEFAULT_LEVELS.white });
      stashColorMode();
      refreshLevels();
      paletteChanged();
    });
    $('addColorBtn').addEventListener('click', () => {
      const picker = $('colorPicker');
      const ink = tokenById(state.token);
      if (ink) picker.value = ink.hex;
      if (picker.showPicker) picker.showPicker(); else picker.click();
    });
    $('colorPicker').addEventListener('change', (event) => {
      state.token = addManual(event.target.value);
      paletteChanged();
    });
    $('colorMenu').addEventListener('click', (event) => {
      const b = event.target.closest('[data-palette]');
      if (!b) return;
      $('colorMenu').hidePopover();
      const action = b.dataset.palette;
      if (action === 'remove') removeToken(state.token);
      else if (action === 'restore') { state.palette.removedByUser = []; state.palette.offTokens = []; paletteChanged(); }
      else if (action === 'import') $('paletteFile').click();
      else if (action === 'export' && state.recon) download(new Blob([paletteHex()], { type: 'text/plain' }), `${state.name}-${t('file.palette')}.hex`);
    });
    $('paletteFile').addEventListener('change', async (event) => {
      const file = event.target.files[0];
      event.target.value = '';
      if (!file) return;
      Core.parsePaletteText(await file.text()).forEach(addManual);
      paletteChanged();
    });

    $('cellClose').addEventListener('click', () => { state.selected = null; refreshCell(); render(); });
    $('cellCandidates').addEventListener('click', (event) => {
      const b = event.target.closest('[data-token]');
      if (!b || !state.selected) return;
      state.overrides.set(state.selected, tokenById(b.dataset.token).hex);
      state.token = b.dataset.token;
      revote();
      refresh();
    });
    $('cellReset').addEventListener('click', () => {
      state.overrides.delete(state.selected);
      state.locked.delete(state.selected);
      revote();
      refresh();
    });

    document.querySelectorAll('[data-setting]').forEach(input => input.addEventListener('change', () => {
      const key = input.dataset.setting;
      state.settings[key] = input.type === 'checkbox' ? input.checked : Core.clamp(Number(input.value) || 0, 0, 100);
      if (state.recon) { revote(); refresh(); }
    }));
    $('resetWeights').addEventListener('click', () => {
      state.settings = { ...Core.DEFAULT_SETTINGS };
      if (state.recon) { revote(); refresh(); }
    });
    $('clearEdits').addEventListener('click', () => {
      state.overrides.clear();
      state.locked.clear();
      if (state.recon) { revote(); refresh(); }
    });
    $('processStep').addEventListener('input', (event) => {
      stopPlay();
      state.step = Number(event.target.value);
      layerDirty = true;
      refreshAdvanced();
      refreshChrome();
      render();
    });
    $('playBtn').addEventListener('click', () => {
      stopPlay();
      state.view = state.eye = 'result';
      state.compare = false;
      const next = (i) => {
        state.step = i;
        layerDirty = true;
        refreshAdvanced();
        refreshChrome();
        render();
        if (i < STEPS.length - 1) playTimer = setTimeout(() => next(i + 1), 900);
      };
      next(0);
    });

    $('exportMenu').addEventListener('click', (event) => {
      const scale = event.target.closest('[data-scale]');
      if (scale) {
        state.exportScale = Number(scale.dataset.scale);
        refreshChrome();
        return;
      }
      const b = event.target.closest('[data-export]');
      if (!b) return;
      exportAs(b.dataset.export);
      $('exportMenu').hidePopover();
    });
    for (const [popover, button] of [['exportMenu', 'exportBtn'], ['about', 'mascotBtn'], ['colorMenu', 'colorMenuBtn'], ['changelog', 'betaBtn']]) {
      $(popover).addEventListener('toggle', (event) => { if (event.newState === 'open') placePopover($(popover), $(button)); });
    }
    $('changelog').addEventListener('toggle', (event) => { if (event.newState === 'open') loadChangelog(); });
    const langSelect = $('langSelect');
    for (const [code, name] of Object.entries(I18N.LANGS)) langSelect.add(new Option(name, code, false, code === lang));
    langSelect.addEventListener('change', () => {
      lang = langSelect.value;
      try { localStorage.setItem(LANG_KEY, lang); } catch {}
      // La dirección pasa a la página del idioma sin recargar, para no perder la imagen abierta.
      const base = new URL(ROOT || './', location.href);
      const page = new URL(lang === 'en' ? './' : `${lang}/`, base);
      history.replaceState(null, '', page.pathname + location.search + location.hash);
      ROOT = lang === 'en' ? '' : '../';
      applyLanguage();
      renderChangelog();
      refresh();
    });

    new ResizeObserver(() => layout()).observe($('viewport'));

    // Landing: cada paso cambia la imagen y lo que dice Chispa; el pedido abre una issue de
    // GitHub con la plantilla de prompt request y la idea ya escrita.
    const landButtons = [...$('landSteps').querySelectorAll('[data-step]')];
    let landStep = 0;
    const setLandStep = (n) => {
      landStep = n;
      document.querySelector('.land-figure').dataset.step = n;
      landButtons.forEach((x, i) => { x.setAttribute('aria-pressed', String(i === n)); x.style.setProperty('--p', 0); });
      for (const [id, part] of [['landTag', 'tag'], ['landSayTitle', 'title'], ['landSayLine', 'line']]) {
        $(id).dataset.i18n = `land.step${n}.${part}`;
        $(id).textContent = t($(id).dataset.i18n);
      }
    };
    // Carrusel: los pasos avanzan solos mientras el demo está a la vista; una barra en el paso
    // activo muestra cuánto falta. Elegir un paso sigue desde ahí. Con movimiento reducido no
    // avanza solo.
    const LAND_STEP_MS = 4500;
    let landElapsed = 0, landVisible = false;
    $('landSteps').addEventListener('click', (event) => {
      const b = event.target.closest('[data-step]');
      if (!b) return;
      landElapsed = 0;
      setLandStep(Number(b.dataset.step));
    });
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      new IntersectionObserver(([entry]) => { landVisible = entry.isIntersecting; }, { threshold: 0.5 })
        .observe(document.querySelector('.land-figure'));
      setInterval(() => {
        if (!landVisible || document.hidden) return;
        landElapsed += 100;
        if (landElapsed >= LAND_STEP_MS) { landElapsed = 0; setLandStep((landStep + 1) % landButtons.length); return; }
        landButtons[landStep].style.setProperty('--p', landElapsed / LAND_STEP_MS);
      }, 100);
    }
    $('wishText').addEventListener('input', () => {
      const idea = $('wishText').value.trim();
      const url = new URL('https://github.com/Fologan/pixelforge/issues/new?template=prompt-request.yml');
      if (idea) {
        url.searchParams.set('title', idea.length > 70 ? idea.slice(0, 69) + '…' : idea);
        url.searchParams.set('request', idea);
      }
      $('wishSend').href = url.href;
    });
  }

  applyLanguage();
  resetColorModes();
  drawWordmark();
  drawMascot(0);
  document.querySelectorAll('canvas.chispa').forEach(c => drawMascot(0, c));
  // Las franjas de la leyenda usan los mismos colores que la vista de confianza (cuartos de 0 a 100).
  document.querySelectorAll('#confLegend [data-band]').forEach((b) => {
    const css = (c) => { const { r, g, b: bl } = heat(c); return `rgb(${r},${g},${bl})`; };
    const lo = Number(b.dataset.band) * 25;
    b.style.setProperty('--band', `linear-gradient(${css(lo + 25)}, ${css(lo)})`);
  });
  bind();
  refresh();

  // Modo sin conexión (sw.js). Los navegadores solo lo permiten servido por http(s).
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register(ROOT + 'sw.js').catch(() => {});
  }
})();
