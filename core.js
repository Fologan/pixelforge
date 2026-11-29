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

  function averageHue(values) {
    let x = 0, y = 0;
    values.forEach(v => {
      const rad = v.h * Math.PI / 180;
      const weight = Math.max(0.001, hslChroma(v));
      x += Math.cos(rad) * weight;
      y += Math.sin(rad) * weight;
    });
    return mod(Math.atan2(y, x) * 180 / Math.PI, 360);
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
      points.forEach((p, idx) => {
        let best = 0;
        let bestD = Infinity;
        centers.forEach((c, ci) => {
          const d = hslDistance(p.hsl, c);
          if (d < bestD) { bestD = d; best = ci; }
        });
        assignments[idx] = best;
        buckets[best].push(p);
      });
      centers = buckets.map((bucket, ci) => {
        if (!bucket.length) return centers[ci];
        const h = averageHue(bucket.map(p => p.hsl));
        const chroma = bucket.reduce((sum, p) => sum + hslChroma(p.hsl), 0) / bucket.length;
        const s = bucket.reduce((sum, p) => sum + p.hsl.s, 0) / bucket.length;
        const l = bucket.reduce((sum, p) => sum + p.hsl.l, 0) / bucket.length;
        return { h, s, l, c: chroma };
      });
    }

    const buckets = Array.from({ length: k }, () => []);
    points.forEach((p, idx) => buckets[assignments[idx]].push(p));
    const meanRgb = (bucket) => ({
      r: bucket.reduce((sum, p) => sum + p.rgb.r, 0) / bucket.length,
      g: bucket.reduce((sum, p) => sum + p.rgb.g, 0) / bucket.length,
      b: bucket.reduce((sum, p) => sum + p.rgb.b, 0) / bucket.length
    });
    return buckets.map((bucket, ci) => ({ hsl: centers[ci], rgb: meanRgb(bucket), count: bucket.length })).filter(c => c.count > 0);
  }

  function addVote(votes, tokenId, weight, reason) {
    if (!tokenId || weight <= 0) return;
    if (!votes.has(tokenId)) votes.set(tokenId, { token: tokenId, weight: 0, reasons: [] });
    const v = votes.get(tokenId);
    v.weight += weight;
    v.reasons.push({ reason, weight });
  }

  function computeVote(pixel, layers, settings, getPixel) {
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
    // Apoyo neto: peso del ganador menos el peso de los tokens que votaron en contra.
    const opposingWeight = ranked.slice(1).reduce((sum, v) => sum + v.weight, 0);
    return {
      token: ranked[0].token,
      confidence: clamp(Math.round(ranked[0].weight - opposingWeight), 0, 100),
      votes: ranked
    };
  }

  return { clamp, mod, rgbToHex, hexToRgb, rgbToHsl, hslChroma, hslDistance, kMeansHsl, computeVote };
})();

if (typeof module !== 'undefined') module.exports = PixelForgeCore;
