// Detección del grid de pseudo-pixeles y reconstrucción a un pixel real por celda.
// Script clásico: en el navegador expone PixelForgeGrid; en Node se importa con require().
// Sin DOM, sin estado global, determinista. Entrada: RGBA en typed arrays.
const PixelForgeGrid = (() => {
  'use strict';

  const MAX_PIXELS = 4000000;
  // Reconstrucción: colores de 2 celdas o menos se ajustan al frecuente más cercano
  // (L∞ ≤ 20) o, si son mezcla de dos de los 24 más usados (residuo ≤ 3), al extremo
  // más cercano (L∞ ≤ 48), salvo si alguna de sus celdas tiene el núcleo plano en la
  // fuente (desviación < 10). Un color de más celdas también se trata así si ninguna de
  // ellas tiene el núcleo plano (desviación < 12). Ver snapRareColors.
  const RARE_COUNT = 2, RARE_DISTANCE = 20, BLEND_RESIDUAL = 3, BLEND_TOP = 24, BLEND_DISTANCE = 48, RARE_MIN_SPREAD = 10, MIXED_MAX_SPREAD = 12;
  // Fase local: teselas de al menos 3 celdas (unas 8 por lado); una tesela se desplaza
  // solo si baja la varianza de sus celdas a menos del 30 %, y un tramo de fila o columna
  // (dos teselas de largo) si la baja a menos del 50 %. Ver localShifts.
  const SHIFT_TILES = 8, SHIFT_MIN_CELLS = 3, SHIFT_GAIN = 0.7, STRIP_TILES = 2, STRIP_GAIN = 0.5;

  // Canales de trabajo: luma y dos oponentes de color, premultiplicados por alfa;
  // si la imagen tiene transparencia, el alfa es un canal más.
  function toChannels(rgba, width, height) {
    const n = width * height;
    let hasAlpha = false;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { hasAlpha = true; break; }
    const count = hasAlpha ? 4 : 3;
    const channels = Array.from({ length: count }, () => new Float32Array(n));
    const [lum, rg, yb, al] = channels;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const a = rgba[p + 3] / 255;
      const r = rgba[p] * a, g = rgba[p + 1] * a, b = rgba[p + 2] * a;
      lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      rg[i] = 0.5 * (r - g);
      yb[i] = 0.25 * (r + g) - 0.5 * b;
      if (al) al[i] = rgba[p + 3];
    }
    return channels;
  }

  function transpose(channels, width, height) {
    // Por bloques de 32×32: escrituras locales en memoria.
    return channels.map(src => {
      const dst = new Float32Array(src.length);
      for (let y0 = 0; y0 < height; y0 += 32) for (let x0 = 0; x0 < width; x0 += 32) {
        const y1 = Math.min(height, y0 + 32), x1 = Math.min(width, x0 + 32);
        for (let y = y0; y < y1; y++) { const row = y * width; for (let x = x0; x < x1; x++) dst[x * height + y] = src[row + x]; }
      }
      return dst;
    });
  }

  // Rejilla logarítmica de pasos candidatos.
  function stepGrid(minStep, maxStep, ratio) {
    const steps = [];
    for (let s = minStep; s <= maxStep; s *= ratio) steps.push(s);
    return steps;
  }

  // Generador pseudoaleatorio con semilla (mulberry32): toda aleatoriedad es reproducible.
  function seededRandom(seed) {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6D2B79F5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // k-means (k-means++ con semilla) sobre el histograma de color: cada pixel cae en
  // una caja de 5 bits por canal (3 de alfa si hay transparencia); el k-means corre
  // sobre las cajas ocupadas, pesadas por su número de pixeles, y la etiqueta de cada
  // pixel sale de la tabla de su caja. Coste lineal en pixeles y casi nulo por centro.
  function quantize(channels, k, seed = 1, rgba = null) {
    const n = channels[0].length, dims = channels.length;
    const key = new Int32Array(n);
    const alphaBits = dims === 4 ? 3 : 0;
    const slots = 1 << (15 + alphaBits);
    const slotOf = new Int32Array(slots).fill(-1);
    const sums = [], counts = [];
    let m = 0;
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      let kk;
      if (rgba) {
        kk = ((rgba[p] >> 3) << 10) | ((rgba[p + 1] >> 3) << 5) | (rgba[p + 2] >> 3);
        if (alphaBits) kk |= (rgba[p + 3] >> 5) << 15;
      } else {
        // Sin RGBA: caja por canales de trabajo (rango aproximado de cada uno).
        const q = (v, lo, hi) => Math.max(0, Math.min(31, Math.floor((v - lo) / (hi - lo) * 32)));
        kk = (q(channels[0][i], 0, 256) << 10) | (q(channels[1][i], -128, 128) << 5) | q(channels[2][i], -128, 128);
        if (alphaBits) kk |= Math.min(7, channels[3][i] >> 5) << 15;
      }
      let slot = slotOf[kk];
      if (slot < 0) { slot = slotOf[kk] = m++; counts.push(0); for (let d = 0; d < dims; d++) sums.push(0); }
      key[i] = slot;
      counts[slot]++;
      for (let d = 0; d < dims; d++) sums[slot * dims + d] += channels[d][i];
    }
    const pts = new Float64Array(m * dims), wts = Float64Array.from(counts);
    for (let s = 0; s < m; s++) for (let d = 0; d < dims; d++) pts[s * dims + d] = sums[s * dims + d] / counts[s];
    const dist2 = (i, centers, c) => {
      let s = 0;
      for (let d = 0; d < dims; d++) { const v = pts[i * dims + d] - centers[c * dims + d]; s += v * v; }
      return s;
    };
    const random = seededRandom(seed);
    const centers = new Float64Array(k * dims);
    const near = new Float64Array(m).fill(Infinity);
    let chosen = Math.floor(random() * m);
    for (let c = 0; c < k; c++) {
      for (let d = 0; d < dims; d++) centers[c * dims + d] = pts[chosen * dims + d];
      let total = 0;
      for (let i = 0; i < m; i++) { near[i] = Math.min(near[i], dist2(i, centers, c)); total += near[i] * wts[i]; }
      if (total === 0) { k = c + 1; break; }
      let r = random() * total;
      for (chosen = 0; chosen < m - 1 && (r -= near[chosen] * wts[chosen]) > 0; chosen++);
    }
    const assign = new Int32Array(m);
    for (let iter = 0; iter < 12; iter++) {
      const sum = new Float64Array(k * dims), count = new Float64Array(k);
      for (let i = 0; i < m; i++) {
        let best = 0, bd = Infinity;
        for (let c = 0; c < k; c++) { const dd = dist2(i, centers, c); if (dd < bd) { bd = dd; best = c; } }
        assign[i] = best; count[best] += wts[i];
        for (let d = 0; d < dims; d++) sum[best * dims + d] += pts[i * dims + d] * wts[i];
      }
      for (let c = 0; c < k; c++) if (count[c]) for (let d = 0; d < dims; d++) centers[c * dims + d] = sum[c * dims + d] / count[c];
    }
    const labels = new Uint8Array(n);
    for (let i = 0; i < n; i++) labels[i] = assign[key[i]];
    return { labels, centers: centers.subarray(0, k * dims), k, dims };
  }

  // Tablas de suma 2D de cada canal y de la suma de cuadrados: el error de una celda
  // (varianza dentro de ella por su área) sale en O(1).
  function summedTables(channels, width, height) {
    const W = width + 1;
    const tables = channels.map(() => new Float64Array(W * (height + 1)));
    const squares = new Float64Array(W * (height + 1));
    for (let y = 0; y < height; y++) {
      const rowSums = new Float64Array(channels.length + 1);
      for (let x = 0; x < width; x++) {
        const i = y * width + x, o = (y + 1) * W + x + 1;
        let q = 0;
        for (let c = 0; c < channels.length; c++) {
          const v = channels[c][i];
          rowSums[c] += v; q += v * v;
          tables[c][o] = tables[c][o - W] + rowSums[c];
        }
        rowSums[channels.length] += q;
        squares[o] = squares[o - W] + rowSums[channels.length];
      }
    }
    return { tables, squares, width, height };
  }

  function labelChannels(q) {
    return Array.from({ length: q.dims }, (_, d) => {
      const out = new Float32Array(q.labels.length);
      for (let i = 0; i < out.length; i++) out[i] = q.centers[q.labels[i] * q.dims + d];
      return out;
    });
  }

  // Perfiles de borde por bandas: para cada banda de líneas, la suma de |Δ| (primera
  // diferencia, bordes nítidos) o |Δ²| (segunda, rampas suaves) a lo largo del eje.
  function bandProfiles(channels, length, lines, bandHeight, order) {
    const n = length - order;
    const bands = Math.max(1, Math.floor(lines / bandHeight));
    const profiles = [];
    for (let b = 0; b < bands; b++) {
      const prof = new Float64Array(n);
      const l0 = Math.round(b * lines / bands), l1 = Math.round((b + 1) * lines / bands);
      for (const ch of channels) {
        for (let line = l0; line < l1; line++) {
          const base = line * length;
          if (order === 1) {
            for (let x = 0; x < n; x++) prof[x] += Math.abs(ch[base + x + 1] - ch[base + x]);
          } else {
            for (let x = 0; x < n; x++) prof[x] += Math.abs(ch[base + x + 2] - 2 * ch[base + x + 1] + ch[base + x]);
          }
        }
      }
      profiles.push(prof);
    }
    return profiles;
  }

  function profilePyramid(profiles, minLength) {
    const levels = [profiles];
    while (levels[levels.length - 1][0].length >= 2 * minLength) {
      levels.push(levels[levels.length - 1].map(p => {
        const q = new Float64Array(p.length >> 1);
        for (let i = 0; i < q.length; i++) q[i] = p[2 * i] + p[2 * i + 1];
        return q;
      }));
    }
    return levels.map(level => level.map(p => {
      const c = new Float64Array(p.length + 1);
      for (let i = 0; i < p.length; i++) c[i + 1] = c[i] + p[i];
      return c;
    }));
  }

  // Fuerza de la línea fundamental 1/s en los perfiles, con fase libre por tesela
  // (robusta a hojas de sprites, deriva y deformaciones). Antes, un paso banda
  // simétrico en log-frecuencia (media móvil de semiancho s/8 menos la de 2s) quita
  // la escala de contenido y deja s y s/2 en igualdad de condiciones. El valor es la
  // fracción de la energía de la banda que cae en la línea, menos lo esperable con ruido.
  function periodicity(rawProfiles, steps, minCell = 8) {
    const pyramid = profilePyramid(rawProfiles, 64);
    // Media de semiancho `half` (fraccionario) centrada en x + 0.5 sobre la suma acumulada c.
    const box = (c, n, x, half) => {
      const lo = Math.max(0, x + 0.5 - half), hi = Math.min(n, x + 0.5 + half);
      const il = Math.floor(lo), ih = Math.min(n - 1, Math.floor(hi));
      const a = c[il] + (c[il + 1] - c[il]) * (lo - il);
      const b = c[ih] + (c[ih + 1] - c[ih]) * (hi - ih);
      return (b - a) / (hi - lo);
    };
    return steps.map(step => {
      let level = 0;
      while (level + 1 < pyramid.length && step / 2 ** (level + 1) >= minCell) level++;
      const s = step / 2 ** level;
      const prefixes = pyramid[level];
      const n = prefixes[0].length - 1;
      const fine = Math.max(0.5, s / 8), coarse = 2 * s;
      const tiles = Math.max(1, Math.round(n / Math.min(n, Math.max(32, 12 * s))));
      const cw = Math.cos(2 * Math.PI / s), sw = Math.sin(2 * Math.PI / s);
      let energy = 0, line = 0, expected = 0;
      for (const c of prefixes) {
        for (let t = 0; t < tiles; t++) {
          const x0 = Math.round(t * n / tiles), x1 = Math.round((t + 1) * n / tiles);
          const len = x1 - x0;
          let e = 0, re = 0, im = 0, cr = 1, ci = 0;
          for (let x = x0; x < x1; x++) {
            const v = box(c, n, x, fine) - box(c, n, x, coarse);
            e += v * v;
            re += v * cr;
            im += v * ci;
            const nr = cr * cw - ci * sw;
            ci = ci * cw + cr * sw;
            cr = nr;
          }
          energy += e;
          line += (re * re + im * im) / (len / 2);
          expected += e * 2 / len;
        }
      }
      return { step, fund: energy > 0 ? (line - expected) / energy : 0, raw: energy > 0 ? line / energy : 0 };
    });
  }

  // Potencia coherente a lo largo de toda la banda en la frecuencia 1/s (fase global
  // por banda, o por tramos): estrecha en s, fija el paso con precisión sub-pixel.
  function coherentPower(profiles, s, tiles = 1) {
    const n = profiles[0].length;
    const cw = Math.cos(2 * Math.PI / s), sw = Math.sin(2 * Math.PI / s);
    let total = 0;
    for (let t = 0; t < tiles; t++) {
      const x0 = Math.round(t * n / tiles), x1 = Math.round((t + 1) * n / tiles);
      for (const prof of profiles) {
        let re = 0, im = 0, cr = 1, ci = 0;
        for (let x = x0; x < x1; x++) {
          re += prof[x] * cr;
          im += prof[x] * ci;
          const nr = cr * cw - ci * sw;
          ci = ci * cw + cr * sw;
          cr = nr;
        }
        total += re * re + im * im;
      }
    }
    return total;
  }

  // Potencia coherente con fase libre en K tramos del eje, con los cortes elegidos para
  // maximizarla (programación dinámica sobre W ventanas; tramos de al menos W/6).
  // Devuelve también la potencia con fase libre en cada ventana (cota superior: mide
  // cuánto deriva la fase dentro de los tramos).
  function segmentPower(profiles, s, K = 4) {
    const n = profiles[0].length;
    const W = Math.max(4, Math.min(24, Math.floor(n / s))), minLen = Math.max(1, Math.round(W / 6));
    K = Math.min(K, Math.floor(W / minLen));
    const cw = Math.cos(2 * Math.PI / s), sw = Math.sin(2 * Math.PI / s);
    const B = profiles.length, re = new Float64Array(B * (W + 1)), im = new Float64Array(B * (W + 1));
    profiles.forEach((prof, b) => {
      let cr = 1, ci = 0, w = 0, r = 0, m = 0, end = Math.round(n / W);
      for (let x = 0; x < n; x++) {
        while (x >= end) { re[b * (W + 1) + w + 1] = r; im[b * (W + 1) + w + 1] = m; w++; end = Math.round((w + 1) * n / W); }
        r += prof[x] * cr; m += prof[x] * ci;
        const nr = cr * cw - ci * sw; ci = ci * cw + cr * sw; cr = nr;
      }
      for (; w < W; w++) { re[b * (W + 1) + w + 1] = r; im[b * (W + 1) + w + 1] = m; }
    });
    const seg = (i, j) => { let g = 0; for (let b = 0; b < B; b++) { const o = b * (W + 1), dr = re[o + j] - re[o + i], di = im[o + j] - im[o + i]; g += dr * dr + di * di; } return g; };
    let prev = new Float64Array(W + 1).fill(-Infinity);
    prev[0] = 0;
    for (let k = 1; k <= K; k++) {
      const cur = new Float64Array(W + 1).fill(-Infinity);
      for (let j = minLen * k; j <= W; j++) for (let i = minLen * (k - 1); i <= j - minLen; i++) {
        if (prev[i] === -Infinity) continue;
        const v = prev[i] + seg(i, j);
        if (v > cur[j]) cur[j] = v;
      }
      prev = cur;
    }
    let windows = 0;
    for (let w = 0; w < W; w++) windows += seg(w, w + 1);
    return { power: prev[W], windows };
  }

  // SNR de cada paso: potencia de línea frente a la mediana de sus vecinos en log-paso.
  function withSnr(scan, half) {
    for (let i = 0; i < scan.length; i++) {
      const vals = [];
      for (let j = Math.max(0, i - half); j <= Math.min(scan.length - 1, i + half); j++) if (Math.abs(j - i) > 2) vals.push(scan[j].raw);
      vals.sort((a, b) => a - b);
      scan[i].snr = scan[i].raw / Math.max(1e-9, vals[vals.length >> 1]);
    }
  }

  function localPeaks(scan, key) {
    return scan.filter((p, i) => (i === 0 || p[key] >= scan[i - 1][key]) && (i === scan.length - 1 || p[key] > scan[i + 1][key]));
  }

  // Bloques JPEG: exceso relativo de |Δ| de luma justo en las fronteras 8k-1|8k frente
  // al resto de posiciones módulo 8.
  function jpegBlockiness(luma, length, lines) {
    const sums = new Float64Array(8), counts = new Float64Array(8);
    for (let line = 0; line < lines; line++) {
      const base = line * length;
      for (let x = 0; x + 1 < length; x++) {
        sums[x & 7] += Math.abs(luma[base + x + 1] - luma[base + x]);
        counts[x & 7]++;
      }
    }
    const m = Array.from(sums, (v, i) => v / Math.max(1, counts[i]));
    // Un grid de 4 px (o 2 px) en fase 0 sube también la posición 3; JPEG no.
    const ref = [m[0], m[1], m[2], m[4], m[5], m[6]].sort((a, b) => a - b)[2];
    return Math.min(m[7] - ref, m[7] - m[3]) / Math.max(1e-6, ref);
  }

  // ---- Etapa de conteo: rejilla uniforme o deformada ----
  // Posición del borde que mide la muestra x de un perfil: entre los pixeles x y x+1
  // (orden 1) o en el pixel x+1 (orden 2), en coordenadas continuas.
  const edgePos = (x, order) => order === 1 ? x + 1 : x + 1.5;
  const centered = p => { let m = 0; for (let i = 0; i < p.length; i++) m += p[i]; m /= p.length; return p.map(v => v - m); };

  // Muesca JPEG: las muestras que caen en una frontera de bloque de 8 px se sustituyen
  // por la media de sus vecinas, para que la retícula JPEG no arrastre la fase.
  function notchJpeg(p, order) {
    const hit = x => order === 1 ? (x + 1) % 8 === 0 : ((x + 1) % 8 === 0 || (x + 2) % 8 === 0);
    const q = Float64Array.from(p);
    for (let x = 0; x < p.length; x++) if (hit(x)) {
      let a = x - 1; while (a >= 0 && hit(a)) a--;
      let b = x + 1; while (b < p.length && hit(b)) b++;
      q[x] = a >= 0 && b < p.length ? (p[a] + p[b]) / 2 : a >= 0 ? p[a] : p[b];
    }
    return q;
  }

  // Seguimiento de la fase de la fundamental: cada banda se demodula en ventanas de 4
  // celdas; el incremento de fase entre ventanas vecinas (sumado entre bandas, así la
  // fase propia de cada banda se cancela) da la frecuencia local, depurada con una
  // mediana contra saltos y suavizada. Integrarla da la fase φ(t) y las celdas contadas
  // (válido con deriva). rel mide cuánto de la energía del perfil explica la línea.
  function followPhase(profiles, order, extent, s0, iters = 3) {
    const n = profiles[0].length;
    let s = s0, out = { cycles: extent / s0, rel: 0, phiAt: t => t / s0 };
    const cprof = profiles.map(centered);
    let energy = 0;
    for (const p of cprof) for (const v of p) energy += v * v;
    for (let iter = 0; iter < iters; iter++) {
      const win = Math.max(4, Math.round(4 * s)), hop = Math.max(1, s);
      const centers = [];
      for (let c = win / 2; c + win / 2 <= n; c += hop) centers.push(c);
      if (centers.length < 4) return out;
      const ec = new Float64Array(n), es = new Float64Array(n);
      for (let t = 0; t < n; t++) { const a = -2 * Math.PI * edgePos(t, order) / s; ec[t] = Math.cos(a); es[t] = Math.sin(a); }
      const zs = cprof.map(p => {
        const cre = new Float64Array(n + 1), cim = new Float64Array(n + 1);
        for (let t = 0; t < n; t++) { cre[t + 1] = cre[t] + p[t] * ec[t]; cim[t + 1] = cim[t] + p[t] * es[t]; }
        return centers.map(c => { const t0 = Math.round(c - win / 2), t1 = Math.round(c + win / 2); return [cre[t1] - cre[t0], cim[t1] - cim[t0]]; });
      });
      const inc = [], wt = [];
      for (let j = 0; j + 1 < centers.length; j++) {
        let re = 0, im = 0;
        for (const z of zs) { const [a, b] = z[j + 1], [c, d] = z[j]; re += a * c + b * d; im += b * c - a * d; }
        inc.push(Math.atan2(im, re) / (2 * Math.PI)); wt.push(Math.hypot(re, im));
      }
      const med = inc.map((_, i) => { const v = inc.slice(Math.max(0, i - 3), i + 4).sort((x, y) => x - y); return v[v.length >> 1]; });
      const clean = inc.map((v, i) => Math.abs(v - med[i]) > 0.12 ? med[i] : v);
      const sm = clean.map((_, i) => { let a = 0, w = 0; for (let j = Math.max(0, i - 3); j <= Math.min(clean.length - 1, i + 3); j++) { a += wt[j] * clean[j]; w += wt[j]; } return w > 0 ? a / w : 0; });
      const fIn = 1 / s + sm[0] / hop, fOut = 1 / s + sm[sm.length - 1] / hop;
      let cycles = fIn * centers[0] + fOut * (extent - centers[centers.length - 1]);
      for (let j = 0; j < sm.length; j++) cycles += (centers[j + 1] - centers[j]) * (1 / s + sm[j] / hop);
      const ss = s;
      const phiAt = t => {
        if (t <= centers[0]) return fIn * t;
        let acc = fIn * centers[0];
        for (let j = 0; j < sm.length; j++) {
          const a = centers[j], b = centers[j + 1], f = 1 / ss + sm[j] / hop;
          if (t <= b) return acc + f * (t - a);
          acc += f * (b - a);
        }
        return acc + fOut * (t - centers[centers.length - 1]);
      };
      const strength = wt.reduce((x, y) => x + y, 0) / wt.length;
      out = { cycles, phiAt, rel: strength / (energy / profiles.length * win + 1e-9) * profiles.length };
      s = extent / cycles;
    }
    return out;
  }

  // Ajuste de la fase deformada, tipo Gauss-Newton: demodula con φ, alinea la fase de
  // cada banda, suaviza el residuo en ~1.5 celdas, lo desenrolla siguiendo los puntos
  // fiables y lo ajusta por mínimos cuadrados ponderados con c + β t/L + Σ a_k sin(πkt/L)
  // (de grueso a fino: k crece con las iteraciones). Devuelve φ, su coherencia
  // Σ_banda |Σ_x p e^{-2πiφ}|² y las celdas φ(L) - φ(0).
  function warpPhase(cprof, order, extent, phi0, K = 8, iters = 8) {
    const N = phi0.length, P = K + 2;
    const pos = Float64Array.from({ length: N }, (_, x) => edgePos(x, order));
    const basis = [new Float64Array(N).fill(1), Float64Array.from(pos, t => t / extent)];
    for (let k = 1; k <= K; k++) basis.push(Float64Array.from(pos, t => Math.sin(Math.PI * k * t / extent)));
    let phi = Float64Array.from(phi0);
    const coherence = () => {
      let f = 0;
      const cs = phi.map(v => Math.cos(2 * Math.PI * v)), sn = phi.map(v => Math.sin(2 * Math.PI * v));
      const Zb = cprof.map(v => { let re = 0, im = 0; for (let x = 0; x < N; x++) { re += v[x] * cs[x]; im -= v[x] * sn[x]; } f += re * re + im * im; return [re, im]; });
      return { f, Zb, cs, sn };
    };
    let cur = coherence();
    for (let it = 0; it < iters; it++) {
      const zr = new Float64Array(N), zi = new Float64Array(N);
      cprof.forEach((v, b) => {
        const [re, im] = cur.Zb[b], m = Math.hypot(re, im) || 1, ar = re / m, ai = -im / m;
        for (let x = 0; x < N; x++) { const er = cur.cs[x], ei = -cur.sn[x]; zr[x] += v[x] * (er * ar - ei * ai); zi[x] += v[x] * (er * ai + ei * ar); }
      });
      const cell = extent / Math.max(1, phi[N - 1] - phi[0]) * (it < 2 ? 3 : 1.5), h = Math.max(1, Math.round(cell / 2));
      const cr = new Float64Array(N + 1), ci = new Float64Array(N + 1);
      for (let x = 0; x < N; x++) { cr[x + 1] = cr[x] + zr[x]; ci[x + 1] = ci[x] + zi[x]; }
      const rr = new Float64Array(N), ww = new Float64Array(N);
      let wmax = 0;
      for (let x = 0; x < N; x++) {
        const a = Math.max(0, x - h), b = Math.min(N, x + h + 1), re = cr[b] - cr[a], im = ci[b] - ci[a];
        ww[x] = Math.hypot(re, im); rr[x] = Math.atan2(im, re) / (2 * Math.PI);
        if (ww[x] > wmax) wmax = ww[x];
      }
      let prev = null;
      for (let x = 0; x < N; x++) {
        if (prev !== null) rr[x] += Math.round(prev - rr[x]);
        if (ww[x] < 0.15 * wmax) { ww[x] *= 0.2; continue; }
        prev = rr[x];
      }
      const Pact = Math.min(K, 2 + 2 * it) + 2;
      const M = Array.from({ length: P }, () => new Float64Array(P)), rhs = new Float64Array(P);
      for (let x = 0; x < N; x++) {
        const w = ww[x];
        if (w <= 0) continue;
        for (let p = 0; p < Pact; p++) { const bw = basis[p][x] * w; rhs[p] += bw * rr[x]; for (let q = 0; q < Pact; q++) M[p][q] += bw * basis[q][x]; }
      }
      for (let p = Pact; p < P; p++) M[p][p] = 1;
      for (let p = 0; p < P; p++) M[p][p] += 1e-9 * (M[p][p] + 1);
      for (let i = 0; i < P; i++) for (let j = i + 1; j < P; j++) { const f = M[j][i] / M[i][i]; for (let k = i; k < P; k++) M[j][k] -= f * M[i][k]; rhs[j] -= f * rhs[i]; }
      const c = new Float64Array(P);
      for (let i = P - 1; i >= 0; i--) { let v = rhs[i]; for (let k = i + 1; k < P; k++) v -= M[i][k] * c[k]; c[i] = v / M[i][i]; }
      const old = phi;
      phi = Float64Array.from(phi, (v, x) => { let d = 0; for (let p = 1; p < P; p++) d += c[p] * basis[p][x]; return v + d; });
      const next = coherence();
      if (next.f < cur.f && it >= 3) { phi = old; break; }
      cur = next;
    }
    const slope = (phi[N - 1] - phi[N - 2]) / (pos[N - 1] - pos[N - 2]);
    return { f: cur.f, phi, cycles: phi[N - 1] + slope * (extent - pos[N - 1]) - (phi[0] - slope * pos[0]) };
  }

  // Fase de los bordes: φ* tal que los bordes caen donde φ(t) - φ* es entero (media de
  // las fases por banda, ponderada por su potencia).
  function edgePhase(cprof, phi) {
    let re = 0, im = 0;
    const cs = Float64Array.from(phi, v => Math.cos(2 * Math.PI * v)), sn = Float64Array.from(phi, v => Math.sin(2 * Math.PI * v));
    for (const v of cprof) {
      let r = 0, i = 0;
      for (let x = 0; x < phi.length; x++) { r += v[x] * cs[x]; i -= v[x] * sn[x]; }
      const m = Math.hypot(r, i);
      re += r * m; im += i * m;
    }
    return -Math.atan2(im, re) / (2 * Math.PI);
  }

  // Cortes donde φ(t) - φ* cruza un entero (φ interpolada linealmente, extrapolada en los extremos).
  function phaseCuts(phi, pos, extent, phiStar) {
    const N = phi.length;
    const at = t => {
      const i = Math.min(N - 2, Math.max(0, Math.floor(t - pos[0])));
      return phi[i] + (t - pos[i]) * (phi[i + 1] - phi[i]) / (pos[i + 1] - pos[i]);
    };
    // Barrido monótono: un corte por entero, en el primer pixel en que φ lo alcanza
    // (una φ no monótona cerca de los bordes no duplica cortes).
    const out = [0];
    let next = Math.floor(at(0) - phiStar + 1e-6) + 1;
    for (let t = 1; t < extent; t++) {
      if (at(t) - phiStar >= next) { out.push(t); next = Math.floor(at(t) - phiStar) + 1; }
    }
    out.push(extent);
    return out;
  }

  // Error intra-segmento (1D, luma) de unos cortes, relativo a la varianza de cada línea.
  function cellError(luma, extent, lines, cuts) {
    const stride = Math.max(1, Math.floor(lines / 128));
    const S1 = new Float64Array(extent + 1), S2 = new Float64Array(extent + 1);
    let e = 0, total = 0;
    for (let line = 0; line < lines; line += stride) {
      const o = line * extent;
      for (let x = 0; x < extent; x++) { const v = luma[o + x]; S1[x + 1] = S1[x] + v; S2[x + 1] = S2[x] + v * v; }
      total += S2[extent] - S1[extent] * S1[extent] / extent;
      for (let i = 0; i + 1 < cuts.length; i++) {
        const a = cuts[i], b = cuts[i + 1];
        if (b > a) { const s = S1[b] - S1[a]; e += S2[b] - S2[a] - s * s / (b - a); }
      }
    }
    return e / (total || 1);
  }

  // Ranking de conteos: logit condicional sobre los rasgos de countCandidates, ajustado
  // con corpus propios de calibración. Gana el de mayor peso·rasgo.
  const COUNT_WEIGHTS = {
    lP1: 0.04187, lP4: 0.2092, lP8: -1.384, lE1: 1.174, lE4: -1.125, lK4: 0.2734, lCE: 1.862, ad: 0.3978, d2: -0.06228, dt: 0.2352, rKP: -0.01984, rWK: -0.8938, k4max: 0.6743, rKP4: -0.2183, lP1_gK: 0.08917, lP4_gK: -0.07998, lP8_gK: -0.4041, lE1_gK: 0.1762, lE4_gK: 0.3784, lCE_gK: 0.1138, ad_gK: -0.2703, lK4_gK: 0.06621, rKP_gK: -0.2568, rWK_gK: 0.01874, lP1_fK: -0.04219, lP4_fK: 0.8426, lP8_fK: 0.1212, lE1_fK: 0.5565, lE4_fK: 0.6817, lCE_fK: 0.2064, ad_fK: -0.04341, lK4_fK: -0.6421, rKP_fK: -0.06163, rWK_fK: 0.3074, lP1_c: 0.588, lP4_c: -0.8985, lP8_c: -1.052, lE1_c: 0.5679, lE4_c: 1.845, lCE_c: -1.277, ad_c: -1.497, lK4_c: 0.9798, isBase: 0.8733, isBase_c: -0.177, lP1_t: 1.254, lP4_t: 4.548, lP8_t: 13.78, lE1_t: -0.1836, lE4_t: 2.742, lCE_t: -1.261, ad_t: -9.462, lK4_t: 3.271, lP1_r: -2.082, lP4_r: 12.19, lP8_r: 0.6699, lE1_r: -2.613, lE4_r: 4.489, lCE_r: -3.326, ad_r: 4.358, lK4_r: -0.7624
  };
  // Rasgos de cada conteo uniforme candidato n: potencia coherente global y por
  // teselas (4 y 8: tolera saltos de fase por bloques) y en 4 tramos con cortes libres
  // (K4, ver segmentPower), en la feature seguida y en E1;
  // error de celda de la rejilla uniforme de n celdas con su mejor fase; distancia al
  // conteo seguido; si es el de la regla simple. Todo relativo al mejor candidato, para
  // que no dependa de la escala, y cruzado con dos rasgos del eje: la coherencia y la
  // fracción de energía de la fundamental por tesela. Además, cuánto ganan los tramos
  // frente a la fase global (rKP; frente a las teselas fijas, rKP4), cuánto ganan aún
  // las ventanas libres frente a los tramos (rWK; deriva dentro del tramo), si el
  // candidato es el de mayor K4, y los rasgos cruzados con esas dos ganancias en el
  // conteo seguido (gK, fK: saltos de fase por bloques frente a deriva continua).
  function countCandidates(features, cprof, order, luma, extent, lines, tracked, cycles, ruleCount) {
    const e1 = features[0].profiles.map(centered);
    const N = cprof[0].length;
    const pos = Float64Array.from({ length: N }, (_, x) => edgePos(x, order));
    const cands = [];
    for (let n = Math.max(1, tracked - 3); n <= tracked + 3; n++) {
      const s = extent / n;
      const t4 = Math.max(1, Math.min(4, Math.floor(N / (3 * s)))), t8 = Math.max(1, Math.min(8, Math.floor(N / (3 * s))));
      const flat = Float64Array.from(pos, t => n * t / extent);
      const seg = segmentPower(cprof, s);
      const raw = {
        P1: coherentPower(cprof, s), P4: coherentPower(cprof, s, t4), P8: coherentPower(cprof, s, t8),
        E1: coherentPower(e1, s), E4: coherentPower(e1, s, t4), K4: seg.power, WA: seg.windows,
        CE: cellError(luma, extent, lines, phaseCuts(flat, pos, extent, edgePhase(cprof, flat)))
      };
      cands.push({ n, raw, t4 });
    }
    const lg = v => Math.log(Math.max(v, 1e-12));
    const mx = {};
    for (const k of ['P1', 'P4', 'P8', 'E1', 'E4', 'K4']) mx[k] = Math.max(...cands.map(c => c.raw[k]));
    const mn = Math.min(...cands.map(c => c.raw.CE));
    // Coherencia del eje: potencia global frente a la suma por teselas (1 si la fase es
    // continua, 1/teselas si salta entre bloques).
    const ref = cands.find(c => c.n === tracked) || cands[0];
    const coh = ref.raw.P4 > 0 ? ref.raw.P1 / (ref.t4 * ref.raw.P4) : 1;
    // Fracción de la energía que explica la fundamental dentro de cada tesela: alta con
    // saltos de fase entre bloques limpios, baja con ruido.
    let energy = 0;
    for (const p of cprof) for (let x = 0; x < N; x++) energy += p[x] * p[x];
    const tileFrac = energy > 0 ? ref.raw.P4 * 2 * ref.t4 / (N * energy) : 0;
    const gK = lg(ref.raw.K4) - lg(ref.raw.P1), fK = lg(ref.raw.WA) - lg(ref.raw.K4);
    for (const c of cands) {
      const d = c.n - cycles;
      const f = { lP1: lg(c.raw.P1) - lg(mx.P1), lP4: lg(c.raw.P4) - lg(mx.P4), lP8: lg(c.raw.P8) - lg(mx.P8),
        lE1: lg(c.raw.E1) - lg(mx.E1), lE4: lg(c.raw.E4) - lg(mx.E4), lK4: lg(c.raw.K4) - lg(mx.K4), lCE: Math.min(8, lg(c.raw.CE) - lg(mn)),
        ad: Math.abs(d), d2: d * d, dt: c.n - tracked, coh, tileFrac, isBase: c.n === ruleCount ? 1 : 0,
        rKP: lg(c.raw.K4) - lg(c.raw.P1), rWK: lg(c.raw.WA) - lg(c.raw.K4), gK, fK,
        k4max: c.raw.K4 === mx.K4 ? 1 : 0, rKP4: lg(c.raw.K4) - lg(c.raw.P4) };
      // Interacciones con la coherencia (el peso de cada rasgo cambia si la fase salta) y
      // con la fracción por tesela, sola y por 1 - coherencia (saltos de fase por bloques).
      const reset = tileFrac * (1 - coh);
      for (const k of ['lP1', 'lP4', 'lP8', 'lE1', 'lE4', 'lK4', 'lCE', 'ad', 'isBase']) f[k + '_c'] = Math.min(8, f[k]) * coh;
      for (const k of ['lP1', 'lP4', 'lP8', 'lE1', 'lE4', 'lK4', 'lCE', 'ad']) { f[k + '_t'] = Math.min(8, f[k]) * tileFrac; f[k + '_r'] = Math.min(8, f[k]) * reset; }
      for (const k of ['lP1', 'lP4', 'lP8', 'lE1', 'lE4', 'lCE', 'ad', 'lK4', 'rKP', 'rWK']) { f[k + '_gK'] = Math.min(8, f[k]) * gK; f[k + '_fK'] = Math.min(8, f[k]) * fK; }
      c.f = f;
    }
    return cands;
  }

  // Conteo final para un paso elegido. Se sigue la fase en cada feature y se usa la de
  // mayor rel. El conteo uniforme sale del ranking de conteos (±3 del seguido); entre
  // sus rasgos está la regla simple (el entero ±2 de mayor potencia coherente por banda).
  // La rejilla deformada se ajusta desde la fase seguida (probando ±1 celda) y se acepta
  // solo si concentra claramente más la fundamental (×1.5) y además deja celdas más
  // homogéneas (error < 0.92 del uniforme), y si no la explican casi igual cuatro tramos
  // de fase constante (saltos de fase por bloques; ×2.5).
  function countAxis(features, luma, extent, lines, step, options) {
    const runs = features.map(f => {
      const bands = f.profiles;
      return { f, bands, track: followPhase(bands, f.order, extent, step, 2) };
    });
    const { f, bands, track } = runs.reduce((a, b) => b.track.rel > a.track.rel ? b : a);
    const order = f.order, cprof = bands.map(centered), N = cprof[0].length;
    // Conteo uniforme: potencia coherente con fase libre por banda (robusto a
    // deformaciones que desplazan cada banda de forma distinta).
    const tracked = Math.max(1, Math.round(track.cycles));
    let uniform = tracked, uniformP = -Infinity;
    for (let n = Math.max(1, tracked - 2); n <= tracked + 2; n++) {
      const p = coherentPower(cprof, extent / n);
      if (p > uniformP) { uniformP = p; uniform = n; }
    }
    const ruleCount = uniform;
    // Ranking del conteo uniforme (ver COUNT_WEIGHTS): candidatos ±3 del seguido.
    const countCands = countCandidates(features, cprof, order, luma, extent, lines, tracked, track.cycles, ruleCount);
    if (options.countRank !== false) {
      let best = -Infinity;
      for (const c of countCands) {
        c.score = 0;
        for (const k in COUNT_WEIGHTS) c.score += COUNT_WEIGHTS[k] * (Number.isFinite(c.f[k]) ? c.f[k] : 0);
        if (c.score > best) { best = c.score; uniform = c.n; }
      }
    }
    const result = { ruleCount, count: uniform, cuts: null, feature: f.name, tracked: track.cycles, rel: track.rel, warped: null, countCands };
    if (options.warp === false || N < 8) return result;
    const pos = Float64Array.from({ length: N }, (_, x) => edgePos(x, order));
    const bandPower = phi => {
      const cs = Float64Array.from(phi, v => Math.cos(2 * Math.PI * v)), sn = Float64Array.from(phi, v => Math.sin(2 * Math.PI * v));
      let g = 0;
      for (const v of cprof) { let re = 0, im = 0; for (let x = 0; x < N; x++) { re += v[x] * cs[x]; im += v[x] * sn[x]; } g += re * re + im * im; }
      return g;
    };
    const flat = Float64Array.from(pos, t => uniform * t / extent);
    const flatPower = bandPower(flat);
    const phiT = Float64Array.from(pos, t => track.phiAt(t));
    const c0 = track.phiAt(extent);
    let warp = null;
    for (let n = Math.round(c0) - 1; n <= Math.round(c0) + 1; n++) {
      if (n < 1) continue;
      const r = warpPhase(cprof, order, extent, phiT.map(v => v * n / c0), 8);
      if (!warp || r.f > warp.f) warp = r;
    }
    const errW = cellError(luma, extent, lines, phaseCuts(warp.phi, pos, extent, edgePhase(cprof, warp.phi)));
    const errU = cellError(luma, extent, lines, phaseCuts(flat, pos, extent, edgePhase(cprof, flat)));
    const count = Math.max(1, Math.round(warp.cycles));
    result.warped = { count, gain: warp.f / (flatPower || 1), error: errW / (errU || 1), applied: false };
    // Con saltos de fase por bloques, cuatro tramos de fase constante (K4) explican la
    // fundamental casi tan bien como la rejilla deformada: ahí se queda la uniforme.
    const k4 = countCands.find(c => c.n === uniform).raw.K4;
    if (warp.f > 1.5 * flatPower && errW < 0.92 * errU && warp.f >= 2.5 * k4) {
      // Rejilla deformada normalizada para abarcar la imagen con `count` celdas.
      const phi = warp.phi;
      const slope0 = (phi[1] - phi[0]) / (pos[1] - pos[0]), slope1 = (phi[N - 1] - phi[N - 2]) / (pos[N - 1] - pos[N - 2]);
      const p0 = phi[0] - slope0 * pos[0], pL = phi[N - 1] + slope1 * (extent - pos[N - 1]);
      const cuts = phaseCuts(Float64Array.from(phi, v => (v - p0) / (pL - p0) * count), pos, extent, 0);
      result.count = cuts.length - 1;
      result.cuts = cuts;
      result.warped.applied = true;
    }
    return result;
  }

  // ---- Selección del paso: ranking de candidatos ----
  // Error por fase de una rejilla (sx, sy) en teselas de ~6 celdas, con la fase del eje
  // analizado libre (best = mejor fase, worst = peor) y la otra en 0; normalizado por la
  // varianza total. Rejilla correcta: best ≪ worst y best pequeño.
  function phaseErrors(sat, sx, sy, axis, phases, maxTiles = 16) {
    const { width, height, tables, squares } = sat;
    const W = width + 1, nt = tables.length;
    const tw = Math.min(width, Math.max(48, Math.round(6 * sx)));
    const th = Math.min(height, Math.max(48, Math.round(6 * sy)));
    const tilesX = Math.max(1, Math.round(width / tw)), tilesY = Math.max(1, Math.round(height / th));
    const cx = new Int32Array(Math.ceil(width / Math.max(1, sx)) + 3), cy = new Int32Array(Math.ceil(height / Math.max(1, sy)) + 3);
    // Cortes enteros de [a, b) con paso st y fase ph en buf; devuelve cuántos hay.
    const cutsOf = (buf, a, b, st, ph) => {
      let n = 0; buf[n++] = a;
      for (let k = 0; ; k++) { const c = Math.round(a + (ph + k) * st); if (c >= b) break; if (c > buf[n - 1]) buf[n++] = c; }
      buf[n++] = b; return n;
    };
    // Σ_canales S²/n de una caja: el error de la caja es (Σ cuadrados) - esto.
    const explained = (x0, y0, x1, y1) => {
      const ia = y0 * W + x0, ib = y0 * W + x1, ic = y1 * W + x0, id = y1 * W + x1;
      let s2 = 0;
      for (let t = 0; t < nt; t++) { const T = tables[t], s = T[id] - T[ib] - T[ic] + T[ia]; s2 += s * s; }
      return s2 / ((x1 - x0) * (y1 - y0));
    };
    // Como mucho maxTiles teselas, repartidas uniformemente (acota el coste).
    const every = Math.max(1, Math.ceil(tilesX * tilesY / maxTiles));
    let best = 0, worst = 0, total = 0;
    for (let ty = 0; ty < tilesY; ty++) {
      const y0 = Math.round(ty * height / tilesY), y1 = Math.round((ty + 1) * height / tilesY);
      for (let tx = 0; tx < tilesX; tx++) {
        if ((ty * tilesX + tx) % every) continue;
        const x0 = Math.round(tx * width / tilesX), x1 = Math.round((tx + 1) * width / tilesX);
        const q = squares[y1 * W + x1] - squares[y0 * W + x1] - squares[y1 * W + x0] + squares[y0 * W + x0];
        total += q - explained(x0, y0, x1, y1);
        let b = Infinity, w = -Infinity;
        let ny = axis === 'y' ? 0 : cutsOf(cy, y0, y1, sy, 0), nx = axis === 'x' ? 0 : cutsOf(cx, x0, x1, sx, 0);
        for (let p = 0; p < phases; p++) {
          if (axis === 'x') nx = cutsOf(cx, x0, x1, sx, p / phases); else ny = cutsOf(cy, y0, y1, sy, p / phases);
          let e = q;
          for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) e -= explained(cx[i], cy[j], cx[i + 1], cy[j + 1]);
          if (e < b) b = e;
          if (e > w) w = e;
        }
        best += b; worst += w;
      }
    }
    return total > 0 ? { best: best / total, worst: worst / total } : { best: 0, worst: 0 };
  }

  // Escala de detalle: semiancho a media altura de la autocorrelación de la luma a lo
  // largo del eje (un pixel de arte no puede ser mucho menor que el detalle más fino).
  function detailScale(luma, length, lines) {
    const maxLag = Math.min(Math.floor(length / 2), 120);
    const acf = new Float64Array(maxLag + 1);
    const stride = Math.max(1, Math.floor(lines / 96));
    for (let line = 0; line < lines; line += stride) {
      const base = line * length;
      let mean = 0;
      for (let x = 0; x < length; x++) mean += luma[base + x];
      mean /= length;
      for (let lag = 0; lag <= maxLag; lag++) {
        let a = 0;
        for (let x = 0; x + lag < length; x++) a += (luma[base + x] - mean) * (luma[base + x + lag] - mean);
        acf[lag] += a / (length - lag);
      }
    }
    for (let lag = 1; lag <= maxLag; lag++) if (acf[lag] < 0.5 * acf[0]) return lag - 1 + (acf[lag - 1] - 0.5 * acf[0]) / (acf[lag - 1] - acf[lag]);
    return maxLag;
  }

  // Pesos del ranking (logit condicional ajustado con los corpus de calibración, sobre
  // rasgos en crudo). Cada candidato suma peso·rasgo; gana el mayor.
  const RANK_WEIGHTS = {
    lsnrE1: 0.27379, fundE1: 2.3579, rsnrE1: 0.24141, h2E1: 0.22213, hHE1: -0.083609, lsnrE2: 0.44871,
    fundE2: 34.441, rsnrE2: 0.4044, h2E2: -0.17927, hHE2: -0.1519, lsnrQ1: 1.1481, fundQ1: 0.86815,
    rsnrQ1: 1.0082, h2Q1: -0.2178, hHQ1: -0.27223, u: -10.353, urel: -0.72201, ucontrast: 17.61, gHalf: 1.6987,
    lstep: -2.7495, lcount: 2.9083, ldetail: -2.426, jpeg8: 0.33938, jpeg4: 0.26746
  };
  // Interacciones por pares (y cuadrados) de los rasgos principales, centrados en su media
  // de calibración: score += peso · (a − media_a) · (b − media_b).
  const RANK_MEANS = {
    lsnrE1: 0.237332, lsnrE2: 0.249579, lsnrQ1: 0.223613, fundE1: 0.0379958, fundE2: 0.0438388,
    fundQ1: 0.0423068, u: 0.271151, ucontrast: 0.279841, lstep: 2.56925, ldetail: -0.0769824, gHalf: -0.452595,
    h2E2: -1.37946, hHE2: -1.08294, hHQ1: -1.09219, jpeg8: 0.00459028
  };
  const RANK_PAIRS = [
    ['lsnrE1', 'lsnrE2', -0.10519], ['lsnrE1', 'lsnrQ1', -0.083701], ['lsnrE1', 'fundE1', -1.508],
    ['lsnrE1', 'fundE2', 0.43052], ['lsnrE1', 'fundQ1', 5.2048], ['lsnrE1', 'u', 0.59299],
    ['lsnrE1', 'ucontrast', 0.57277], ['lsnrE1', 'lstep', -0.040134], ['lsnrE1', 'ldetail', 0.041456],
    ['lsnrE1', 'gHalf', -0.65833], ['lsnrE1', 'h2E2', 0.21844], ['lsnrE1', 'hHE2', -0.12013],
    ['lsnrE1', 'hHQ1', 0.089997], ['lsnrE1', 'jpeg8', -3.2376], ['lsnrE2', 'lsnrQ1', -0.028726],
    ['lsnrE2', 'fundE1', 0.41056], ['lsnrE2', 'fundE2', -2.8227], ['lsnrE2', 'fundQ1', -4.4681],
    ['lsnrE2', 'u', -2.971], ['lsnrE2', 'ucontrast', -0.36115], ['lsnrE2', 'lstep', 0.097043],
    ['lsnrE2', 'ldetail', 0.12593], ['lsnrE2', 'gHalf', -1.1042], ['lsnrE2', 'h2E2', -0.38697],
    ['lsnrE2', 'hHE2', 0.15934], ['lsnrE2', 'hHQ1', 0.024068], ['lsnrE2', 'jpeg8', 0.9197],
    ['lsnrQ1', 'fundE1', -6.059], ['lsnrQ1', 'fundE2', -2.0757], ['lsnrQ1', 'fundQ1', 7.1398],
    ['lsnrQ1', 'u', 1.1926], ['lsnrQ1', 'ucontrast', -1.7079], ['lsnrQ1', 'lstep', 0.47983],
    ['lsnrQ1', 'ldetail', -0.28617], ['lsnrQ1', 'gHalf', 1.7475], ['lsnrQ1', 'h2E2', -0.025418],
    ['lsnrQ1', 'hHE2', 0.042497], ['lsnrQ1', 'hHQ1', 0.0088619], ['lsnrQ1', 'jpeg8', 5.7972],
    ['fundE1', 'fundE2', -18.683], ['fundE1', 'fundQ1', 15.07], ['fundE1', 'u', 19.803],
    ['fundE1', 'ucontrast', -7.7021], ['fundE1', 'lstep', -4.4202], ['fundE1', 'ldetail', -0.058627],
    ['fundE1', 'gHalf', 1.1357], ['fundE1', 'h2E2', -4.4706], ['fundE1', 'hHE2', -0.43487],
    ['fundE1', 'hHQ1', 0.013661], ['fundE1', 'jpeg8', 37.653], ['fundE2', 'fundQ1', 20.12],
    ['fundE2', 'u', -7.3179], ['fundE2', 'ucontrast', -13.26], ['fundE2', 'lstep', 7.1382],
    ['fundE2', 'ldetail', 2.1612], ['fundE2', 'gHalf', 0.97132], ['fundE2', 'h2E2', -0.048183],
    ['fundE2', 'hHE2', -0.20745], ['fundE2', 'hHQ1', 0.12112], ['fundE2', 'jpeg8', -0.62947],
    ['fundQ1', 'u', 57.283], ['fundQ1', 'ucontrast', 23.945], ['fundQ1', 'lstep', -5.7326],
    ['fundQ1', 'ldetail', -3.4931], ['fundQ1', 'gHalf', -2.9014], ['fundQ1', 'h2E2', 3.7476],
    ['fundQ1', 'hHE2', -0.17893], ['fundQ1', 'hHQ1', 0.5488], ['fundQ1', 'jpeg8', -50.912],
    ['u', 'ucontrast', -8.9602], ['u', 'lstep', 3.3957], ['u', 'ldetail', -0.98531], ['u', 'gHalf', 14.883],
    ['u', 'h2E2', -0.273], ['u', 'hHE2', -0.45797], ['u', 'hHQ1', -0.7048], ['u', 'jpeg8', 23.649],
    ['ucontrast', 'lstep', 6.3042], ['ucontrast', 'ldetail', -0.91662], ['ucontrast', 'gHalf', -0.15988],
    ['ucontrast', 'h2E2', -0.21793], ['ucontrast', 'hHE2', 0.16212], ['ucontrast', 'hHQ1', -0.36331],
    ['ucontrast', 'jpeg8', 11.119], ['lstep', 'ldetail', -0.83419], ['lstep', 'gHalf', -1.2153],
    ['lstep', 'h2E2', -0.27686], ['lstep', 'hHE2', -0.19864], ['lstep', 'hHQ1', -0.46948],
    ['lstep', 'jpeg8', 5.5674], ['ldetail', 'gHalf', 0.040986], ['ldetail', 'h2E2', 0.16561],
    ['ldetail', 'hHE2', 0.044162], ['ldetail', 'hHQ1', -0.077977], ['ldetail', 'jpeg8', 0.67138],
    ['gHalf', 'h2E2', -0.0024648], ['gHalf', 'hHE2', -0.196], ['gHalf', 'hHQ1', 0.36929],
    ['gHalf', 'jpeg8', 0.20751], ['h2E2', 'hHE2', 0.045662], ['h2E2', 'hHQ1', -0.011101],
    ['h2E2', 'jpeg8', 1.2889], ['hHE2', 'hHQ1', 0.027608], ['hHE2', 'jpeg8', 0.26943],
    ['hHQ1', 'jpeg8', -0.16998], ['lsnrE1', 'lsnrE1', 0.040194], ['lsnrE2', 'lsnrE2', -0.087198],
    ['lsnrQ1', 'lsnrQ1', 0.021177], ['fundE1', 'fundE1', -2.258], ['fundE2', 'fundE2', -9.2065],
    ['fundQ1', 'fundQ1', -30.159], ['u', 'u', 27.18], ['ucontrast', 'ucontrast', -12.692],
    ['lstep', 'lstep', -1.6852], ['ldetail', 'ldetail', -0.073509], ['gHalf', 'gHalf', -0.24466],
    ['h2E2', 'h2E2', -0.18936], ['hHE2', 'hHE2', 0.053917], ['hHQ1', 'hHQ1', 0.040315],
    ['jpeg8', 'jpeg8', 0.34252]
  ];

  // Candidatos: los 12 pasos de mayor SNR (todas las features), los 4 de mayor línea
  // neta (fund) y los armónicos ×2, ×3 y ×⅓ de los 5 primeros. Para cada uno, rasgos de
  // línea (SNR en s, 2s y s/2 y línea neta, por feature) y de homogeneidad (error por fase
  // en s y en s/2, y contraste entre la mejor y la peor fase), más la escala del detalle.
  function rankCandidates(features, sat, axis, length, luma, lines, notched, tol) {
    const peaks = features.flatMap(f => localPeaks(f.scan, 'snr').map(p => ({ ...p, feature: f.name }))).sort((a, b) => b.snr - a.snr);
    const cands = [];
    const add = (step, src) => {
      if (step < 1.8 || step > length / 2) return;
      if (!cands.some(c => Math.abs(Math.log(c.step / step)) < 0.02)) cands.push({ step, src });
    };
    // Pasos distintos (una misma línea aparece en varias features).
    const unique = [];
    for (const p of peaks) if (!unique.some(u => Math.abs(Math.log(u.step / p.step)) < 0.02)) unique.push(p);
    for (const p of unique.slice(0, 12)) add(p.step, p.feature);
    const byFund = unique.filter(p => p.fund > 0).sort((a, b) => b.fund - a.fund);
    for (const p of byFund.slice(0, 4)) add(p.step, p.feature);
    for (const p of unique.slice(0, 5)) for (const m of [2, 3, 1 / 3]) add(p.step * m, 'armónico ×' + (m < 1 ? '1/' + Math.round(1 / m) : m));
    if (!cands.length) cands.push({ step: Math.max(1.8, Math.min(length / 2, length / 8)), src: 'ninguno' });
    const near = (scan, st) => { let b = null; for (const p of scan) if (Math.abs(Math.log(p.step / st)) < tol && (!b || p.snr > b.snr)) b = p; return b || { snr: 0, fund: 0 }; };
    const thin = 2;
    const phases = 8, tiles = 16;
    const memo = new Map();
    const pe = st => {
      if (!memo.has(st)) memo.set(st, axis === 'x' ? phaseErrors(sat, st, thin, 'x', phases, tiles) : phaseErrors(sat, thin, st, 'y', phases, tiles));
      return memo.get(st);
    };
    const hw = detailScale(luma, length, lines);
    const eps = 1e-3, lg = v => Math.log(Math.max(v, 0) + eps);
    for (const c of cands) {
      for (const f of features) {
        const n = near(f.scan, c.step);
        c['snr' + f.name] = n.snr; c['fund' + f.name] = n.fund;
        c['snr2' + f.name] = near(f.scan, c.step * 2).snr; c['snrH' + f.name] = near(f.scan, c.step / 2).snr;
      }
      const a = pe(c.step);
      Object.assign(c, { u: a.best, uw: a.worst, uh: pe(Math.max(1.5, c.step / 2)).best });
    }
    const umin = Math.min(...cands.map(c => c.u));
    const ms = {};
    for (const f of features) ms['snr' + f.name] = Math.max(...cands.map(c => c['snr' + f.name]));
    for (const c of cands) {
      const r = {};
      for (const f of features) {
        const k = f.name;
        r['lsnr' + k] = lg(c['snr' + k]); r['fund' + k] = c['fund' + k]; r['rsnr' + k] = lg(c['snr' + k]) - lg(ms['snr' + k]);
        r['h2' + k] = lg(c['snr2' + k]) - lg(c['snr' + k]); r['hH' + k] = lg(c['snrH' + k]) - lg(c['snr' + k]);
      }
      const u = c.u;
      Object.assign(r, {
        u, urel: lg(u) - lg(umin), ucontrast: (c.uw - u) / (c.uw + 1e-6), gHalf: lg(c.uh) - lg(u),
        lstep: Math.log(c.step), lcount: Math.log(length / c.step), ldetail: Math.log(c.step / (2 * hw + 1e-3)),
        jpeg8: notched && Math.abs(Math.log(c.step / 8)) < 0.03 ? 1 : 0, jpeg4: notched && Math.abs(Math.log(c.step / 4)) < 0.03 ? 1 : 0
      });
      c.features = r;
      c.score = 0;
      for (const k in RANK_WEIGHTS) c.score += RANK_WEIGHTS[k] * (Number.isFinite(r[k]) ? r[k] : 0);
      const val = k => (Number.isFinite(r[k]) ? r[k] : 0) - RANK_MEANS[k];
      for (const [a, b, w] of RANK_PAIRS) c.score += w * val(a) * val(b);
    }
    const top = Math.max(...cands.map(c => c.score));
    let z = 0;
    for (const c of cands) z += Math.exp(c.score - top);
    for (const c of cands) c.prob = Math.exp(c.score - top) / z;
    return cands.sort((a, b) => b.score - a.score);
  }

  // ---- Alineación con los bordes ----
  // Un paso equivocado que no es múltiplo ni divisor entero del correcto (13,3 frente a
  // 20, o 26,7 frente a 20) parte celdas reales: muchos bordes de la imagen caen lejos de
  // sus cortes. Pasa con degradados suaves bajo JPEG (los bloques de 8 px y las celdas
  // forman patrones de 40 px y sus divisores) y con filas desplazadas.
  // Bordes: máximos locales del perfil de |Δ| de todos los canales y líneas (sin quitar la
  // retícula JPEG, que deformaría los bordes reales), con al menos el 15 % del mayor. Todos
  // cuentan igual: un borde débil (una sola fila desplazada) también es un borde real.
  function edgePeaks(channels, length, lines) {
    const sum = bandProfiles(channels, length, lines, lines, 1)[0], n = sum.length;
    let max = 0;
    for (let x = 0; x < n; x++) if (sum[x] > max) max = sum[x];
    const peaks = [];
    for (let x = 0; x < n; x++) {
      const v = sum[x];
      if (v >= ALIGN_PEAK * max && v > 0 && (x === 0 || v >= sum[x - 1]) && (x === n - 1 || v > sum[x + 1])) peaks.push(x + 1);
    }
    return peaks;
  }
  // Fracción de los bordes que cae a ≤ 1 px de una rejilla uniforme, con el mejor paso a
  // ±3 % y la mejor fase (la de algún borde): con las posiciones dentro de la celda
  // ordenadas, cuántas caen a ≤ 1 px (en círculo) de cada una.
  function edgeAlignment(peaks, step) {
    const n = peaks.length;
    if (n < 3) return 0;
    const ph = new Float64Array(n), ext = new Float64Array(3 * n);
    let best = 0;
    for (let k = -15; k <= 15; k++) {
      const st = step * (1 + 0.002 * k);
      for (let i = 0; i < n; i++) ph[i] = peaks[i] % st;
      ph.sort();
      for (let i = 0; i < n; i++) { ext[i] = ph[i] - st; ext[n + i] = ph[i]; ext[2 * n + i] = ph[i] + st; }
      for (let i = n, lo = 0, hi = 0; i < 2 * n; i++) {
        while (ext[lo] < ext[i] - 1 - 1e-9) lo++;
        if (hi < i) hi = i;
        while (hi + 1 < 3 * n && ext[hi + 1] <= ext[i] + 1 + 1e-9) hi++;
        const c = Math.min(n, hi - lo + 1);
        if (c > best) best = c;
      }
    }
    return best / n;
  }
  // Si la rejilla elegida deja fuera muchos bordes y otro candidato, en razón no entera
  // con ella, los explica casi todos, gana ese candidato (el más grueso entre los que
  // los explican igual de bien). Devuelve el candidato o null.
  const ALIGN_PEAK = 0.15, ALIGN_MIN_STEP = 6, ALIGN_MIN = 0.9, ALIGN_GAIN = 0.15, ALIGN_TIE = 0.03;
  const integerRatio = (a, b) => { const q = Math.max(a, b) / Math.min(a, b); return Math.abs(q - Math.round(q)) < 0.12; };
  function alignedRival(cands, peaks, pick) {
    const a0 = edgeAlignment(peaks, pick.step);
    pick.align = a0;
    let rivals = [];
    for (const c of cands) {
      // Con pasos de menos de 6 px cualquier borde cae cerca de un corte: no dicen nada.
      if (c === pick || c.step < ALIGN_MIN_STEP || c.step < pick.step / 2 || integerRatio(c.step, pick.step)) continue;
      c.align = edgeAlignment(peaks, c.step);
      if (c.align >= ALIGN_MIN && c.align >= a0 + ALIGN_GAIN) rivals.push(c);
    }
    if (!rivals.length) return null;
    const top = Math.max(...rivals.map(c => c.align));
    rivals = rivals.filter(c => c.align >= top - ALIGN_TIE);
    return rivals.reduce((a, b) => (b.step > a.step ? b : a));
  }

  function analyzeAxis(sources, length, lines, sat, axisName, notched, options = {}) {
    // Como mucho 8 bandas de líneas (de 8 líneas como mínimo): acota el coste en imágenes grandes.
    const bandHeight = Math.max(8, Math.ceil(lines / 8));
    const ratio = 1.03;
    const steps = stepGrid(1.8, length / 3, ratio);
    const features = sources.map(({ channels, order, name }) => {
      let profiles = bandProfiles(channels, length, lines, bandHeight, order);
      // Con bloques JPEG, la retícula de 8 px se quita de los perfiles antes de medir.
      if (notched) profiles = profiles.map(p => notchJpeg(p, order));
      const scan = periodicity(profiles, steps, 4);
      withSnr(scan, Math.round(15 * Math.log(1.015) / Math.log(ratio)));
      return { name, order, profiles, scan };
    });
    const luma = sources[0].channels[0];
    const candidates = rankCandidates(features, sat, axisName, length, luma, lines, notched, Math.max(0.02, 0.7 * Math.log(ratio)));
    const peaks = edgePeaks(sources[0].channels, length, lines);
    if (options.align !== false) {
      const rival = alignedRival(candidates, peaks, candidates[0]);
      if (rival) {
        // Pasa a encabezar el ranking con la ventaja que tenía el primero sobre el segundo.
        rival.src += ' · bordes';
        rival.score = candidates[0].score + Math.max(2, candidates[0].score - candidates[1].score);
        const top = rival.score;
        let z = 0;
        for (const c of candidates) z += Math.exp(c.score - top);
        for (const c of candidates) c.prob = Math.exp(c.score - top) / z;
        candidates.sort((a, b) => b.score - a.score);
      }
    }
    return { features, luma, length, lines, candidates, peaks };
  }

  // Conteo del eje con el candidato elegido.
  function finishAxis(a, pick, options) {
    const c = countAxis(a.features, a.luma, a.length, a.lines, pick.step, options);
    return { count: c.count, step: a.length / c.count, cuts: c.cuts, counting: c, pick, candidates: a.candidates, drift: !!c.cuts };
  }

  // Elección conjunta de los dos ejes: los pixeles suelen ser cuadrados, así que un par
  // de pasos parecidos suma un premio (gaussiano en log-paso) a las puntuaciones de cada
  // eje. Un eje con evidencia clara sigue mandando: solo desempata casos dudosos.
  function jointPick(cx, cy, beta = 2) {
    const width = 0.06;
    let best = -Infinity, bi = 0, bj = 0;
    const J = cx.map(a => cy.map(b => { const d = Math.log(a.step / b.step) / width; return a.score + b.score + beta * Math.exp(-0.5 * d * d); }));
    for (let i = 0; i < cx.length; i++) for (let j = 0; j < cy.length; j++) if (J[i][j] > best) { best = J[i][j]; bi = i; bj = j; }
    // Probabilidad marginal de cada candidato bajo el softmax de los pares.
    let z = 0;
    const px = new Float64Array(cx.length), py = new Float64Array(cy.length);
    for (let i = 0; i < cx.length; i++) for (let j = 0; j < cy.length; j++) { const e = Math.exp(J[i][j] - best); z += e; px[i] += e; py[j] += e; }
    cx.forEach((c, i) => { c.jointProb = px[i] / z; });
    cy.forEach((c, j) => { c.jointProb = py[j] / z; });
    return [cx[bi], cy[bj]];
  }

  // Por debajo de esta confianza la app avisa «baja»; ahí se exige que las celdas sean cuadradas.
  const LOW_CONFIDENCE = 0.5, SQUARE_BETA = 8;

  const round = (v, digits = 4) => Math.round(v * 10 ** digits) / 10 ** digits;

  // Confianza de un eje: probabilidad del candidato elegido (marginal del ranking conjunto).
  const axisConfidence = axis => axis.pick.jointProb ?? axis.pick.prob;

  // Evidencia legible para un inspector: candidatos con su puntuación y cómo se contó.
  function axisEvidence(axis) {
    const describe = c => ({
      source: c.src, step: round(c.step), score: round(c.score, 2), probability: round(axisConfidence({ pick: c }), 3),
      snr: { E1: round(c.snrE1, 2), E2: round(c.snrE2, 2), Q1: round(c.snrQ1, 2) }, homogeneity: round(c.u, 3)
    });
    const w = axis.counting.warped;
    const steps = [`paso ${round(axis.pick.step, 2)} px (${axis.pick.src}), probabilidad ${round(axisConfidence(axis), 2)} en el ranking de ${axis.candidates.length} candidatos`];
    steps.push(axis.drift
      ? `rejilla deformada: coherencia ×${round(w.gain, 2)} y error de celda ×${round(w.error, 3)} frente a la uniforme; ${axis.count} celdas`
      : `rejilla uniforme, paso ${round(axis.step)} px, ${axis.count} celdas`);
    return {
      candidates: axis.candidates.slice(0, 8).map(describe),
      chosen: describe(axis.pick),
      phaseTracking: { feature: axis.counting.feature, cycles: round(axis.counting.tracked, 2), rel: round(axis.counting.rel, 3),
        warped: w ? { count: w.count, gain: round(w.gain, 3), error: round(w.error, 3), applied: w.applied } : null },
      count: axis.count, step: round(axis.step, 6),
      decision: steps.join('; ')
    };
  }

  function detectGrid(rgba, width, height, options = {}) {
    if (width * height > MAX_PIXELS) throw new RangeError('imagen demasiado grande (límite 4 MP)');
    const channels = toChannels(rgba, width, height);
    const quantized = labelChannels(quantize(channels, 16, 1, rgba));
    const sat = summedTables(quantized, width, height);
    const sourcesFor = (raw, q) => [
      { channels: raw, order: 1, name: 'E1' },
      { channels: raw, order: 2, name: 'E2' },
      { channels: q, order: 1, name: 'Q1' }
    ];
    const yChannels = transpose(channels, width, height);
    // Bloques JPEG: exceso de bordes en las fronteras de 8 px en los dos ejes (son 2D).
    const jx = jpegBlockiness(channels[0], width, height), jy = jpegBlockiness(yChannels[0], height, width);
    const notched = Math.min(jx, jy) > 0.12 && Math.max(jx, jy) < 4 && options.notch !== false;
    const ax = analyzeAxis(sourcesFor(channels, quantized), width, height, sat, 'x', notched, options);
    const ay = analyzeAxis(sourcesFor(yChannels, transpose(quantized, width, height)), height, width, sat, 'y', notched, options);
    let [pickX, pickY] = options.joint === false ? [ax.candidates[0], ay.candidates[0]] : jointPick(ax.candidates, ay.candidates);
    // Si un eje cambió de paso por los bordes, el otro toma un paso parecido (celdas
    // cuadradas) cuando explica sus bordes igual de bien que el suyo.
    if (options.align !== false && options.joint !== false) {
      const squareTo = (fixed, a, pick) => {
        if (Math.abs(Math.log(fixed.step / pick.step)) < 0.1) return pick;
        const own = edgeAlignment(a.peaks, pick.step);
        const alt = a.candidates.filter(c => Math.abs(Math.log(c.step / fixed.step)) < 0.06 && edgeAlignment(a.peaks, c.step) >= own - ALIGN_TIE);
        if (!alt.length) return pick;
        // La decisión la tomaron los bordes del otro eje: hereda su confianza.
        const next = alt.reduce((p, c) => (c.score > p.score ? c : p));
        next.src += ' · cuadrada';
        next.jointProb = fixed.jointProb ?? fixed.prob;
        return next;
      };
      if (pickX.src.endsWith(' · bordes') && !pickY.src.endsWith(' · bordes')) pickY = squareTo(pickX, ay, pickY);
      else if (pickY.src.endsWith(' · bordes') && !pickX.src.endsWith(' · bordes')) pickX = squareTo(pickY, ax, pickX);
    }
    let axes = { x: finishAxis(ax, pickX, options), y: finishAxis(ay, pickY, options) };
    const confX = axisConfidence(axes.x), confY = axisConfidence(axes.y);
    const confidence = round(Math.min(confX, confY), 3);
    // Con confianza baja y celdas muy distintas entre ejes (lo normal en una imagen sin
    // rejilla, como una captura de un dibujo liso), se repite la elección con un premio
    // fuerte a las celdas cuadradas: si no, el resultado sale estirado.
    // Solo se acepta si las celdas nuevas quedan cuadradas de verdad.
    const skew = a => Math.abs(Math.log(a.x.step / a.y.step)), SKEW = Math.log(1.1);
    let squared = false;
    if (options.joint !== false && options.squareBeta !== 0 && confidence < LOW_CONFIDENCE && skew(axes) > SKEW) {
      const [sx, sy] = jointPick(ax.candidates, ay.candidates, options.squareBeta ?? SQUARE_BETA);
      if (sx !== pickX || sy !== pickY) {
        const next = { x: finishAxis(ax, sx, options), y: finishAxis(ay, sy, options) };
        if (skew(next) < SKEW) { axes = next; squared = true; }
      }
    }
    // Celdas más de tres veces más largas que anchas no salen de un pixel art real (ninguno de
    // los casos de prueba pasa de 3:1): pasa con renders lisos, aun con confianza media. Ahí el
    // eje menos seguro toma el paso del más seguro y se cuenta como rejilla uniforme.
    if (options.joint !== false && options.squareBeta !== 0 && skew(axes) > Math.log(3)) {
      const keep = confX >= confY ? 'x' : 'y', other = keep === 'x' ? 'y' : 'x';
      const a = other === 'x' ? ax : ay, count = Math.max(1, Math.round(a.length / axes[keep].step)), step = a.length / count;
      axes = { ...axes, [other]: { count, step, cuts: null, counting: { count, warped: null }, pick: { src: 'square', step, score: 0, prob: 0 }, candidates: a.candidates, drift: false } };
      squared = true;
    }
    return {
      cols: axes.x.count, rows: axes.y.count, stepX: axes.x.step, stepY: axes.y.step,
      cutsX: axes.x.cuts, cutsY: axes.y.cuts,
      confidence, squared,
      evidence: { x: axisEvidence(axes.x), y: axisEvidence(axes.y), jpegBlockiness: { x: round(jx, 3), y: round(jy, 3), notched } },
      ...(options.debug ? { _candidates: { x: axes.x.candidates, y: axes.y.candidates }, _counting: { x: { ...axes.x.counting, pickStep: axes.x.pick.step }, y: { ...axes.y.counting, pickStep: axes.y.pick.step } } } : {})
    };
  }

  // Reconstrucción: un pixel real por celda de una rejilla uniforme que abarca la
  // imagen (o con paso y origen dados). Dos etapas: (1) cada celda vota, con peso
  // mayor en su centro, entre las etiquetas de una cuantización global, y la
  // transparencia (alfa < 128) es una etiqueta más; (2) el color es la media
  // ponderada de los pixeles originales que llevan la etiqueta ganadora, con el peso
  // central elevado a 16: manda el pixel más interior, menos mezclado con vecinos.
  // Antes, las ventanas de cada tesela de celdas pueden desplazarse (ver localShifts).
  function reconstruct(rgba, width, height, cols, rows, options = {}) {
    if (width * height > MAX_PIXELS) throw new RangeError('imagen demasiado grande (límite 4 MP)');
    const stepX = options.stepX || width / cols, stepY = options.stepY || height / rows;
    const offsetX = options.offsetX || 0, offsetY = options.offsetY || 0;
    // Cortes explícitos (rejilla deformada) si la detección los dio y cuadran con el conteo.
    const cutsX = options.cutsX && options.cutsX.length === cols + 1 ? options.cutsX : null;
    const cutsY = options.cutsY && options.cutsY.length === rows + 1 ? options.cutsY : null;
    const { labels, k } = quantize(toChannels(rgba, width, height), options.paletteK || 48, options.seed || 1, rgba);
    const TRANSPARENT = k;
    const colorPower = options.colorPower ?? 16;
    const out = new Uint8ClampedArray(cols * rows * 4);
    const support = new Float32Array(cols * rows);
    const votes = new Float64Array(k + 1);
    const minSpread = options.rareMinSpread ?? RARE_MIN_SPREAD;
    const coreSpread = options.rareSnap !== false && minSpread > 0 ? new Float32Array(cols * rows) : null;
    const span = (origin, step, i, limit) => {
      const a = Math.min(limit - 1, Math.max(0, Math.round(origin + i * step)));
      return [a, Math.min(limit, Math.max(a + 1, Math.round(origin + (i + 1) * step)))];
    };
    // Peso triangular con suelo: el centro de la celda cuenta 4 veces más que el borde.
    const weight = (p, a, b) => 0.25 + 0.75 * (1 - Math.abs(2 * (p + 0.5 - a) / (b - a) - 1));
    const BX = Array.from({ length: cols }, (_, cx) => cutsX ? [cutsX[cx], cutsX[cx + 1]] : span(offsetX, stepX, cx, width));
    const BY = Array.from({ length: rows }, (_, cy) => cutsY ? [cutsY[cy], cutsY[cy + 1]] : span(offsetY, stepY, cy, height));
    const shift = options.localShift === false ? null : localShifts(rgba, width, height, BX, BY);
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        let [x0, x1] = BX[cx], [y0, y1] = BY[cy];
        if (shift) {
          [x0, x1] = moveSpan(x0, x1, shift.x(cy, cx), width);
          [y0, y1] = moveSpan(y0, y1, shift.y(cy, cx), height);
        }
        votes.fill(0);
        let total = 0;
        for (let y = y0; y < y1; y++) {
          const wy = weight(y, y0, y1);
          for (let x = x0; x < x1; x++) {
            const i = y * width + x, w = wy * weight(x, x0, x1);
            votes[rgba[i * 4 + 3] < 128 ? TRANSPARENT : labels[i]] += w;
            total += w;
          }
        }
        let winner = 0;
        for (let l = 1; l <= k; l++) if (votes[l] > votes[winner]) winner = l;
        const cell = cy * cols + cx;
        support[cell] = votes[winner] / total;
        if (winner === TRANSPARENT) continue;
        let r = 0, g = 0, b = 0, a = 0, ws = 0;
        for (let y = y0; y < y1; y++) {
          const wy = weight(y, y0, y1);
          for (let x = x0; x < x1; x++) {
            const i = y * width + x;
            if (labels[i] !== winner || rgba[i * 4 + 3] < 128) continue;
            const w = (wy * weight(x, x0, x1)) ** colorPower, p = i * 4;
            r += w * rgba[p]; g += w * rgba[p + 1]; b += w * rgba[p + 2]; a += w * rgba[p + 3]; ws += w;
          }
        }
        const o = cell * 4;
        out[o] = r / ws; out[o + 1] = g / ws; out[o + 2] = b / ws; out[o + 3] = a / ws;
        if (coreSpread) coreSpread[cell] = cellCoreSpread(rgba, width, x0, x1, y0, y1);
      }
    }
    if (options.rareSnap !== false) snapRareColors(out, options.rareCount ?? RARE_COUNT, options.rareDistance ?? RARE_DISTANCE, options.blendResidual ?? BLEND_RESIDUAL, options.blendTop ?? BLEND_TOP, options.blendDistance ?? BLEND_DISTANCE, coreSpread, minSpread, options.mixedSpread ?? MIXED_MAX_SPREAD);
    return { rgba: out, width: cols, height: rows, support };
  }

  // Ventana [a, b) desplazada d pixeles, dentro de [0, limit) y con al menos un pixel.
  function moveSpan(a, b, d, limit) {
    const a2 = Math.min(limit - 1, Math.max(0, a + d));
    return [a2, Math.min(limit, Math.max(a2 + 1, b + d))];
  }

  // Fase local (saltos de fase por bloques, p. ej. hojas de sprites cosidas): las celdas
  // se agrupan en teselas de T×T (unas 8 por lado, T ≥ 3) y cada tesela prueba todos
  // los desplazamientos enteros de sus ventanas hasta media celda en cada eje. Gana el
  // que minimiza la varianza RGBA sumada de sus celdas (tablas de sumas: O(1) por
  // celda), y solo se aplica si la deja por debajo del 30 % de la de no desplazar.
  // Después, cada tramo de fila de celdas (dos teselas de largo) prueba un desplazamiento
  // extra en x, y luego cada tramo de columna uno en y, aceptado si baja su varianza a
  // menos del 50 % (filas o columnas nativas desplazadas una a una).
  function localShifts(rgba, width, height, BX, BY) {
    const cols = BX.length, rows = BY.length, W1 = width + 1;
    const T = Math.max(SHIFT_MIN_CELLS, Math.ceil(Math.max(cols, rows) / SHIFT_TILES));
    const tc = Math.ceil(cols / T), tr = Math.ceil(rows / T);
    const S = Array.from({ length: 8 }, () => new Float64Array(W1 * (height + 1)));
    const run = new Float64Array(8);
    for (let y = 0; y < height; y++) {
      run.fill(0);
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4, o = (y + 1) * W1 + x + 1;
        for (let c = 0; c < 4; c++) { const v = rgba[p + c]; run[c] += v; run[c + 4] += v * v; }
        for (let c = 0; c < 8; c++) S[c][o] = S[c][o - W1] + run[c];
      }
    }
    const box = (c, x0, x1, y0, y1) => S[c][y1 * W1 + x1] - S[c][y0 * W1 + x1] - S[c][y1 * W1 + x0] + S[c][y0 * W1 + x0];
    const variance = (x0, x1, y0, y1) => {
      const n = (x1 - x0) * (y1 - y0);
      let v = 0;
      for (let c = 0; c < 4; c++) { const s1 = box(c, x0, x1, y0, y1); v += box(c + 4, x0, x1, y0, y1) - s1 * s1 / n; }
      return v;
    };
    const hx = Math.floor(width / cols / 2), hy = Math.floor(height / rows / 2);
    const dx = new Int32Array(tc * tr), dy = new Int32Array(tc * tr);
    for (let ty = 0; ty < tr; ty++) {
      for (let tx = 0; tx < tc; tx++) {
        let base = 0, best = Infinity, bx = 0, by = 0;
        for (let sy = -hy; sy <= hy; sy++) {
          for (let sx = -hx; sx <= hx; sx++) {
            let v = 0;
            for (let cy = ty * T; cy < Math.min(rows, ty * T + T); cy++) {
              const [y0, y1] = moveSpan(BY[cy][0], BY[cy][1], sy, height);
              for (let cx = tx * T; cx < Math.min(cols, tx * T + T); cx++) {
                const [x0, x1] = moveSpan(BX[cx][0], BX[cx][1], sx, width);
                v += variance(x0, x1, y0, y1);
              }
            }
            if (sx === 0 && sy === 0) base = v;
            if (v < best) { best = v; bx = sx; by = sy; }
          }
        }
        if (best < (1 - SHIFT_GAIN) * base) { dx[ty * tc + tx] = bx; dy[ty * tc + tx] = by; }
      }
    }
    const tile = (cy, cx) => Math.floor(cy / T) * tc + Math.floor(cx / T);
    const segX = Math.ceil(tc / Math.min(STRIP_TILES, tc)), segY = Math.ceil(tr / Math.min(STRIP_TILES, tr));
    const lenX = Math.ceil(cols / segX), lenY = Math.ceil(rows / segY);
    const rowDx = new Int32Array(rows * segX), colDy = new Int32Array(cols * segY);
    const x = (cy, cx) => dx[tile(cy, cx)] + rowDx[cy * segX + Math.floor(cx / lenX)];
    const y = (cy, cx) => dy[tile(cy, cx)] + colDy[cx * segY + Math.floor(cy / lenY)];
    // Mejor desplazamiento extra de un tramo; cost(e) es su varianza con el extra e.
    const bestExtra = (h, cost) => {
      let base = 0, best = Infinity, be = 0;
      for (let e = -h; e <= h; e++) {
        const v = cost(e);
        if (e === 0) base = v;
        if (v < best) { best = v; be = e; }
      }
      return best < (1 - STRIP_GAIN) * base ? be : 0;
    };
    for (let cy = 0; cy < rows; cy++) {
      const [y0, y1] = [BY[cy][0], BY[cy][1]];
      for (let g = 0; g < segX; g++) {
        rowDx[cy * segX + g] = bestExtra(hx, e => {
          let v = 0;
          for (let cx = g * lenX; cx < Math.min(cols, g * lenX + lenX); cx++) {
            const t = tile(cy, cx);
            const [a0, a1] = moveSpan(y0, y1, dy[t], height), [b0, b1] = moveSpan(BX[cx][0], BX[cx][1], dx[t] + e, width);
            v += variance(b0, b1, a0, a1);
          }
          return v;
        });
      }
    }
    for (let cx = 0; cx < cols; cx++) {
      for (let g = 0; g < segY; g++) {
        colDy[cx * segY + g] = bestExtra(hy, e => {
          let v = 0;
          for (let cy = g * lenY; cy < Math.min(rows, g * lenY + lenY); cy++) {
            const [a0, a1] = moveSpan(BY[cy][0], BY[cy][1], dy[tile(cy, cx)] + e, height), [b0, b1] = moveSpan(BX[cx][0], BX[cx][1], x(cy, cx), width);
            v += variance(b0, b1, a0, a1);
          }
          return v;
        });
      }
    }
    return { x, y };
  }

  // Dispersión del núcleo de una celda: desviación típica máxima por canal de los
  // pixeles opacos de su mitad central.
  function cellCoreSpread(rgba, width, x0, x1, y0, y1) {
    const qx = Math.floor((x1 - x0) / 4), qy = Math.floor((y1 - y0) / 4);
    let n = 0;
    const sum = [0, 0, 0], sq = [0, 0, 0];
    for (let y = y0 + qy; y < y1 - qy; y++) {
      for (let x = x0 + qx; x < x1 - qx; x++) {
        const p = (y * width + x) * 4;
        if (rgba[p + 3] < 128) continue;
        n++;
        for (let c = 0; c < 3; c++) { sum[c] += rgba[p + c]; sq[c] += rgba[p + c] * rgba[p + c]; }
      }
    }
    if (n < 2) return 0;
    let worst = 0;
    for (let c = 0; c < 3; c++) worst = Math.max(worst, sq[c] / n - (sum[c] / n) ** 2);
    return Math.sqrt(Math.max(0, worst));
  }

  // Colores raros: un color (RGB exacto) que aparece en `maxCount` celdas opacas o
  // menos suele ser una mezcla de borde, no un color de la paleta. Se reemplaza:
  // (1) por el color frecuente más cercano si está a L∞ ≤ `maxDistance` en RGB; si no,
  // (2) si cae a L∞ ≤ `blendResidual` del segmento entre dos de los `blendTop` colores
  // frecuentes más usados (una mezcla de ambos), por el extremo más cercano, siempre
  // que este quede a L∞ ≤ `blendDistance`.
  // Un color de más de `maxCount` celdas sin ninguna de núcleo plano (desviación <
  // `mixedSpread`) tampoco cuenta como frecuente: es una mezcla repetida (bordes suaves
  // de un reescalado bicúbico o enfocado) y se trata como raro.
  // Los empates van al menor RGB o al primer par. El alfa de la celda no cambia.
  function snapRareColors(out, maxCount, maxDistance, blendResidual, blendTop, blendDistance, coreSpread, minSpread, mixedSpread) {
    const counts = new Map();
    for (let o = 0; o < out.length; o += 4) {
      if (out[o + 3] === 0) continue;
      const key = (out[o] << 16) | (out[o + 1] << 8) | out[o + 2];
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const keys = [...counts.keys()].sort((x, y) => x - y);
    // Un color raro con alguna celda de núcleo plano (un bloque uniforme en la fuente)
    // es un color real de la imagen, no una mezcla: no se toca.
    const flat = new Set(), solid = new Set();
    if (coreSpread) {
      for (let o = 0, cell = 0; o < out.length; o += 4, cell++) {
        if (out[o + 3] === 0) continue;
        const key = (out[o] << 16) | (out[o + 1] << 8) | out[o + 2];
        if (coreSpread[cell] < minSpread) flat.add(key);
        if (coreSpread[cell] < mixedSpread) solid.add(key);
      }
    }
    const mixed = key => coreSpread && mixedSpread > 0 && counts.get(key) > maxCount && !solid.has(key);
    const frequent = keys.filter(key => counts.get(key) > maxCount && !mixed(key));
    const rare = keys.filter(key => (counts.get(key) <= maxCount || mixed(key)) && !flat.has(key));
    if (!frequent.length || !rare.length) return;
    const rgb = key => [key >> 16, (key >> 8) & 255, key & 255];
    const top = frequent.slice().sort((x, y) => counts.get(y) - counts.get(x) || x - y).slice(0, blendTop).map(rgb);
    const pairs = [];
    for (let i = 0; i < top.length; i++) {
      for (let j = i + 1; j < top.length; j++) {
        const A = top[i], D = [top[j][0] - A[0], top[j][1] - A[1], top[j][2] - A[2]];
        pairs.push({ A, B: top[j], D, L2: D[0] * D[0] + D[1] * D[1] + D[2] * D[2] });
      }
    }
    const target = new Map();
    // `frequent` va ordenado por clave y el rojo es lo más alto de la clave: solo los colores
    // con el rojo a ≤ maxDistance pueden ganar, y forman un tramo seguido (mismo orden y empates).
    const firstAtLeast = (v) => { let lo = 0, hi = frequent.length; while (lo < hi) { const m = (lo + hi) >> 1; if (frequent[m] < v) lo = m + 1; else hi = m; } return lo; };
    for (const key of rare) {
      const X = rgb(key);
      let best = -1, bestD = maxDistance + 1;
      const last = Math.min(255, X[0] + maxDistance) << 16 | 0xffff;
      for (let i = firstAtLeast(Math.max(0, X[0] - maxDistance) << 16); i < frequent.length && frequent[i] <= last; i++) {
        const f = frequent[i];
        const d = Math.max(Math.abs(X[0] - (f >> 16)), Math.abs(X[1] - ((f >> 8) & 255)), Math.abs(X[2] - (f & 255)));
        if (d < bestD) { best = f; bestD = d; }
      }
      if (best >= 0) { target.set(key, best); continue; }
      let bestR = Infinity, end = null;
      for (const { A, B, D, L2 } of pairs) {
        const t = ((X[0] - A[0]) * D[0] + (X[1] - A[1]) * D[1] + (X[2] - A[2]) * D[2]) / L2;
        if (!(t > 0 && t < 1)) continue;
        const r = Math.max(Math.abs(X[0] - (A[0] + t * D[0])), Math.abs(X[1] - (A[1] + t * D[1])), Math.abs(X[2] - (A[2] + t * D[2])));
        if (r < bestR) { bestR = r; end = t < 0.5 ? A : B; }
      }
      if (end && bestR <= blendResidual && Math.max(Math.abs(X[0] - end[0]), Math.abs(X[1] - end[1]), Math.abs(X[2] - end[2])) <= blendDistance) {
        target.set(key, (end[0] << 16) | (end[1] << 8) | end[2]);
      }
    }
    for (let o = 0; o < out.length; o += 4) {
      if (out[o + 3] === 0) continue;
      const t = target.get((out[o] << 16) | (out[o + 1] << 8) | out[o + 2]);
      if (t === undefined) continue;
      out[o] = t >> 16; out[o + 1] = (t >> 8) & 255; out[o + 2] = t & 255;
    }
  }

  return { detectGrid, reconstruct, _internals: { toChannels, transpose, quantize, labelChannels, summedTables, bandProfiles, periodicity, withSnr, coherentPower, countAxis, countCandidates, followPhase, warpPhase, notchJpeg, jpegBlockiness, stepGrid, localPeaks, rankCandidates, jointPick } };
})();

if (typeof module !== 'undefined') module.exports = PixelForgeGrid;
