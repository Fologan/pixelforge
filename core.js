// Núcleo puro de Pixel Forge: color, clustering y votación. Sin DOM ni estado global.
// Script clásico: en el navegador expone PixelForgeCore; en Node se importa con require().
const PixelForgeCore = (() => {
  'use strict';

  function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }
  function mod(n, m) { return ((n % m) + m) % m; }

  function rgbToHex(rgb) {
    const toHex = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
    return '#' + toHex(rgb.r) + toHex(rgb.g) + toHex(rgb.b);
  }

  function hexToRgb(hex) {
    let h = String(hex || '').trim().replace('#', '');
    if (h.length === 3) h = h.split('').map(ch => ch + ch).join('');
    const n = parseInt(h, 16);
    if (Number.isNaN(n)) return { r: 0, g: 0, b: 0 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    const chroma = max - min;
    if (chroma > 1e-6) {
      const d = chroma;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        case b: h = (r - g) / d + 4; break;
      }
      h *= 60;
    }
    const chromaPct = chroma * 100;
    const softS = Math.min(s * 100, chromaPct * 1.4);
    return { h: mod(h, 360), s: softS, l: l * 100, c: chromaPct };
  }

  function hslChroma(hsl) {
    if (typeof hsl.c === 'number') return hsl.c;
    return hsl.s * (1 - Math.abs(hsl.l / 50 - 1));
  }

  function hslDistance(a, b) {
    const rawH = Math.abs(a.h - b.h);
    const dH = Math.min(rawH, 360 - rawH) / 360 * 100;
    const aChroma = hslChroma(a);
    const bChroma = hslChroma(b);
    const avgChroma = (aChroma + bChroma) / 2;
    const hueWeight = avgChroma < 2 ? 0.035 : avgChroma < 8 ? 0.08 : avgChroma < 18 ? 0.16 : avgChroma < 45 ? 0.35 : 0.68;
    const lightnessWeight = avgChroma < 8 ? (Math.max(a.l, b.l) >= 80 ? 1.85 : 1.45) : 1;
    const chromaWeight = avgChroma < 8 ? 1.25 : 1;
    const dC = aChroma - bChroma;
    const dL = a.l - b.l;
    return Math.sqrt(Math.pow(dH * hueWeight, 2) + Math.pow(dC * chromaWeight, 2) + Math.pow(dL * lightnessWeight, 2));
  }

  function kMeansHsl(points, k, iterations) {
    const sorted = points.slice().sort((a, b) => (a.hsl.l + hslChroma(a.hsl) * 0.15) - (b.hsl.l + hslChroma(b.hsl) * 0.15));
    let centers = [];
    for (let i = 0; i < k; i++) {
      const p = sorted[Math.floor((i + 0.5) * sorted.length / k)] || sorted[0];
      centers.push({ h: p.hsl.h, s: p.hsl.s, l: p.hsl.l, c: hslChroma(p.hsl) });
    }

    let assignments = new Array(points.length).fill(0);
    for (let iter = 0; iter < iterations; iter++) {
      const buckets = Array.from({ length: k }, () => []);
      for (let idx = 0; idx < points.length; idx++) {
        const p = points[idx];
        let best = 0;
        let bestD = Infinity;
        for (let ci = 0; ci < k; ci++) {
          const d = hslDistance(p.hsl, centers[ci]);
          if (d < bestD) { bestD = d; best = ci; }
        }
        assignments[idx] = best;
        buckets[best].push(p);
      }
      // Tono medio (ponderado por croma) y medias de croma, S y L, en una sola pasada.
      centers = buckets.map((bucket, ci) => {
        if (!bucket.length) return centers[ci];
        let x = 0, y = 0, chroma = 0, s = 0, l = 0;
        for (let i = 0; i < bucket.length; i++) {
          const v = bucket[i].hsl, c = hslChroma(v), rad = v.h * Math.PI / 180, weight = Math.max(0.001, c);
          x += Math.cos(rad) * weight;
          y += Math.sin(rad) * weight;
          chroma += c; s += v.s; l += v.l;
        }
        const n = bucket.length;
        return { h: mod(Math.atan2(y, x) * 180 / Math.PI, 360), s: s / n, l: l / n, c: chroma / n };
      });
    }

    const buckets = Array.from({ length: k }, () => []);
    points.forEach((p, idx) => buckets[assignments[idx]].push(p));
    return buckets.filter(bucket => bucket.length).map(bucket => {
      const rgb = densestRgb(bucket);
      return { hsl: rgbToHsl(rgb.r, rgb.g, rgb.b), rgb, count: bucket.length };
    });
  }

  function meanRgb(points) {
    const sum = points.reduce((acc, p) => ({ r: acc.r + p.rgb.r, g: acc.g + p.rgb.g, b: acc.b + p.rgb.b }), { r: 0, g: 0, b: 0 });
    return { r: sum.r / points.length, g: sum.g / points.length, b: sum.b / points.length };
  }

  // Color del token: el color con más muestras del cluster a ≤ 4 por canal (la media de esas
  // muestras), no la media del cluster, que mezcla los colores reales con los de borde.
  // Si ningún color se repite, la media. Con más de 400 muestras compara una de cada `step`.
  function densestRgb(bucket) {
    const step = Math.max(1, Math.floor(bucket.length / 400));
    const near = (a, b) => Math.abs(a.r - b.r) <= 4 && Math.abs(a.g - b.g) <= 4 && Math.abs(a.b - b.b) <= 4;
    let densest = null;
    let densestCount = 1;
    for (let i = 0; i < bucket.length; i += step) {
      let count = 0;
      for (let j = 0; j < bucket.length; j += step) if (near(bucket[i].rgb, bucket[j].rgb)) count++;
      if (count > densestCount) { densestCount = count; densest = bucket[i].rgb; }
    }
    return meanRgb(densest ? bucket.filter(p => near(p.rgb, densest)) : bucket);
  }

  function addVote(votes, tokenId, weight, reason) {
    if (!tokenId || weight <= 0) return;
    if (!votes.has(tokenId)) votes.set(tokenId, { token: tokenId, weight: 0, reasons: [] });
    const v = votes.get(tokenId);
    v.weight += weight;
    v.reasons.push({ reason, weight });
  }

  // Vecinos en orden circular: NW, N, NE, E, SE, S, SW, W.
  const RING = [[-1, -1], [-1, 0], [-1, 1], [0, 1], [1, 1], [1, 0], [1, -1], [0, -1]];
  // Umbrales de contraste entre tokens, en unidades de hslDistance. Sin calibrar con benchmark.
  const ACCENT_STRONG = 16;
  const ACCENT_BLEND = 8;

  // Cuántos grupos conectados forma un token en el anillo de 8 vecinos.
  function ringGroups(ring, token) {
    const has = ring.map(t => t === token);
    // Dos cardinales contiguos se tocan en diagonal aunque la esquina entre ellos sea de otro token.
    for (let i = 0; i < 8; i += 2) {
      if (!has[i] && has[(i + 7) % 8] && has[(i + 1) % 8]) has[i] = true;
    }
    let groups = 0;
    for (let i = 0; i < 8; i++) if (has[i] && !has[(i + 7) % 8]) groups++;
    return groups || (has[0] ? 1 : 0);
  }

  // Decide si una guarda impide que el pixel abandone su SelfToken por el token ganador.
  // Solo lee SelfTokens públicos de los vecinos, igual que el resto del voto.
  function guardFor(pixel, winner, settings, getPixel, tokenDistance) {
    const ring = RING.map(([dr, dc]) => getPixel(pixel.row + dr, pixel.col + dc)?.selfToken ?? null);
    // Línea: si el propio token aparece en dos grupos separados, este pixel es el puente que los une.
    if (settings.enableTopologyGuard && ringGroups(ring, pixel.selfToken) > 1) return 'línea';
    if (settings.enableAccentGuard) {
      const cardinals = [ring[1], ring[3], ring[5], ring[7]].filter(Boolean);
      const minContrast = (token) => Math.min(...cardinals.map(t => tokenDistance(token, t)));
      // Acento: contrasta fuerte con todos sus vecinos y el ganador lo fundiría con alguno.
      if (cardinals.length && minContrast(pixel.selfToken) > ACCENT_STRONG && minContrast(winner) < ACCENT_BLEND) return 'acento';
    }
    return null;
  }

  function computeVote(pixel, layers, settings, getPixel, tokenDistance) {
    const votes = new Map();
    addVote(votes, pixel.selfToken, settings.selfWeight, pixel.overrideColorPixel ? 'Override/SelfToken' : 'SelfToken');

    if (layers.cardinal) {
      addVote(votes, pixel.bonusTokens.vertical, settings.bonusWeight, 'BonusVertical');
      addVote(votes, pixel.bonusTokens.horizontal, settings.bonusWeight, 'BonusHorizontal');
    }

    if (layers.cardinal && layers.chain) {
      const up = getPixel(pixel.row - 1, pixel.col);
      const down = getPixel(pixel.row + 1, pixel.col);
      const left = getPixel(pixel.row, pixel.col - 1);
      const right = getPixel(pixel.row, pixel.col + 1);
      if (pixel.bonusTokens.vertical) {
        if (up?.bonusVertical && up.bonusTokens.vertical === pixel.bonusTokens.vertical) addVote(votes, pixel.bonusTokens.vertical, settings.chainWeight, 'Refuerzo vertical ↑');
        if (down?.bonusVertical && down.bonusTokens.vertical === pixel.bonusTokens.vertical) addVote(votes, pixel.bonusTokens.vertical, settings.chainWeight, 'Refuerzo vertical ↓');
      }
      if (pixel.bonusTokens.horizontal) {
        if (left?.bonusHorizontal && left.bonusTokens.horizontal === pixel.bonusTokens.horizontal) addVote(votes, pixel.bonusTokens.horizontal, settings.chainWeight, 'Refuerzo horizontal ←');
        if (right?.bonusHorizontal && right.bonusTokens.horizontal === pixel.bonusTokens.horizontal) addVote(votes, pixel.bonusTokens.horizontal, settings.chainWeight, 'Refuerzo horizontal →');
      }
    }

    if (layers.diagonal) {
      addVote(votes, pixel.bonusTokens.diagDesc, settings.diagonalWeight, 'BonusDiagDesc');
      addVote(votes, pixel.bonusTokens.diagAsc, settings.diagonalWeight, 'BonusDiagAsc');

      const nw = getPixel(pixel.row - 1, pixel.col - 1);
      const se = getPixel(pixel.row + 1, pixel.col + 1);
      const ne = getPixel(pixel.row - 1, pixel.col + 1);
      const sw = getPixel(pixel.row + 1, pixel.col - 1);
      if (pixel.bonusTokens.diagDesc) {
        if (nw?.bonusDiagonalDescendente && nw.bonusTokens.diagDesc === pixel.bonusTokens.diagDesc) addVote(votes, pixel.bonusTokens.diagDesc, settings.diagonalReinforcement, 'Refuerzo diag desc NW');
        if (se?.bonusDiagonalDescendente && se.bonusTokens.diagDesc === pixel.bonusTokens.diagDesc) addVote(votes, pixel.bonusTokens.diagDesc, settings.diagonalReinforcement, 'Refuerzo diag desc SE');
      }
      if (pixel.bonusTokens.diagAsc) {
        if (ne?.bonusDiagonalAscendente && ne.bonusTokens.diagAsc === pixel.bonusTokens.diagAsc) addVote(votes, pixel.bonusTokens.diagAsc, settings.diagonalReinforcement, 'Refuerzo diag asc NE');
        if (sw?.bonusDiagonalAscendente && sw.bonusTokens.diagAsc === pixel.bonusTokens.diagAsc) addVote(votes, pixel.bonusTokens.diagAsc, settings.diagonalReinforcement, 'Refuerzo diag asc SW');
      }
    }

    const isSelf = (v) => (v.token === pixel.selfToken ? 1 : 0);
    const ranked = Array.from(votes.values()).sort((a, b) => b.weight - a.weight || isSelf(b) - isSelf(a) || a.token.localeCompare(b.token));
    if (!ranked.length) return { token: pixel.selfToken, confidence: 0, votes: [] };
    const guard = ranked[0].token === pixel.selfToken ? null : guardFor(pixel, ranked[0].token, settings, getPixel, tokenDistance);
    const token = guard ? pixel.selfToken : ranked[0].token;
    // Apoyo neto: peso del token elegido menos el peso de los tokens que votaron en contra.
    const totalWeight = ranked.reduce((sum, v) => sum + v.weight, 0);
    const ownWeight = votes.get(token)?.weight || 0;
    return {
      token,
      confidence: clamp(Math.round(2 * ownWeight - totalWeight), 0, 100),
      votes: ranked,
      guard
    };
  }

  // Colores de las celdas de una reconstrucción RGBA (cols × rows), sobre blanco: son los
  // ColorPromedioPixel con los que trabajan la paleta y el voto.
  function cellColors(rgba) {
    const colors = [];
    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3] / 255;
      colors.push({ r: rgba[i] * a + 255 * (1 - a), g: rgba[i + 1] * a + 255 * (1 - a), b: rgba[i + 2] * a + 255 * (1 - a) });
    }
    return colors;
  }

  // Detección y reconstrucción de la app, en worker.js o en el hilo principal. `grid` es
  // PixelForgeGrid e image = { data, width, height }. Sin `cols` detecta el grid y reconstruye
  // con lo detectado; si la detección falla, reconstruye con `fallback` y devuelve el error.
  function detectAndReconstruct(grid, { image, cols, rows, cutsX = null, cutsY = null, fallback }) {
    const result = {};
    if (!cols) {
      try {
        const d = grid.detectGrid(image.data, image.width, image.height);
        result.detection = { cols: d.cols, rows: d.rows, stepX: d.stepX, stepY: d.stepY, confidence: d.confidence, cutsX: d.cutsX || null, cutsY: d.cutsY || null };
        ({ cols, rows, cutsX, cutsY } = result.detection);
      } catch (error) {
        result.detectError = error.message;
        ({ cols, rows } = fallback);
      }
    }
    try {
      const { rgba, support } = grid.reconstruct(image.data, image.width, image.height, cols, rows, { cutsX, cutsY });
      result.recon = { cols, rows, cutsX, cutsY, rgba, support };
    } catch (error) {
      result.reconError = error.message;
    }
    return result;
  }

  // Arte final: el color del FinalToken de cada celda con el alfa de la reconstrucción.
  function artRgba(grid, tokens, rgba) {
    const colorOf = new Map(tokens.map(t => [t.id, hexToRgb(t.hex)]));
    const out = new Uint8ClampedArray(grid.length * 4);
    grid.forEach((pixel, i) => {
      const c = colorOf.get(pixel.finalToken);
      out.set([c.r, c.g, c.b, rgba ? rgba[i * 4 + 3] : 255], i * 4);
    });
    return out;
  }

  // ---- Paleta ----
  const GRANULARITY = { Suave: 30, Medio: 20, Estricto: 10, Brutal: 5 };

  function hueColumn(h, granularity) {
    const columnSize = GRANULARITY[granularity] || 20;
    return Math.floor(mod(h + columnSize / 2, 360) / columnSize);
  }

  function isLowChroma(hsl) {
    return hslChroma(hsl) < 8;
  }

  function lowChromaLightnessBand(hsl) {
    if (hsl.l >= 95) return '95-100';
    if (hsl.l >= 90) return '90-95';
    if (hsl.l >= 80) return '80-90';
    if (hsl.l >= 65) return '65-80';
    if (hsl.l >= 45) return '45-65';
    if (hsl.l >= 30) return '30-45';
    if (hsl.l >= 18) return '18-30';
    if (hsl.l >= 10) return '10-18';
    if (hsl.l >= 5) return '5-10';
    return '0-5';
  }

  function lowChromaFlavor(hsl) {
    if (hslChroma(hsl) < 0.25) return 'neutro';
    const h = mod(hsl.h, 360);
    if (h < 70 || h >= 330) return 'calido';
    if (h < 165) return 'verdoso';
    if (h < 255) return 'frio';
    if (h < 330) return 'violeta';
    return 'calido';
  }

  function lowChromaBaseName(hsl) {
    if (hsl.l >= 90) return 'Blanco';
    if (hsl.l >= 65) return 'GrisClaro';
    if (hsl.l >= 45) return 'Gris';
    if (hsl.l >= 18) return 'GrisOscuro';
    if (hsl.l >= 5) return 'NegroSuave';
    return 'Negro';
  }

  function lowChromaFlavorName(hsl) {
    const flavor = lowChromaFlavor(hsl);
    if (flavor === 'calido') return 'Calido';
    if (flavor === 'verdoso') return 'Verdoso';
    if (flavor === 'frio') return 'Frio';
    if (flavor === 'violeta') return 'Violeta';
    return 'Neutro';
  }

  function paletteColumn(hsl, granularity) {
    return isLowChroma(hsl) ? `lowchroma:${lowChromaLightnessBand(hsl)}:${lowChromaFlavor(hsl)}` : hueColumn(hsl.h, granularity);
  }

  function hueName(h) {
    const names = [
      [15, 'Rojo'], [45, 'Naranja'], [70, 'Oro'], [105, 'Lima'], [145, 'Verde'],
      [175, 'Menta'], [205, 'Cyan'], [235, 'Azul'], [265, 'Indigo'], [295, 'Violeta'],
      [325, 'Magenta'], [360, 'Rosa']
    ];
    for (const [limit, name] of names) if (mod(h, 360) <= limit) return name;
    return 'Rojo';
  }

  function paletteHueName(hsl) {
    return isLowChroma(hsl) ? lowChromaBaseName(hsl) + lowChromaFlavorName(hsl) : hueName(hsl.h);
  }

  function vividTokenBonus(token) {
    const chroma = hslChroma(token.hsl);
    if (chroma < 18 || token.hsl.s < 18) return 0;
    const lightFactor = token.hsl.l >= 45 && token.hsl.l <= 88 ? 1 : 0.65;
    return Math.pow(chroma, 1.22) * 2.4 * lightFactor;
  }

  function tokenPriority(token) {
    const lowChromaToken = String(token.hueColumn).startsWith('lowchroma:');
    if (!lowChromaToken) return token.count + vividTokenBonus(token);
    const lightBoost = token.hsl.l >= 90 ? 2.2 : token.hsl.l >= 65 ? 1.6 : token.hsl.l <= 18 ? 2.1 : token.hsl.l <= 30 ? 1.7 : 1.25;
    return token.count * lightBoost;
  }

  function makeToken(hex, id, source, granularity) {
    const rgb = hexToRgb(hex);
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    return {
      id,
      hex: rgbToHex(rgb),
      hsl,
      hueColumn: paletteColumn(hsl, granularity),
      lightnessRow: Math.floor(hsl.l / 10),
      visibleToUser: true,
      count: 0,
      source: source || 'manual'
    };
  }

  function dedupeTokens(tokens) {
    const seen = new Set();
    const out = [];
    tokens.forEach(token => {
      const key = token.id + token.hex;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(token);
    });
    return out;
  }

  // Cobertura de la paleta: ningún color con presencia queda lejos de todos los tokens.
  // Las columnas de tono son finas y cada una aporta pocos clusters, así que un tono
  // minoritario repartido en varias columnas (los magentas de una galaxia sobre un fondo azul
  // oscuro del mismo matiz) se funde con el fondo. Mientras haya un grupo de celdas a más de
  // COVER_FAR (OKLab) de todo token —los quitados por el usuario cuentan como cubiertos— y
  // ese grupo reúna al menos COVER_MASS del total, se agrega su color medio como token. El
  // grupo es la celda lejana con más celdas lejanas a menos de COVER_RADIUS, y esas vecinas.
  // El radio no depende del umbral: un degradado (el rojo de una nave, de #e00000 a #a00000)
  // tiene que juntar masa aunque ninguna de sus celdas se repita.
  // Para decidir si una celda quedó cubierta, la diferencia de tono pesa el doble
  // (COVER_HUE_WEIGHT): un pasto seco caqui y una tierra café de la misma luz están a solo
  // 0,05–0,07 en OKLab, pero el cambio de tono (unos 50°) convierte el pasto en tierra.
  const COVER_FAR = 0.08;
  const COVER_HUE_WEIGHT = 2;
  const COVER_RADIUS = 0.05;
  const COVER_MASS = 0.002;
  const COVER_MAX = 16;
  function coverColors(sampleColors, tokens, removed) {
    const step = Math.max(1, Math.floor(sampleColors.length / 20000));
    const cells = [];
    for (let i = 0; i < sampleColors.length; i += step) cells.push({ rgb: sampleColors[i], lab: rgbToOklab(sampleColors[i]) });
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const nearest = new Float64Array(cells.length).fill(Infinity);
    // Distancia OKLab con el término de tono (la cuerda en a-b que no explica la diferencia de croma) reforzado.
    const coverDist = (a, b) => {
      const ca = Math.hypot(a[1], a[2]), cb = Math.hypot(b[1], b[2]);
      const hue2 = Math.max(0, (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 - (ca - cb) ** 2);
      return Math.sqrt((a[0] - b[0]) ** 2 + (ca - cb) ** 2 + COVER_HUE_WEIGHT ** 2 * hue2);
    };
    const cover = (lab) => cells.forEach((c, i) => { nearest[i] = Math.min(nearest[i], coverDist(c.lab, lab)); });
    tokens.concat(removed).forEach(t => cover(rgbToOklab(hexToRgb(t.hex))));
    const mass = Math.max(12, cells.length * COVER_MASS);
    const added = [];
    while (added.length < COVER_MAX) {
      const far = cells.filter((c, i) => nearest[i] > COVER_FAR);
      if (far.length < mass) break;
      const pick = Math.max(1, Math.floor(far.length / 300));
      const probe = Math.max(1, Math.floor(far.length / 1500));
      let center = null;
      let best = 0;
      for (let i = 0; i < far.length; i += pick) {
        let n = 0;
        for (let j = 0; j < far.length; j += probe) if (dist(far[i].lab, far[j].lab) <= COVER_RADIUS) n++;
        if (n * probe > best) { best = n * probe; center = far[i]; }
      }
      if (best < mass) break;
      const group = far.filter(c => dist(c.lab, center.lab) <= COVER_RADIUS);
      const rgb = meanRgb(group);
      const r = { r: Math.round(rgb.r), g: Math.round(rgb.g), b: Math.round(rgb.b) };
      added.push({ rgb: r, count: group.length * step });
      cover(rgbToOklab(r));
    }
    return added;
  }

  // Paleta automática: columnas de tono (o bandas de luz para los grises), k-means HSL
  // por columna y recorte por prioridad. palette = { hueGranularity, compressionAggression,
  // manualTokens, removedByUser }. Devuelve los tokens predefinidos y los recomendados.
  function paletteFromColors(sampleColors, palette) {
    const granularity = palette.hueGranularity;
    const groups = new Map();
    sampleColors.forEach(rgb => {
      const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
      const col = paletteColumn(hsl, granularity);
      if (!groups.has(col)) groups.set(col, []);
      groups.get(col).push({ rgb, hsl });
    });

    const total = sampleColors.length || 1;
    const aggression = palette.compressionAggression;
    const desired = clamp(Math.round(58 - aggression * 0.45), 8, 54);
    const rawTokens = [];

    for (const [col, points] of groups.entries()) {
      if (!points.length) continue;
      const lowChromaGroup = String(col).startsWith('lowchroma:');
      let k = Math.max(1, Math.round(desired * points.length / total));
      if (points.length > total * 0.18) k += 1;
      if (lowChromaGroup) k += String(col).includes('90-') || String(col).includes('95-') ? 2 : 1;
      if (points.length < 18) k = 1;
      k = clamp(k, 1, Math.min(lowChromaGroup ? 10 : 7, points.length));
      const clusters = kMeansHsl(points, k, 9);
      clusters.forEach(cluster => {
        if (!cluster.count) return;
        const hsl = cluster.hsl;
        rawTokens.push({
          id: '',
          hex: rgbToHex(cluster.rgb),
          hsl,
          hueColumn: col,
          lightnessRow: Math.floor(hsl.l / 10),
          visibleToUser: true,
          count: cluster.count,
          source: 'auto'
        });
      });
    }

    rawTokens.sort((a, b) => tokenPriority(b) - tokenPriority(a) || hslDistance(a.hsl, { h: 0, s: 0, l: 0 }) - hslDistance(b.hsl, { h: 0, s: 0, l: 0 }));
    // Los `desired` de más prioridad y, además, el mejor token de cada familia (colorFamily)
    // que se quedó fuera: el recorte no deja sin blancos ni negros una imagen con muchos
    // colores vivos. Los verdes son la familia más ancha (del oliva al verde azulado, más de
    // 100° de tono), así que se rescatan por tramos de 45°: unas palmeras oliva no le quitan
    // su lugar al verde azulado del agua.
    const rescueKey = t => { const f = colorFamily(t.hex); return f === 'verdes' ? f + Math.floor(t.hsl.h / 45) : f; };
    const chosen = rawTokens.slice(0, desired);
    const families = new Set(chosen.map(rescueKey));
    rawTokens.slice(desired).forEach(t => {
      const family = rescueKey(t);
      if (!families.has(family)) { families.add(family); chosen.push(t); }
    });
    coverColors(sampleColors, chosen, palette.removedByUser || []).forEach(({ rgb, count }) => {
      const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
      chosen.push({ id: '', hex: rgbToHex(rgb), hsl, hueColumn: paletteColumn(hsl, granularity), lightnessRow: Math.floor(hsl.l / 10), visibleToUser: true, count, source: 'auto' });
    });
    chosen.sort((a, b) => a.hsl.h - b.hsl.h || a.hsl.l - b.hsl.l);

    chosen.forEach((token, i) => {
      const shortHex = token.hex.replace('#', '').slice(0, 4).toUpperCase();
      token.id = `Pal${paletteHueName(token.hsl)}${String(i + 1).padStart(2, '0')}_${shortHex}`;
    });

    const manualTokens = palette.manualTokens || [];
    const removedByUser = palette.removedByUser || [];
    const removedFiltered = chosen.filter(token => !removedByUser.some(removed => hslDistance(token.hsl, removed.hsl) < 7.5));
    let recommendedTokens = dedupeTokens(removedFiltered.concat(manualTokens));
    if (!recommendedTokens.length) {
      const fallback = makeToken('#000000', 'PalNegro01', 'auto', granularity);
      const fallback2 = makeToken('#ffffff', 'PalBlanco01', 'auto', granularity);
      recommendedTokens = [fallback, fallback2].concat(manualTokens);
    }
    return { predefinedTokens: chosen, recommendedTokens };
  }

  // OKLab (Björn Ottosson, 2020): distancias euclídeas que siguen la percepción del color.
  function rgbToOklab(rgb) {
    const linear = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const r = linear(rgb.r), g = linear(rgb.g), b = linear(rgb.b);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
  }

  // Color de un token para clasificar: `matchHex` si lo tiene (entradas de refinePalette, que
  // apuntan al token final desde un color original), si no su `hex`.
  const tokenLab = new WeakMap();
  function labOf(token) {
    if (!tokenLab.has(token)) tokenLab.set(token, rgbToOklab(hexToRgb(token.matchHex || token.hex)));
    return tokenLab.get(token);
  }

  // Distancia entre un color y un token en OKLab, en centésimas (≈ 1 es apenas visible).
  function tokenDistanceOklab(rgb, token) {
    const a = rgbToOklab(rgb), b = labOf(token);
    return 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  // SelfToken: el token más cercano en OKLab; en empate exacto, el id menor. Los tokens se
  // nombran, agrupan y muestran en HSL; solo esta clasificación mide en OKLab.
  function closestToken(tokens, rgb) {
    const lab = rgbToOklab(rgb);
    let best = tokens[0];
    let bestD = Infinity;
    tokens.forEach(token => {
      const t = labOf(token);
      const d = (lab[0] - t[0]) ** 2 + (lab[1] - t[1]) ** 2 + (lab[2] - t[2]) ** 2;
      if (d < bestD || (Math.abs(d - bestD) < 1e-12 && token.id < best.id)) {
        best = token;
        bestD = d;
      }
    });
    return best;
  }

  // ---- Niveles ----
  // Como los niveles de entrada de un editor de fotos, pero sobre la luminosidad: se mide el
  // gris equivalente (0–255) de cada color, el gris con su misma L de OKLab. Lo que queda en
  // `black` o por debajo pasa a negro puro; en `white` o por encima, a blanco puro; en medio,
  // la luminosidad se estira linealmente y el tono y el croma (a, b de OKLab) se conservan.
  const linear = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const delinear = (x) => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.max(0, x) ** (1 / 2.4) - 0.055);
  const grayOfL = (L) => delinear(clamp(L, 0, 1) ** 3);
  const lOfGray = (v) => Math.cbrt(linear(clamp(v, 0, 255)));

  function oklabToRgb([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return {
      r: clamp(delinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), 0, 255),
      g: clamp(delinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), 0, 255),
      b: clamp(delinear(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s), 0, 255)
    };
  }

  const levelsActive = (levels) => Boolean(levels) && (levels.black > 0 || levels.white < 255);

  function applyLevels(rgb, levels) {
    if (!levelsActive(levels)) return rgb;
    const lab = rgbToOklab(rgb);
    const v = grayOfL(lab[0]);
    if (v <= levels.black) return { r: 0, g: 0, b: 0 };
    if (v >= levels.white) return { r: 255, g: 255, b: 255 };
    return oklabToRgb([lOfGray((v - levels.black) / (levels.white - levels.black) * 255), lab[1], lab[2]]);
  }

  // ---- Familias de color ----
  // Tiras de la paleta: grises por luz y el resto por tono; los cafés son los naranjas y
  // amarillos oscuros, y el amarillo oscuro que tira a verde (tono 60–70) es un verde oliva.
  const FAMILIES = [
    ['negros', 'Negros'], ['grises', 'Grises'], ['blancos', 'Blancos'], ['rojos', 'Rojos'],
    ['naranjas', 'Naranjas'], ['cafes', 'Cafés'], ['amarillos', 'Amarillos'], ['verdes', 'Verdes'],
    ['cianes', 'Cianes'], ['azules', 'Azules'], ['violetas', 'Violetas'], ['rosas', 'Rosas']
  ];

  // Familia de un color (hex). Todo lo que se ve más oscuro que DARK_L (luminosidad OKLab;
  // 0,30 es un gris de 47) va a los negros aunque tenga tono: un contorno oscuro con tinte
  // es un negro. Un oscuro que aún se ve de color, como un verde profundo, sigue en su tono.
  const DARK_L = 0.30;
  function colorFamily(hex) {
    const rgb = hexToRgb(hex);
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    if (rgbToOklab(rgb)[0] < DARK_L) return 'negros';
    if (isLowChroma(hsl)) return hsl.l < 20 ? 'negros' : hsl.l >= 85 ? 'blancos' : 'grises';
    const h = hsl.h;
    if (h >= 15 && h < 60 && hsl.l < 45) return 'cafes';
    if (h < 15 || h >= 345) return 'rojos';
    if (h < 45) return 'naranjas';
    if (h < 70 && hsl.l < 45) return 'verdes';
    if (h < 70) return 'amarillos';
    if (h < 165) return 'verdes';
    if (h < 200) return 'cianes';
    if (h < 260) return 'azules';
    if (h < 300) return 'violetas';
    return 'rosas';
  }

  // Paleta final a partir de los tokens de paletteFromColors:
  // 1. Con `levels`, los niveles se aplican al color de cada token automático.
  // 2. Los tokens que acaban con el mismo color se funden en uno.
  // 3. En cada familia con límite en `familyLimits`, se funden los dos colores más parecidos
  //    (OKLab) hasta quedar en el límite; sobrevive el color del que cubre más celdas.
  // Los tokens manuales no cambian de color ni se funden. Devuelve:
  // - tokens: los tokens finales (id y datos del token original con más celdas, color final,
  //   familia, `members` = tokens originales que reúne);
  // - match: una entrada por token original con el id y el color de su token final y su
  //   color original en `matchHex`, para que voteGrid lleve cada celda al token final de su
  //   color original;
  // - families: por familia presente, cuántos colores tiene antes de reducir y cuántos quedan.
  function refinePalette(tokens, { levels = null, familyLimits = {} } = {}) {
    const byHex = new Map();
    const groups = [];
    tokens.forEach(t => {
      const manual = t.source === 'manual';
      const hex = manual ? t.hex : rgbToHex(applyLevels(hexToRgb(t.hex), levels));
      const same = !manual && byHex.get(hex);
      if (same) {
        same.members.push(t);
        same.count += t.count || 0;
        if ((t.count || 0) > (same.rep.count || 0)) same.rep = t;
        return;
      }
      const g = { hex, members: [t], count: t.count || 0, rep: t, manual };
      if (!manual) byHex.set(hex, g);
      groups.push(g);
    });
    groups.forEach(g => {
      const rgb = hexToRgb(g.hex);
      g.hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
      g.lab = rgbToOklab(rgb);
      g.family = colorFamily(g.hex);
    });

    const families = [];
    for (const [key, label] of FAMILIES) {
      const live = groups.filter(g => g.family === key);
      if (!live.length) continue;
      const auto = live.filter(g => !g.manual);
      const available = auto.length;
      const limit = clamp(Math.round(familyLimits[key] ?? available), 1, Math.max(1, available));
      while (auto.length > limit) {
        let bi = 0, bj = 1, bd = Infinity;
        for (let i = 0; i < auto.length; i++) {
          for (let j = i + 1; j < auto.length; j++) {
            const a = auto[i].lab, b = auto[j].lab;
            const d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
            if (d < bd) { bd = d; bi = i; bj = j; }
          }
        }
        const [keep, gone] = auto[bi].count >= auto[bj].count ? [auto[bi], auto[bj]] : [auto[bj], auto[bi]];
        keep.members.push(...gone.members);
        keep.count += gone.count;
        auto.splice(auto.indexOf(gone), 1);
        groups.splice(groups.indexOf(gone), 1);
      }
      families.push({ key, label, available, count: auto.length });
    }

    const out = groups.map(g => ({
      ...g.rep, hex: g.hex, hsl: g.hsl, count: g.count, family: g.family,
      hueColumn: g.manual ? g.rep.hueColumn : paletteColumn(g.hsl, 'Brutal'),
      lightnessRow: Math.floor(g.hsl.l / 10),
      members: g.members.map(m => ({ id: m.id, hex: m.hex, hsl: m.hsl }))
    }));
    const match = out.flatMap(t => t.members.map(m => ({ id: t.id, hex: t.hex, hsl: t.hsl, matchHex: m.hex })));
    return { tokens: out, match, families };
  }

  // ---- Antes del voto: el SelfToken se corrige con los pixeles de la imagen ----
  // Dos reglas que miran dentro de cada celda antes de que voten los vecinos. Todo se mide en
  // celdas de la rejilla de la imagen (sus cortes), nunca en un número fijo de pixeles:
  //
  // 1. Reacomodo 0.5×. Una línea de una celda de grueso que cae a media celda entre dos celdas
  //    vecinas (la mitad en cada una) se lleva entera a la que ocupa más, la misma en todo el
  //    tramo. La otra celda, si tenía la línea, toma lo que hay en ella sin la línea.
  // 2. Respaldo de tono. Un token de color no vale para una celda si sus pixeles con color
  //    tienen otro tono (un café sobre una celda verde azulada oscura): se usa el token más
  //    cercano que esos pixeles no contradigan.
  //
  // REALIGN.minCell: con celdas de menos pixeles no hay media celda que medir y el reacomodo no
  // corre. minContrast es distancia OKLab y sameColor, ΔE de CIELAB; los demás valores de
  // REALIGN son fracciones de celda. Los de HUE_SUPPORT son croma OKLab,
  // grados de tono y fracciones de pixeles.
  const REALIGN = { minCell: 10, minFill: 0.5, minThick: 0.5, maxThick: 1.4, minSide: 0.25, minContrast: 0.1, sameColor: 6 };
  const HUE_SUPPORT = { pixelChroma: 0.02, tokenChroma: 0.03, tol: 45, share: 0.1, altShare: 0.5, minColor: 0.15, maxExtra: 0.07 };

  const labDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  // CIELAB (D65), solo para decidir si dos colores son casi iguales: OKLab separa mucho los muy
  // oscuros (#000000 y #050607 quedan a 0.12, más que un negro y un café), CIELAB no.
  const rgbToCielab = ({ r, g, b }) => {
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const [R, G, B] = [lin(r), lin(g), lin(b)];
    const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
    const fx = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
    const fy = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
    const fz = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  };
  const hueOfLab = (lab) => ({ C: Math.hypot(lab[1], lab[2]), h: (Math.atan2(lab[2], lab[1]) * 180 / Math.PI + 360) % 360 });
  const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  // colors: ColorPromedioPixel por celda (con niveles si se aplican a la imagen).
  // pixels: { data, width, height, cutsX, cutsY, levels } de la imagen que se reconstruyó.
  // Devuelve Map índice de celda → [{ kind: 'reacomodo' | 'tono', token, reason }], en orden.
  // linePalette: 'reference' (por defecto) busca las líneas con la paleta de referencia; 'own',
  // con la paleta que se pasa.
  // classified (opcional): el token más cercano de cada celda en `match || tokens`, si ya se
  // calculó (voteGrid lo pasa para no clasificar dos veces).
  function selfTokenFixes(colors, rows, cols, { tokens, match, pixels, realign = true, hue = true, realignOptions = {}, hueOptions = {}, linePalette = 'reference', classified = null }) {
    const fixes = new Map();
    if (!pixels || !tokens.length || (!realign && !hue)) return fixes;
    const R = { ...REALIGN, ...realignOptions }, Hs = { ...HUE_SUPPORT, ...hueOptions };
    const { data, width, height, cutsX, cutsY, levels } = pixels;
    const classify = match || tokens;
    const byId = new Map(tokens.map(t => [t.id, t]));
    const tokenLab = new Map(tokens.map(t => [t.id, rgbToOklab(hexToRgb(t.hex))]));
    const hexOf = (id) => byId.get(id)?.hex || id;
    const cx = (c) => cutsX ? Math.floor(cutsX[c]) : Math.round(c * width / cols);
    const cy = (r) => cutsY ? Math.floor(cutsY[r]) : Math.round(r * height / rows);
    const pixelRgb = (x, y) => {
      const k = (y * width + x) * 4, a = data[k + 3] / 255;
      const rgb = { r: data[k] * a + 255 * (1 - a), g: data[k + 1] * a + 255 * (1 - a), b: data[k + 2] * a + 255 * (1 - a) };
      return levels ? applyLevels(rgb, levels) : rgb;
    };
    // Las líneas se buscan con la paleta de referencia (la de compresión por defecto, sacada de
    // los mismos colores) y no con la del usuario: con una paleta de muchos colores el negro de
    // una línea se reparte entre varios negros casi iguales y ninguno domina. Lo que se decide
    // se traduce después al token más cercano de la paleta del usuario.
    // Con celdas de menos de R.minCell pixeles el reacomodo no corre y la paleta de las líneas
    // no se usa: no se calcula (es tan cara como la paleta automática).
    const doRealign = realign && Math.min(width / cols, height / rows) >= R.minCell;
    let lineTokens = tokens, lineClassify = classify;
    if (doRealign && linePalette === 'reference') {
      const ref = refinePalette(paletteFromColors(colors, { ...DEFAULT_PALETTE, manualTokens: [], removedByUser: [] }).recommendedTokens, {});
      // Los tokens del usuario sin parecido en la de referencia también cuentan: una línea que
      // siempre cae a media celda no deja ninguna celda de su color en los promedios.
      // Entre ellos, uno por grupo de casi iguales (el más usado), por la misma razón.
      const refLabs = ref.tokens.map(t => rgbToOklab(hexToRgb(t.hex)));
      const extra = [];
      for (const t of [...tokens].sort((a, b) => (b.count || 0) - (a.count || 0))) {
        const l = rgbToOklab(hexToRgb(t.hex));
        if (refLabs.every(q => labDist(l, q) > R.minContrast)) { extra.push(t); refLabs.push(l); }
      }
      lineTokens = [...ref.tokens, ...extra]; lineClassify = [...(ref.match || ref.tokens), ...extra];
    }
    const lineHex = new Map(lineTokens.map(t => [t.id, t.hex]));
    const lineLab = new Map(lineTokens.map(t => [t.id, rgbToOklab(hexToRgb(t.hex))]));
    // Al buscar líneas, los tokens casi iguales (a menos de R.sameColor ΔE) son un solo color, el
    // del más usado: una línea pintada con dos negros casi iguales sigue siendo una línea.
    const seedOf = new Map(), seeds = [];
    const cielab = new Map(lineTokens.map(t => [t.id, rgbToCielab(hexToRgb(t.hex))]));
    for (const t of [...lineTokens].sort((a, b) => (b.count || 0) - (a.count || 0) || (a.id < b.id ? -1 : 1))) {
      const l = cielab.get(t.id);
      let best = null, bd = Infinity;
      for (const s of seeds) { const d = labDist(l, cielab.get(s)); if (d < bd) { bd = d; best = s; } }
      if (best !== null && bd <= R.sameColor) seedOf.set(t.id, best);
      else { seeds.push(t.id); seedOf.set(t.id, t.id); }
    }
    const toUser = new Map(), toLine = new Map();
    const userOf = (id) => { if (!toUser.has(id)) toUser.set(id, closestToken(classify, hexToRgb(lineHex.get(id))).id); return toUser.get(id); };
    const lineOf = (id) => { if (!toLine.has(id)) toLine.set(id, seedOf.get(closestToken(lineClassify, hexToRgb(hexOf(id))).id)); return toLine.get(id); };
    // Token (de la paleta de las líneas) de cada pixel, calculado solo cuando hace falta y una
    // sola vez por color.
    const ids = tokens.map(t => t.id);
    const lineIds = lineTokens.map(t => t.id);
    const idIndex = new Map(lineIds.map((id, i) => [id, i]));
    const pixTok = new Int16Array(width * height).fill(-1);
    const byColor = new Map();
    const colorKey = (k) => ((data[k] << 16) | (data[k + 1] << 8) | data[k + 2]) * 256 + data[k + 3];
    const pixelToken = (x, y) => {
      const k = y * width + x;
      if (pixTok[k] < 0) {
        const ck = colorKey(k * 4);
        let t = byColor.get(ck);
        if (t === undefined) byColor.set(ck, t = idIndex.get(seedOf.get(closestToken(lineClassify, pixelRgb(x, y)).id)));
        pixTok[k] = t;
      }
      return lineIds[pixTok[k]];
    };
    const labByColor = new Map();
    const pixelLab = (x, y) => {
      const ck = colorKey((y * width + x) * 4);
      let lab = labByColor.get(ck);
      if (!lab) labByColor.set(ck, lab = rgbToOklab(pixelRgb(x, y)));
      return lab;
    };
    const state = classified ? classified.slice() : colors.map(c => closestToken(classify, c).id);
    // reason es el texto en español; info lleva los datos para escribirlo en otro idioma.
    const note = (i, kind, token, reason, info) => {
      if (!fixes.has(i)) fixes.set(i, []);
      fixes.get(i).push({ kind, token, reason, info });
      state[i] = token;
    };

    if (doRealign) realignLines();
    if (hue) hueSupport();
    return fixes;

    function realignLines() {
      // Lo que hay en una celda sin la línea: el token de la mediana de sus pixeles fuera de la
      // banda de la línea y de un pixel de borde a cada lado (el borde suavizado es una mezcla).
      const rest = (r, c, dir, lo, hi) => {
        const ch = [[], [], []];
        for (let y = cy(r); y < cy(r + 1); y++) {
          for (let x = cx(c); x < cx(c + 1); x++) {
            const p = dir === 'h' ? y : x;
            if (p >= lo - 1 && p <= hi + 1) continue;
            const rgb = pixelRgb(x, y);
            ch[0].push(rgb.r); ch[1].push(rgb.g); ch[2].push(rgb.b);
          }
        }
        if (!ch[0].length) return null;
        const med = v => { v.sort((p, q) => p - q); return v[v.length >> 1]; };
        const rgb = { r: med(ch[0]), g: med(ch[1]), b: med(ch[2]) };
        return { line: seedOf.get(closestToken(lineClassify, rgb).id), user: closestToken(classify, rgb).id };
      };
      const found = [];
      for (const dir of ['h', 'v']) {
        for (let r = 0; r < rows - (dir === 'h' ? 1 : 0); r++) {
          for (let c = 0; c < cols - (dir === 'v' ? 1 : 0); c++) {
            const ra = r, ca = c, rb = dir === 'h' ? r + 1 : r, cb = dir === 'v' ? c + 1 : c;
            const x0 = cx(ca), x1 = cx(cb + 1), y0 = cy(ra), y1 = cy(rb + 1);
            const edge = dir === 'h' ? cy(rb) : cx(cb);
            const [p0, p1, q0, q1] = dir === 'h' ? [y0, y1, x0, x1] : [x0, x1, y0, y1];
            if (edge - p0 < 2 || p1 - edge < 2 || q1 - q0 < 2) continue;
            const at = (p, q) => pixelToken(dir === 'h' ? q : p, dir === 'h' ? p : q);
            // Filtro rápido: si a un cuarto de cada celda y en el borde, en tres puntos a lo largo,
            // todo es el mismo token, por aquí no pasa ninguna línea.
            const pa = Math.floor(p0 + (edge - p0) / 4), pb = Math.floor(p1 - 1 - (p1 - edge) / 4);
            const e = at(edge, (q0 + q1) >> 1);
            let flat = true;
            for (const q of [q0 + ((q1 - q0) >> 2), (q0 + q1) >> 1, q1 - 1 - ((q1 - q0) >> 2)]) {
              if (at(pa, q) !== e || at(edge, q) !== e || at(pb, q) !== e) { flat = false; break; }
            }
            if (flat) continue;
            // Candidato: el token que domina una franja de un cuarto de celda a cada lado del borde.
            const quarter = Math.max(1, Math.round((p1 - p0) / 8));
            const strip = new Map();
            for (let p = edge - quarter; p < edge + quarter; p++) for (let q = q0; q < q1; q++) { const t = at(p, q); strip.set(t, (strip.get(t) || 0) + 1); }
            const [X, xn] = [...strip].sort((u, w) => w[1] - u[1])[0];
            if (xn < 0.5 * 2 * quarter * (q1 - q0)) continue;
            // Perfil de la línea a través del borde: las filas (o columnas) de pixeles donde domina.
            let lo = -1, hi = -1, gap = false;
            for (let p = p0; p < p1; p++) {
              let hit = 0;
              for (let q = q0; q < q1; q++) if (at(p, q) === X) hit++;
              if (hit / (q1 - q0) >= R.minFill) {
                if (lo < 0) lo = p; else if (p !== hi + 1) gap = true;
                hi = p;
              }
            }
            if (lo < 0 || gap) continue;                          // sin línea, o con huecos
            if (lo <= p0 || hi >= p1 - 1) continue;              // toca el lado lejano: es una mancha
            if (lo >= edge || hi < edge) continue;               // no cruza el borde
            const cell = (p1 - p0) / 2, thick = hi - lo + 1;
            if (thick > R.maxThick * cell || thick < R.minThick * cell) continue; // no es de una celda de grueso
            const fa = (edge - lo) / (edge - p0), fb = (hi - edge + 1) / (p1 - edge);
            // Casi toda en una celda: no hay nada que reacomodar si esa celda ya tiene el color de
            // la línea. Si no lo tiene (una línea fina que no llega a la mitad de la celda), se le da.
            if (Math.min(fa, fb) < R.minSide && lineOf(state[fa > fb ? ra * cols + ca : rb * cols + cb]) === X) continue;
            const restA = rest(ra, ca, dir, lo, hi), restB = rest(rb, cb, dir, lo, hi);
            if (!restA || !restB) continue;
            // Una línea de verdad destaca de lo que tiene a los dos lados.
            const contrast = Math.min(labDist(lineLab.get(X), lineLab.get(restA.line)), labDist(lineLab.get(X), lineLab.get(restB.line)));
            if (contrast < R.minContrast) continue;
            found.push({ dir, a: ra * cols + ca, b: rb * cols + cb, X, fa, fb, restA, restB, contrast, k: dir === 'h' ? r : c, t: dir === 'h' ? c : r });
          }
        }
      }
      // Tramos: mismo borde, dirección y token, contiguos a lo largo de la línea.
      found.sort((p, q) => p.dir.localeCompare(q.dir) || p.k - q.k || p.X.localeCompare(q.X) || p.t - q.t);
      const runs = [];
      for (const f of found) {
        const run = runs[runs.length - 1], last = run && run[run.length - 1];
        if (last && last.dir === f.dir && last.k === f.k && last.X === f.X && last.t === f.t - 1) run.push(f);
        else runs.push([f]);
      }
      // Primero los tramos que más contrastan: si dos líneas se disputan una celda, decide la
      // que más destaca, y una celda ya decidida no recibe el color que esa línea le quitó.
      const strength = run => run.reduce((s, f) => s + f.contrast, 0) / run.length;
      runs.sort((p, q) => strength(q) - strength(p));
      const decided = new Set(), forbid = new Map();
      for (const run of runs) {
        const sa = run.reduce((s, f) => s + f.fa, 0) / run.length, sb = run.reduce((s, f) => s + f.fb, 0) / run.length;
        const toA = sa > sb;
        const axis = run[0].dir === 'h' ? 'fila' : 'columna', k = run[0].k;
        const span = `${run[0].dir === 'h' ? 'columnas' : 'filas'} ${run[0].t + 1}–${run[run.length - 1].t + 1}`;
        const Xu = userOf(run[0].X);
        const where = `línea ${hexOf(Xu)} a media celda entre ${axis}s ${k + 1} y ${k + 2} (${span}; ${Math.round(sa * 100)} % y ${Math.round(sb * 100)} %)`;
        const info = { dir: run[0].dir, line: hexOf(Xu), a: k + 1, b: k + 2, from: run[0].t + 1, to: run[run.length - 1].t + 1, shareA: Math.round(sa * 100), shareB: Math.round(sb * 100) };
        for (const f of run) {
          const [owner, other, otherRest] = toA ? [f.a, f.b, f.restB] : [f.b, f.a, f.restA];
          // forbid y las comparaciones van en tokens de la paleta de las líneas.
          const free = (i, t) => !decided.has(i) && !(forbid.get(i) || new Set()).has(t);
          if (lineOf(state[owner]) !== f.X && free(owner, f.X)) note(owner, 'reacomodo', Xu, `Reacomodo 0.5×: ${where}; va en esta ${axis}.`, { ...info, here: true });
          decided.add(owner);
          if (lineOf(state[other]) === f.X && free(other, otherRest.line)) note(other, 'reacomodo', otherRest.user, `Reacomodo 0.5×: ${where}; va en la ${axis} vecina y aquí queda lo que hay sin ella.`, { ...info, here: false });
          if (!forbid.has(other)) forbid.set(other, new Set());
          forbid.get(other).add(f.X);
          decided.add(other);
        }
      }
    }

    function hueSupport() {
      const cellHues = new Map();
      const huesOf = (i) => {
        if (cellHues.has(i)) return cellHues.get(i);
        const r = Math.floor(i / cols), c = i % cols;
        const hues = [];
        let n = 0, ma = 0, mb = 0;
        const yEnd = Math.min(height, Math.max(cy(r) + 1, cy(r + 1))), xEnd = Math.min(width, Math.max(cx(c) + 1, cx(c + 1)));
        for (let y = cy(r); y < yEnd; y++) {
          for (let x = cx(c); x < xEnd; x++) {
            const lab = pixelLab(x, y), { C, h } = hueOfLab(lab);
            n++; ma += lab[1]; mb += lab[2];
            if (C >= Hs.pixelChroma) hues.push(h);
          }
        }
        const res = { n, hues, own: hueOfLab([0, ma / Math.max(1, n), mb / Math.max(1, n)]) };
        cellHues.set(i, res);
        return res;
      };
      // Qué parte de los pixeles con color de la celda tiene el tono del token. Un token casi
      // neutro, o una celda casi sin pixeles con color, no se contradicen: cuentan como 1.
      const tokenHue = new Map();
      const hueOfToken = (id) => { let t = tokenHue.get(id); if (!t) tokenHue.set(id, t = hueOfLab(tokenLab.get(id))); return t; };
      const support = (i, id) => {
        const t = hueOfToken(id);
        if (t.C < Hs.tokenChroma) return 1;
        const { n, hues } = huesOf(i);
        if (hues.length < Hs.minColor * n) return 1;
        let near = 0;
        for (let k = 0; k < hues.length; k++) if (hueGap(hues[k], t.h) <= Hs.tol) near++;
        return near / hues.length;
      };
      // El reemplazo pide más: que tenga el tono propio de la celda (el de su color medio) o el de
      // al menos la mitad de sus pixeles con color. Con ruido de color, el 10 % lo junta cualquier
      // tono y saldrían verdes o rojos sobre un gris.
      const allowed = (i, id) => {
        const t = hueOfToken(id);
        if (t.C < Hs.tokenChroma) return true;
        const { n, hues, own } = huesOf(i);
        if (hues.length < Hs.minColor * n) return true;
        return (own.C >= Hs.pixelChroma && hueGap(t.h, own.h) <= Hs.tol) || support(i, id) >= Hs.altShare;
      };
      for (let i = 0; i < state.length; i++) {
        const tok = state[i];
        if (support(i, tok) >= Hs.share) continue;
        const p = rgbToOklab(colors[i]);
        const alt = ids.filter(t => t !== tok && allowed(i, t))
          .sort((a, b) => labDist(p, tokenLab.get(a)) - labDist(p, tokenLab.get(b)))[0];
        // Si el reemplazo queda mucho más lejos del color de la celda, es peor el remedio.
        if (!alt || labDist(p, tokenLab.get(alt)) > labDist(p, tokenLab.get(tok)) + Hs.maxExtra) continue;
        const { n, hues } = huesOf(i);
        note(i, 'tono', alt, `Respaldo de tono: ${hexOf(tok)} (tono ${Math.round(hueOfLab(tokenLab.get(tok)).h)}°) era el más cercano, pero de los ${hues.length} de ${n} pixeles con color de la celda menos del ${Math.round(Hs.share * 100)} % tiene un tono a ±${Hs.tol}° de él.`,
          { token: hexOf(tok), hue: Math.round(hueOfLab(tokenLab.get(tok)).h), colored: hues.length, n, share: Math.round(Hs.share * 100), tol: Hs.tol });
      }
    }
  }

  function sharedSelfToken(a, b) {
    if (!a || !b) return null;
    return a.selfToken === b.selfToken ? a.selfToken : null;
  }

  // SelfToken → BonusTokens → votos por capa, desde los ColorPromedioPixel (fila a fila).
  // Cambiar la paleta o los pesos no requiere volver a muestrear. overrides: Map
  // 'fila,col' → hex. Devuelve la lista de pixeles.
  // `locked` (opcional): claves "fila,col" de celdas protegidas. Su resultado final es su
  // SelfToken, sin capas de voto; siguen aportando su SelfToken a los vecinos.
  // `match` (opcional, de refinePalette): con qué se clasifica el color de cada celda. Un
  // override se clasifica siempre contra el color final de los tokens.
  // `pixels` (opcional): la imagen reconstruida ({ data, width, height, cutsX, cutsY, levels }).
  // Con ella, el reacomodo 0.5× y el respaldo de tono corrigen el SelfToken antes del voto
  // (settings.enableRealign, settings.enableHueSupport); las celdas retocadas o protegidas no
  // se corrigen. `fixCache` (opcional): objeto donde se guardan esas correcciones mientras no
  // cambien la paleta, la imagen ni esas dos opciones.
  function voteGrid(colors, rows, cols, { overrides, tokens, settings, locked, match, pixels, fixCache }) {
    const byId = new Map(tokens.map(t => [t.id, t]));
    const realign = settings.enableRealign !== false, hue = settings.enableHueSupport !== false;
    // Token más cercano del color de cada celda; las celdas retocadas se clasifican aparte.
    const classified = colors.map(c => closestToken(match || tokens, c).id);
    let fixes = null;
    if (pixels && (realign || hue)) {
      const c = fixCache;
      if (c && c.tokens === tokens && c.match === match && c.pixels === pixels && c.colors === colors && c.realign === realign && c.hue === hue) {
        fixes = c.fixes;
      } else {
        fixes = selfTokenFixes(colors, rows, cols, { tokens, match, pixels, realign, hue, classified });
        if (c) Object.assign(c, { tokens, match, pixels, colors, realign, hue, fixes });
      }
    }
    const grid = [];
    const getPixel = (row, col) => (row < 0 || col < 0 || row >= rows || col >= cols ? null : grid[row * cols + col] || null);
    const tokenDistance = (a, b) => hslDistance(byId.get(a).hsl, byId.get(b).hsl);

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const id = 'Pix' + String(row * cols + col + 1).padStart(3, '0');
        const avg = colors[row * cols + col];
        const overrideColorPixel = (overrides && overrides.get(row + ',' + col)) || null;
        const source = overrideColorPixel ? hexToRgb(overrideColorPixel) : avg;
        const colorToken = overrideColorPixel ? closestToken(tokens, source).id : classified[row * cols + col];
        const fix = !overrideColorPixel && fixes && !(locked && locked.has(row + ',' + col)) ? fixes.get(row * cols + col) : null;
        const selfToken = fix ? fix[fix.length - 1].token : colorToken;
        grid.push({
          id,
          row,
          col,
          colorPromedioPixel: avg,
          overrideColorPixel,
          colorToken,
          selfFixes: fix || null,
          selfToken,
          bonusVertical: false,
          bonusHorizontal: false,
          bonusDiagonalDescendente: false,
          bonusDiagonalAscendente: false,
          bonusTokens: { vertical: null, horizontal: null, diagDesc: null, diagAsc: null },
          confidence: 0,
          finalToken: selfToken,
          results: {}
        });
      }
    }

    for (const pixel of grid) {
      const r = pixel.row;
      const c = pixel.col;
      const vertical = sharedSelfToken(getPixel(r - 1, c), getPixel(r + 1, c));
      const horizontal = sharedSelfToken(getPixel(r, c - 1), getPixel(r, c + 1));
      const diagDesc = sharedSelfToken(getPixel(r - 1, c - 1), getPixel(r + 1, c + 1));
      const diagAsc = sharedSelfToken(getPixel(r - 1, c + 1), getPixel(r + 1, c - 1));
      pixel.bonusTokens = { vertical, horizontal, diagDesc, diagAsc };
      pixel.bonusVertical = Boolean(vertical);
      pixel.bonusHorizontal = Boolean(horizontal);
      pixel.bonusDiagonalDescendente = Boolean(diagDesc);
      pixel.bonusDiagonalAscendente = Boolean(diagAsc);
    }

    const vote = (pixel, layers) => computeVote(pixel, layers, settings, getPixel, tokenDistance);
    // Las capas intermedias (self, bonuses, chains, diagonals) solo las lee el inspector de una
    // celda: se calculan la primera vez que se piden. El voto solo depende de los SelfToken y
    // BonusTokens de la rejilla, que ya no cambian, así que el resultado es el mismo.
    const LAYERS = {
      self: { cardinal: false, chain: false, diagonal: false, respectToggles: false },
      bonuses: { cardinal: true, chain: false, diagonal: false, respectToggles: false },
      chains: { cardinal: true, chain: true, diagonal: false, respectToggles: false },
      diagonals: { cardinal: true, chain: true, diagonal: true, respectToggles: false }
    };
    class Results {
      constructor(pixel) { this.pixel = pixel; this.final = null; }
      get self() { return this._self || (this._self = vote(this.pixel, LAYERS.self)); }
      get bonuses() { return this._bonuses || (this._bonuses = vote(this.pixel, LAYERS.bonuses)); }
      get chains() { return this._chains || (this._chains = vote(this.pixel, LAYERS.chains)); }
      get diagonals() { return this._diagonals || (this._diagonals = vote(this.pixel, LAYERS.diagonals)); }
    }
    for (const pixel of grid) {
      pixel.results = new Results(pixel);
      pixel.results.final = locked && locked.has(pixel.row + ',' + pixel.col) ? pixel.results.self : vote(pixel, {
        cardinal: settings.enableCardinal,
        chain: settings.enableCardinal && settings.enableChain,
        diagonal: settings.enableDiagonal,
        respectToggles: true
      });
      pixel.finalToken = pixel.results.final.token;
      pixel.confidence = pixel.results.final.confidence;
    }
    return grid;
  }

  // Lee una paleta .gpl (GIMP: "R G B nombre" por línea) o cualquier texto con colores
  // #rrggbb / rrggbb (.hex, .txt, JSON). Devuelve hex en minúsculas, sin repetir.
  function parsePaletteText(text) {
    const hexes = [];
    if (/^GIMP Palette/.test(text)) {
      text.split(/\r?\n/).forEach(line => {
        const m = line.match(/^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/);
        if (m) hexes.push('#' + m.slice(1, 4).map(v => Math.min(255, Number(v)).toString(16).padStart(2, '0')).join(''));
      });
    } else {
      (text.match(/(?<![0-9a-f])#?[0-9a-f]{6}(?![0-9a-f])/gi) || []).forEach(v => hexes.push('#' + v.replace('#', '').toLowerCase()));
    }
    return [...new Set(hexes)].slice(0, 256);
  }

  // Valores por defecto de la app (pesos de pixel-forge-spec.md, sección 6).
  const DEFAULT_PALETTE = { hueGranularity: 'Brutal', compressionAggression: 66 };
  // Niveles por defecto: los dos puntos un poco despegados de los extremos, para que los
  // casi negros y los casi blancos queden en un solo negro y un solo blanco. target: dónde se
  // aplican, 'image' (colores de las celdas, antes de la paleta) o 'palette' (tokens).
  const DEFAULT_LEVELS = { black: 0, white: 255, target: 'image' };
  const DEFAULT_SETTINGS = {
    enableCardinal: true,
    enableChain: true,
    enableDiagonal: true,
    enableTopologyGuard: true,
    enableAccentGuard: true,
    enableRealign: true,
    enableHueSupport: true,
    selfWeight: 60,
    bonusWeight: 20,
    chainWeight: 5,
    diagonalWeight: 20,
    diagonalReinforcement: 5
  };

  return {
    clamp, mod, rgbToHex, hexToRgb, rgbToHsl, rgbToOklab, oklabToRgb, hslChroma, hslDistance, kMeansHsl, computeVote,
    cellColors, artRgba, detectAndReconstruct, paletteColumn, makeToken, paletteFromColors, closestToken, tokenDistanceOklab,
    applyLevels, colorFamily, refinePalette, FAMILIES, selfTokenFixes, REALIGN, HUE_SUPPORT,
    voteGrid, parsePaletteText, DEFAULT_PALETTE, DEFAULT_SETTINGS, DEFAULT_LEVELS
  };
})();

if (typeof module !== 'undefined') module.exports = PixelForgeCore;
