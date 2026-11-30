// Reconstrucción: un pixel real por celda de una rejilla uniforme que abarca la
// imagen (o con cortes explícitos si la rejilla es deformada). Dos etapas: (1) cada
// celda vota, con peso mayor en su centro, entre las etiquetas de una cuantización
// global, y la transparencia (alfa < 128) es una etiqueta más; (2) el color es la
// media ponderada de los pixeles originales que llevan la etiqueta ganadora, con el
// peso central elevado a 16: manda el pixel más interior, menos mezclado con vecinos.
// Antes, las ventanas de cada tesela de celdas pueden desplazarse (ver local_shifts).
use std::collections::HashMap;

use crate::js::{max, min, round, to_uint8_clamped};
use crate::quantize::{quantize, to_channels};

const PALETTE_K: usize = 48;
const SEED: u32 = 1;
const COLOR_POWER: f64 = 16.0;
// Colores raros: ver snap_rare_colors.
const RARE_COUNT: usize = 2;
const RARE_DISTANCE: i32 = 20;
const BLEND_RESIDUAL: f64 = 3.0;
const BLEND_TOP: usize = 24;
const BLEND_DISTANCE: f64 = 48.0;
const RARE_MIN_SPREAD: f32 = 10.0;
const MIXED_MAX_SPREAD: f32 = 12.0;
// Fase local: ver local_shifts.
const SHIFT_TILES: f64 = 8.0;
const SHIFT_MIN_CELLS: usize = 3;
const SHIFT_GAIN: f64 = 0.7;
const STRIP_TILES: usize = 2;
const STRIP_GAIN: f64 = 0.5;

fn span(origin: f64, step: f64, i: usize, limit: usize) -> (usize, usize) {
    let lim = limit as f64;
    let a = min(lim - 1.0, max(0.0, round(origin + i as f64 * step)));
    let b = min(lim, max(a + 1.0, round(origin + (i + 1) as f64 * step)));
    (a as usize, b as usize)
}

// Peso triangular con suelo: el centro de la celda cuenta 4 veces más que el borde.
#[inline]
fn weight(p: usize, a: usize, b: usize) -> f64 {
    0.25 + 0.75 * (1.0 - (2.0 * (p as f64 + 0.5 - a as f64) / (b - a) as f64 - 1.0).abs())
}

pub fn reconstruct(
    rgba: &[u8],
    width: usize,
    height: usize,
    cols: usize,
    rows: usize,
    cuts_x: Option<&[usize]>,
    cuts_y: Option<&[usize]>,
) -> Vec<u8> {
    let step_x = width as f64 / cols as f64;
    let step_y = height as f64 / rows as f64;
    // Cortes explícitos (rejilla deformada) si la detección los dio y cuadran con el conteo.
    let cuts_x = cuts_x.filter(|c| c.len() == cols + 1);
    let cuts_y = cuts_y.filter(|c| c.len() == rows + 1);
    let q = quantize(&to_channels(rgba, width, height), PALETTE_K, SEED, rgba);
    let (labels, k) = (&q.labels, q.k);
    let transparent = k;
    let mut out = vec![0u8; cols * rows * 4];
    let mut votes = vec![0f64; k + 1];
    let mut core_spread = vec![0f32; cols * rows];
    // El peso de un pixel solo depende de su posición dentro de la celda y del tamaño de
    // esta: las celdas de igual forma comparten la tabla de pesos y de pesos^16.
    let mut shapes: HashMap<(usize, usize), (Vec<f64>, Vec<f64>)> = HashMap::new();
    let bx: Vec<(usize, usize)> = (0..cols).map(|cx| cuts_x.map_or_else(|| span(0.0, step_x, cx, width), |c| (c[cx], c[cx + 1]))).collect();
    let by: Vec<(usize, usize)> = (0..rows).map(|cy| cuts_y.map_or_else(|| span(0.0, step_y, cy, height), |c| (c[cy], c[cy + 1]))).collect();
    let shift = local_shifts(rgba, width, height, &bx, &by);
    for cy in 0..rows {
        for cx in 0..cols {
            let (x0, x1) = move_span(bx[cx].0, bx[cx].1, shift.x(cy, cx), width);
            let (y0, y1) = move_span(by[cy].0, by[cy].1, shift.y(cy, cx), height);
            let (cw, ch) = (x1 - x0, y1 - y0);
            let (wts, powered) = shapes.entry((cw, ch)).or_insert_with(|| {
                let wts: Vec<f64> = (0..ch)
                    .flat_map(|dy| {
                        let wy = weight(dy, 0, ch);
                        (0..cw).map(move |dx| wy * weight(dx, 0, cw))
                    })
                    .collect();
                let powered = wts.iter().map(|v| v.powf(COLOR_POWER)).collect();
                (wts, powered)
            });
            votes.fill(0.0);
            for y in y0..y1 {
                let row = &wts[(y - y0) * cw..(y - y0 + 1) * cw];
                for x in x0..x1 {
                    let i = y * width + x;
                    let w = row[x - x0];
                    let label = if rgba[i * 4 + 3] < 128 { transparent } else { labels[i] as usize };
                    votes[label] += w;
                }
            }
            let mut winner = 0;
            for l in 1..=k {
                if votes[l] > votes[winner] {
                    winner = l;
                }
            }
            if winner == transparent {
                continue;
            }
            let (mut r, mut g, mut b, mut a, mut ws) = (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64);
            for y in y0..y1 {
                let row = &powered[(y - y0) * cw..(y - y0 + 1) * cw];
                for x in x0..x1 {
                    let i = y * width + x;
                    if labels[i] as usize != winner || rgba[i * 4 + 3] < 128 {
                        continue;
                    }
                    let w = row[x - x0];
                    let p = i * 4;
                    r += w * rgba[p] as f64;
                    g += w * rgba[p + 1] as f64;
                    b += w * rgba[p + 2] as f64;
                    a += w * rgba[p + 3] as f64;
                    ws += w;
                }
            }
            let o = (cy * cols + cx) * 4;
            out[o] = to_uint8_clamped(r / ws);
            out[o + 1] = to_uint8_clamped(g / ws);
            out[o + 2] = to_uint8_clamped(b / ws);
            out[o + 3] = to_uint8_clamped(a / ws);
            core_spread[cy * cols + cx] = cell_core_spread(rgba, width, x0, x1, y0, y1) as f32;
        }
    }
    snap_rare_colors(&mut out, RARE_COUNT, RARE_DISTANCE, BLEND_RESIDUAL, BLEND_TOP, BLEND_DISTANCE, &core_spread, RARE_MIN_SPREAD, MIXED_MAX_SPREAD);
    out
}

// Ventana [a, b) desplazada d pixeles, dentro de [0, limit) y con al menos un pixel.
fn move_span(a: usize, b: usize, d: i64, limit: usize) -> (usize, usize) {
    let (lim, a, b) = (limit as i64, a as i64, b as i64);
    let a2 = (lim - 1).min(0.max(a + d));
    (a2 as usize, lim.min((a2 + 1).max(b + d)) as usize)
}

struct Shifts {
    dx: Vec<i64>,
    dy: Vec<i64>,
    side: usize,
    tiles_x: usize,
    row_dx: Vec<i64>,
    col_dy: Vec<i64>,
    seg_x: usize,
    seg_y: usize,
    len_x: usize,
    len_y: usize,
}

impl Shifts {
    fn tile(&self, cy: usize, cx: usize) -> usize {
        (cy / self.side) * self.tiles_x + cx / self.side
    }
    fn x(&self, cy: usize, cx: usize) -> i64 {
        self.dx[self.tile(cy, cx)] + self.row_dx[cy * self.seg_x + cx / self.len_x]
    }
    fn y(&self, cy: usize, cx: usize) -> i64 {
        self.dy[self.tile(cy, cx)] + self.col_dy[cx * self.seg_y + cy / self.len_y]
    }
}

// Mejor desplazamiento extra de un tramo; cost(e) es su varianza con el extra e.
fn best_extra(h: i64, mut cost: impl FnMut(i64) -> f64) -> i64 {
    let (mut base, mut best, mut be) = (0.0, f64::INFINITY, 0i64);
    for e in -h..=h {
        let v = cost(e);
        if e == 0 {
            base = v;
        }
        if v < best {
            best = v;
            be = e;
        }
    }
    if best < (1.0 - STRIP_GAIN) * base {
        be
    } else {
        0
    }
}

// Fase local (saltos de fase por bloques, p. ej. hojas de sprites cosidas): las celdas
// se agrupan en teselas de T×T (unas 8 por lado, T ≥ 3) y cada tesela prueba todos
// los desplazamientos enteros de sus ventanas hasta media celda en cada eje. Gana el
// que minimiza la varianza RGBA sumada de sus celdas (tablas de sumas: O(1) por
// celda), y solo se aplica si la deja por debajo del 30 % de la de no desplazar.
// Después, cada tramo de fila de celdas (dos teselas de largo) prueba un desplazamiento
// extra en x, y luego cada tramo de columna uno en y, aceptado si baja su varianza a
// menos del 50 % (filas o columnas nativas desplazadas una a una).
fn local_shifts(rgba: &[u8], width: usize, height: usize, bx: &[(usize, usize)], by: &[(usize, usize)]) -> Shifts {
    let (cols, rows, w1) = (bx.len(), by.len(), width + 1);
    let side = SHIFT_MIN_CELLS.max((cols.max(rows) as f64 / SHIFT_TILES).ceil() as usize);
    let (tc, tr) = (cols.div_ceil(side), rows.div_ceil(side));
    let mut sat = vec![[0f64; 8]; w1 * (height + 1)];
    for y in 0..height {
        let mut run = [0f64; 8];
        for x in 0..width {
            let (p, o) = ((y * width + x) * 4, (y + 1) * w1 + x + 1);
            for c in 0..4 {
                let v = rgba[p + c] as f64;
                run[c] += v;
                run[c + 4] += v * v;
            }
            for c in 0..8 {
                sat[o][c] = sat[o - w1][c] + run[c];
            }
        }
    }
    let bsum = |c: usize, x0: usize, x1: usize, y0: usize, y1: usize| {
        sat[y1 * w1 + x1][c] - sat[y0 * w1 + x1][c] - sat[y1 * w1 + x0][c] + sat[y0 * w1 + x0][c]
    };
    let variance = |x0: usize, x1: usize, y0: usize, y1: usize| {
        let n = ((x1 - x0) * (y1 - y0)) as f64;
        let mut v = 0.0;
        for c in 0..4 {
            let s1 = bsum(c, x0, x1, y0, y1);
            v += bsum(c + 4, x0, x1, y0, y1) - s1 * s1 / n;
        }
        v
    };
    let hx = (width as f64 / cols as f64 / 2.0).floor() as i64;
    let hy = (height as f64 / rows as f64 / 2.0).floor() as i64;
    let (mut dx, mut dy) = (vec![0i64; tc * tr], vec![0i64; tc * tr]);
    for ty in 0..tr {
        for tx in 0..tc {
            let (mut base, mut best, mut bsx, mut bsy) = (0.0, f64::INFINITY, 0i64, 0i64);
            for sy in -hy..=hy {
                for sx in -hx..=hx {
                    let mut v = 0.0;
                    for cy in ty * side..rows.min(ty * side + side) {
                        let (y0, y1) = move_span(by[cy].0, by[cy].1, sy, height);
                        for cx in tx * side..cols.min(tx * side + side) {
                            let (x0, x1) = move_span(bx[cx].0, bx[cx].1, sx, width);
                            v += variance(x0, x1, y0, y1);
                        }
                    }
                    if sx == 0 && sy == 0 {
                        base = v;
                    }
                    if v < best {
                        best = v;
                        bsx = sx;
                        bsy = sy;
                    }
                }
            }
            if best < (1.0 - SHIFT_GAIN) * base {
                dx[ty * tc + tx] = bsx;
                dy[ty * tc + tx] = bsy;
            }
        }
    }
    let seg_x = tc.div_ceil(STRIP_TILES.min(tc));
    let seg_y = tr.div_ceil(STRIP_TILES.min(tr));
    let (len_x, len_y) = (cols.div_ceil(seg_x), rows.div_ceil(seg_y));
    let mut sh = Shifts { dx, dy, side, tiles_x: tc, row_dx: vec![0; rows * seg_x], col_dy: vec![0; cols * seg_y], seg_x, seg_y, len_x, len_y };
    for cy in 0..rows {
        for g in 0..seg_x {
            let e = best_extra(hx, |e| {
                let mut v = 0.0;
                for cx in g * len_x..cols.min(g * len_x + len_x) {
                    let t = sh.tile(cy, cx);
                    let (a0, a1) = move_span(by[cy].0, by[cy].1, sh.dy[t], height);
                    let (b0, b1) = move_span(bx[cx].0, bx[cx].1, sh.dx[t] + e, width);
                    v += variance(b0, b1, a0, a1);
                }
                v
            });
            sh.row_dx[cy * seg_x + g] = e;
        }
    }
    for cx in 0..cols {
        for g in 0..seg_y {
            let e = best_extra(hy, |e| {
                let mut v = 0.0;
                for cy in g * len_y..rows.min(g * len_y + len_y) {
                    let (a0, a1) = move_span(by[cy].0, by[cy].1, sh.dy[sh.tile(cy, cx)] + e, height);
                    let (b0, b1) = move_span(bx[cx].0, bx[cx].1, sh.x(cy, cx), width);
                    v += variance(b0, b1, a0, a1);
                }
                v
            });
            sh.col_dy[cx * seg_y + g] = e;
        }
    }
    sh
}

// Dispersión del núcleo de una celda: desviación típica máxima por canal de los
// pixeles opacos de su mitad central.
fn cell_core_spread(rgba: &[u8], width: usize, x0: usize, x1: usize, y0: usize, y1: usize) -> f64 {
    let (qx, qy) = ((x1 - x0) / 4, (y1 - y0) / 4);
    let mut n = 0u32;
    let (mut sum, mut sq) = ([0f64; 3], [0f64; 3]);
    for y in y0 + qy..y1 - qy {
        for x in x0 + qx..x1 - qx {
            let p = (y * width + x) * 4;
            if rgba[p + 3] < 128 {
                continue;
            }
            n += 1;
            for c in 0..3 {
                let v = rgba[p + c] as f64;
                sum[c] += v;
                sq[c] += v * v;
            }
        }
    }
    if n < 2 {
        return 0.0;
    }
    let n = n as f64;
    let mut worst = 0f64;
    for c in 0..3 {
        let m = sum[c] / n;
        worst = worst.max(sq[c] / n - m * m);
    }
    worst.max(0.0).sqrt()
}

// Colores raros: un color (RGB exacto) que aparece en `max_count` celdas opacas o
// menos suele ser una mezcla de borde, no un color de la paleta. Se reemplaza:
// (1) por el color frecuente más cercano si está a L∞ ≤ `max_distance` en RGB; si no,
// (2) si cae a L∞ ≤ `blend_residual` del segmento entre dos de los `blend_top` colores
// frecuentes más usados (una mezcla de ambos), por el extremo más cercano, siempre
// que este quede a L∞ ≤ `blend_distance`.
// Los empates van al menor RGB o al primer par. El alfa de la celda no cambia.
fn snap_rare_colors(
    out: &mut [u8],
    max_count: usize,
    max_distance: i32,
    blend_residual: f64,
    blend_top: usize,
    blend_distance: f64,
    core_spread: &[f32],
    min_spread: f32,
    mixed_spread: f32,
) {
    let key = |p: &[u8]| ((p[0] as i32) << 16) | ((p[1] as i32) << 8) | p[2] as i32;
    let rgb = |k: i32| [(k >> 16) as f64, ((k >> 8) & 255) as f64, (k & 255) as f64];
    let mut counts: HashMap<i32, usize> = HashMap::new();
    for p in out.chunks_exact(4).filter(|p| p[3] != 0) {
        *counts.entry(key(p)).or_insert(0) += 1;
    }
    let mut keys: Vec<i32> = counts.keys().copied().collect();
    keys.sort_unstable();
    // Un color raro con alguna celda de núcleo plano (un bloque uniforme en la fuente)
    // es un color real de la imagen, no una mezcla: no se toca. Un color de más celdas
    // sin ninguna de núcleo plano (< mixed_spread) es una mezcla repetida: cuenta como raro.
    let mut flat: std::collections::HashSet<i32> = std::collections::HashSet::new();
    let mut solid: std::collections::HashSet<i32> = std::collections::HashSet::new();
    for (cell, p) in out.chunks_exact(4).enumerate() {
        if p[3] == 0 {
            continue;
        }
        if core_spread[cell] < min_spread {
            flat.insert(key(p));
        }
        if core_spread[cell] < mixed_spread {
            solid.insert(key(p));
        }
    }
    let mixed = |k: &i32| mixed_spread > 0.0 && counts[k] > max_count && !solid.contains(k);
    let frequent: Vec<i32> = keys.iter().copied().filter(|k| counts[k] > max_count && !mixed(k)).collect();
    let rare: Vec<i32> = keys.iter().copied().filter(|k| (counts[k] <= max_count || mixed(k)) && !flat.contains(k)).collect();
    if frequent.is_empty() || rare.is_empty() {
        return;
    }
    let mut by_count = frequent.clone();
    by_count.sort_by(|x, y| counts[y].cmp(&counts[x]).then(x.cmp(y)));
    let top: Vec<[f64; 3]> = by_count.iter().take(blend_top).map(|&k| rgb(k)).collect();
    let mut pairs: Vec<([f64; 3], [f64; 3], [f64; 3], f64)> = Vec::new();
    for i in 0..top.len() {
        for j in i + 1..top.len() {
            let (a, b) = (top[i], top[j]);
            let d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            pairs.push((a, b, d, d[0] * d[0] + d[1] * d[1] + d[2] * d[2]));
        }
    }
    let mut target: HashMap<i32, i32> = HashMap::new();
    for &k in &rare {
        let (r, g, b) = (k >> 16, (k >> 8) & 255, k & 255);
        let (mut best, mut best_d) = (-1i32, max_distance + 1);
        for &f in &frequent {
            let d = (r - (f >> 16)).abs().max((g - ((f >> 8) & 255)).abs()).max((b - (f & 255)).abs());
            if d < best_d {
                best = f;
                best_d = d;
            }
        }
        if best >= 0 {
            target.insert(k, best);
            continue;
        }
        let x = rgb(k);
        let (mut best_r, mut end): (f64, Option<[f64; 3]>) = (f64::INFINITY, None);
        for &(a, bb, d, l2) in &pairs {
            let t = ((x[0] - a[0]) * d[0] + (x[1] - a[1]) * d[1] + (x[2] - a[2]) * d[2]) / l2;
            if !(t > 0.0 && t < 1.0) {
                continue;
            }
            let res = (x[0] - (a[0] + t * d[0])).abs()
                .max((x[1] - (a[1] + t * d[1])).abs())
                .max((x[2] - (a[2] + t * d[2])).abs());
            if res < best_r {
                best_r = res;
                end = Some(if t < 0.5 { a } else { bb });
            }
        }
        if let Some(e) = end {
            let dist = (x[0] - e[0]).abs().max((x[1] - e[1]).abs()).max((x[2] - e[2]).abs());
            if best_r <= blend_residual && dist <= blend_distance {
                target.insert(k, ((e[0] as i32) << 16) | ((e[1] as i32) << 8) | e[2] as i32);
            }
        }
    }
    for p in out.chunks_exact_mut(4).filter(|p| p[3] != 0) {
        if let Some(&t) = target.get(&key(p)) {
            p[0] = (t >> 16) as u8;
            p[1] = ((t >> 8) & 255) as u8;
            p[2] = (t & 255) as u8;
        }
    }
}
