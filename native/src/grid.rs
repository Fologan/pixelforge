// Detección del grid de pseudo-pixeles: port de detectGrid de grid.js, con el mismo
// orden de operaciones en coma flotante para dar los mismos resultados.
use std::collections::HashMap;
use std::f64::consts::PI;

use crate::js::{self, cmp_asc, finite_or_zero, floor, hypot, max, min, or_one, round};
use crate::quantize::{quantize, to_channels, Channels, Quantized};

pub const MAX_PIXELS: usize = 4_000_000;

fn transpose(channels: &Channels, width: usize, height: usize) -> Channels {
    // Por bloques de 32×32: escrituras locales en memoria.
    channels
        .iter()
        .map(|src| {
            let mut dst = vec![0f32; src.len()];
            for y0 in (0..height).step_by(32) {
                for x0 in (0..width).step_by(32) {
                    let (y1, x1) = ((y0 + 32).min(height), (x0 + 32).min(width));
                    for y in y0..y1 {
                        let row = y * width;
                        for x in x0..x1 {
                            dst[x * height + y] = src[row + x];
                        }
                    }
                }
            }
            dst
        })
        .collect()
}

// Rejilla logarítmica de pasos candidatos.
fn step_grid(min_step: f64, max_step: f64, ratio: f64) -> Vec<f64> {
    let mut steps = Vec::new();
    let mut s = min_step;
    while s <= max_step {
        steps.push(s);
        s *= ratio;
    }
    steps
}

// Tablas de suma 2D de cada canal y de la suma de cuadrados: el error de una celda
// (varianza dentro de ella por su área) sale en O(1). Las tablas de los canales van
// intercaladas (`tables[o * nt + c]`): las esquinas de una caja caen en pocas líneas de caché.
struct Sat {
    tables: Vec<f64>,
    nt: usize,
    squares: Vec<f64>,
    width: usize,
    height: usize,
}

fn summed_tables(channels: &Channels, width: usize, height: usize) -> Sat {
    let w1 = width + 1;
    let nc = channels.len();
    let mut tables = vec![0f64; w1 * (height + 1) * nc];
    let mut squares = vec![0f64; w1 * (height + 1)];
    let mut row_sums = vec![0f64; nc + 1];
    for y in 0..height {
        row_sums.fill(0.0);
        for x in 0..width {
            let (i, o) = (y * width + x, (y + 1) * w1 + x + 1);
            let mut q = 0.0;
            for c in 0..nc {
                let v = channels[c][i] as f64;
                row_sums[c] += v;
                q += v * v;
                tables[o * nc + c] = tables[(o - w1) * nc + c] + row_sums[c];
            }
            row_sums[nc] += q;
            squares[o] = squares[o - w1] + row_sums[nc];
        }
    }
    Sat { tables, nt: nc, squares, width, height }
}

fn label_channels(q: &Quantized) -> Channels {
    (0..q.dims)
        .map(|d| q.labels.iter().map(|&l| q.centers[l as usize * q.dims + d] as f32).collect())
        .collect()
}

// Perfiles de borde por bandas: para cada banda de líneas, la suma de |Δ| (primera
// diferencia, bordes nítidos) o |Δ²| (segunda, rampas suaves) a lo largo del eje.
fn band_profiles(channels: &Channels, length: usize, lines: usize, band_height: usize, order: usize) -> Vec<Vec<f64>> {
    let n = length.saturating_sub(order);
    let bands = 1.max(lines / band_height);
    let mut profiles = Vec::with_capacity(bands);
    for b in 0..bands {
        let mut prof = vec![0f64; n];
        let l0 = round((b * lines) as f64 / bands as f64) as usize;
        let l1 = round(((b + 1) * lines) as f64 / bands as f64) as usize;
        for ch in channels {
            for line in l0..l1 {
                let row = &ch[line * length..(line + 1) * length];
                if order == 1 {
                    for x in 0..n {
                        prof[x] += (row[x + 1] as f64 - row[x] as f64).abs();
                    }
                } else {
                    for x in 0..n {
                        prof[x] += (row[x + 2] as f64 - 2.0 * row[x + 1] as f64 + row[x] as f64).abs();
                    }
                }
            }
        }
        profiles.push(prof);
    }
    profiles
}

fn prefix(p: &[f64]) -> Vec<f64> {
    let mut c = vec![0f64; p.len() + 1];
    for i in 0..p.len() {
        c[i + 1] = c[i] + p[i];
    }
    c
}

fn profile_pyramid(profiles: &[Vec<f64>], min_length: usize) -> Vec<Vec<Vec<f64>>> {
    let mut levels = vec![profiles.to_vec()];
    while levels.last().unwrap()[0].len() >= 2 * min_length {
        let next = levels
            .last()
            .unwrap()
            .iter()
            .map(|p| (0..p.len() >> 1).map(|i| p[2 * i] + p[2 * i + 1]).collect())
            .collect();
        levels.push(next);
    }
    levels.iter().map(|level| level.iter().map(|p| prefix(p)).collect()).collect()
}

#[derive(Clone, Copy)]
struct ScanPoint {
    step: f64,
    fund: f64,
    raw: f64,
    snr: f64,
}

// Media de semiancho `half` (fraccionario) centrada en x + 0.5 sobre la suma acumulada c.
#[inline(always)]
fn box_mean(c: &[f64], n: usize, x: usize, half: f64) -> f64 {
    let xc = x as f64 + 0.5;
    let lo = max(0.0, xc - half);
    let hi = min(n as f64, xc + half);
    let il = lo as usize;
    let ih = (n - 1).min(hi as usize);
    let a = c[il] + (c[il + 1] - c[il]) * (lo - il as f64);
    let b = c[ih] + (c[ih + 1] - c[ih]) * (hi - ih as f64);
    (b - a) / (hi - lo)
}

// box_mean cuando la caja cae entera dentro de (0, n): los recortes son la identidad.
#[inline(always)]
fn box_inner(c: &[f64], xc: f64, half: f64) -> f64 {
    let (lo, hi) = (xc - half, xc + half);
    let (fl, fh) = (lo as i64, hi as i64);
    let (il, ih) = (fl as usize, fh as usize);
    let a = c[il] + (c[il + 1] - c[il]) * (lo - fl as f64);
    let b = c[ih] + (c[ih + 1] - c[ih]) * (hi - fh as f64);
    (b - a) / (hi - lo)
}

// Fuerza de la línea fundamental 1/s en los perfiles, con fase libre por tesela.
// Antes, un paso banda simétrico en log-frecuencia (media móvil de semiancho s/8
// menos la de 2s) quita la escala de contenido y deja s y s/2 en igualdad de
// condiciones. El valor es la fracción de la energía de la banda que cae en la línea,
// menos lo esperable con ruido.
fn periodicity(raw_profiles: &[Vec<f64>], steps: &[f64], min_cell: f64) -> Vec<ScanPoint> {
    let pyramid = profile_pyramid(raw_profiles, 64);
    let mut band = vec![0f64; raw_profiles[0].len()];
    steps
        .iter()
        .map(|&step| {
            let mut level = 0usize;
            while level + 1 < pyramid.len() && step / (1u64 << (level + 1)) as f64 >= min_cell {
                level += 1;
            }
            let s = step / (1u64 << level) as f64;
            let prefixes = &pyramid[level];
            let n = prefixes[0].len() - 1;
            let nf = n as f64;
            let fine = max(0.5, s / 8.0);
            let coarse = 2.0 * s;
            let tiles = max(1.0, round(nf / min(nf, max(32.0, 12.0 * s)))) as usize;
            let (cw, sw) = ((2.0 * PI / s).cos(), (2.0 * PI / s).sin());
            let (mut energy, mut line, mut expected) = (0.0f64, 0.0f64, 0.0f64);
            let xc = |x: usize| x as i64 as f64 + 0.5;
            for c in prefixes {
                // Paso banda de toda la banda (las teselas la parten en tramos). En el tramo
                // central la caja ancha cabe en (0, n), y con ella la estrecha (coarse > fine).
                let inside_lo = (0..n).find(|&x| xc(x) - coarse > 0.0).unwrap_or(n);
                let inside_hi = (inside_lo..n).find(|&x| !(xc(x) + coarse < nf)).unwrap_or(n);
                for x in (0..inside_lo).chain(inside_hi..n) {
                    band[x] = box_mean(c, n, x, fine) - box_mean(c, n, x, coarse);
                }
                for x in inside_lo..inside_hi {
                    band[x] = box_inner(c, xc(x), fine) - box_inner(c, xc(x), coarse);
                }
                for t in 0..tiles {
                    let x0 = round((t * n) as f64 / tiles as f64) as usize;
                    let x1 = round(((t + 1) * n) as f64 / tiles as f64) as usize;
                    let len = (x1 - x0) as f64;
                    let (mut e, mut re, mut im, mut cr, mut ci) = (0.0f64, 0.0f64, 0.0f64, 1.0f64, 0.0f64);
                    for &v in &band[x0..x1] {
                        e += v * v;
                        re += v * cr;
                        im += v * ci;
                        let nr = cr * cw - ci * sw;
                        ci = ci * cw + cr * sw;
                        cr = nr;
                    }
                    energy += e;
                    line += (re * re + im * im) / (len / 2.0);
                    expected += e * 2.0 / len;
                }
            }
            ScanPoint {
                step,
                fund: if energy > 0.0 { (line - expected) / energy } else { 0.0 },
                raw: if energy > 0.0 { line / energy } else { 0.0 },
                snr: 0.0,
            }
        })
        .collect()
}

// Potencia coherente a lo largo de toda la banda en la frecuencia 1/s (fase global
// por banda, o por tramos): estrecha en s, fija el paso con precisión sub-pixel.
fn coherent_power(profiles: &[Vec<f64>], s: f64, tiles: usize) -> f64 {
    let n = profiles[0].len();
    let (cw, sw) = ((2.0 * PI / s).cos(), (2.0 * PI / s).sin());
    let mut total = 0.0;
    for t in 0..tiles {
        let x0 = round((t * n) as f64 / tiles as f64) as usize;
        let x1 = round(((t + 1) * n) as f64 / tiles as f64) as usize;
        for prof in profiles {
            let (mut re, mut im, mut cr, mut ci) = (0.0f64, 0.0f64, 1.0f64, 0.0f64);
            for &v in &prof[x0..x1] {
                re += v * cr;
                im += v * ci;
                let nr = cr * cw - ci * sw;
                ci = ci * cw + cr * sw;
                cr = nr;
            }
            total += re * re + im * im;
        }
    }
    total
}

// Potencia coherente con fase libre en K tramos del eje, con los cortes elegidos para
// maximizarla (programación dinámica sobre W ventanas; tramos de al menos W/6).
// Devuelve también la potencia con fase libre en cada ventana (cota superior: mide
// cuánto deriva la fase dentro de los tramos).
fn segment_power(profiles: &[Vec<f64>], s: f64, k_max: usize) -> (f64, f64) {
    let n = profiles[0].len();
    let nf = n as f64;
    let w_count = max(4.0, min(24.0, floor(nf / s))) as usize;
    let min_len = max(1.0, round(w_count as f64 / 6.0)) as usize;
    let k_max = k_max.min(w_count / min_len);
    let (cw, sw) = ((2.0 * PI / s).cos(), (2.0 * PI / s).sin());
    let stride = w_count + 1;
    let mut re = vec![0.0f64; profiles.len() * stride];
    let mut im = vec![0.0f64; profiles.len() * stride];
    for (b, prof) in profiles.iter().enumerate() {
        let (mut cr, mut ci, mut w, mut r, mut m) = (1.0f64, 0.0f64, 0usize, 0.0f64, 0.0f64);
        let mut end = round(nf / w_count as f64) as usize;
        for (x, &v) in prof.iter().enumerate() {
            while x >= end {
                re[b * stride + w + 1] = r;
                im[b * stride + w + 1] = m;
                w += 1;
                end = round(((w + 1) as f64 * nf) / w_count as f64) as usize;
            }
            r += v * cr;
            m += v * ci;
            let nr = cr * cw - ci * sw;
            ci = ci * cw + cr * sw;
            cr = nr;
        }
        while w < w_count {
            re[b * stride + w + 1] = r;
            im[b * stride + w + 1] = m;
            w += 1;
        }
    }
    let seg = |i: usize, j: usize| {
        let mut g = 0.0;
        for b in 0..profiles.len() {
            let o = b * stride;
            let (dr, di) = (re[o + j] - re[o + i], im[o + j] - im[o + i]);
            g += dr * dr + di * di;
        }
        g
    };
    let mut prev = vec![f64::NEG_INFINITY; stride];
    prev[0] = 0.0;
    for k in 1..=k_max {
        let mut cur = vec![f64::NEG_INFINITY; stride];
        for j in min_len * k..=w_count {
            for i in min_len * (k - 1)..=j - min_len {
                if prev[i] == f64::NEG_INFINITY {
                    continue;
                }
                let v = prev[i] + seg(i, j);
                if v > cur[j] {
                    cur[j] = v;
                }
            }
        }
        prev = cur;
    }
    let mut windows = 0.0;
    for w in 0..w_count {
        windows += seg(w, w + 1);
    }
    (prev[w_count], windows)
}

// SNR de cada paso: potencia de línea frente a la mediana de sus vecinos en log-paso.
fn with_snr(scan: &mut [ScanPoint], half: usize) {
    let len = scan.len();
    let mut vals = Vec::with_capacity(2 * half + 1);
    for i in 0..len {
        vals.clear();
        for j in i.saturating_sub(half)..=(len - 1).min(i + half) {
            if j.abs_diff(i) > 2 {
                vals.push(scan[j].raw);
            }
        }
        vals.sort_by(|a, b| cmp_asc(*a, *b));
        let median = vals.get(vals.len() >> 1).copied().unwrap_or(f64::NAN);
        scan[i].snr = scan[i].raw / max(1e-9, median);
    }
}

fn local_peaks(scan: &[ScanPoint]) -> Vec<ScanPoint> {
    let last = scan.len().wrapping_sub(1);
    scan.iter()
        .enumerate()
        .filter(|&(i, p)| (i == 0 || p.snr >= scan[i - 1].snr) && (i == last || p.snr > scan[i + 1].snr))
        .map(|(_, p)| *p)
        .collect()
}

// Bloques JPEG: exceso relativo de |Δ| de luma justo en las fronteras 8k-1|8k frente
// al resto de posiciones módulo 8.
fn jpeg_blockiness(luma: &[f32], length: usize, lines: usize) -> f64 {
    let mut sums = [0f64; 8];
    let mut counts = [0f64; 8];
    for line in 0..lines {
        let base = line * length;
        for x in 0..length.saturating_sub(1) {
            sums[x & 7] += (luma[base + x + 1] as f64 - luma[base + x] as f64).abs();
            counts[x & 7] += 1.0;
        }
    }
    let m: Vec<f64> = (0..8).map(|i| sums[i] / max(1.0, counts[i])).collect();
    // Un grid de 4 px (o 2 px) en fase 0 sube también la posición 3; JPEG no.
    let mut refs = [m[0], m[1], m[2], m[4], m[5], m[6]];
    refs.sort_by(|a, b| cmp_asc(*a, *b));
    let r = refs[2];
    min(m[7] - r, m[7] - m[3]) / max(1e-6, r)
}

// ---- Etapa de conteo: rejilla uniforme o deformada ----
// Posición del borde que mide la muestra x de un perfil: entre los pixeles x y x+1
// (orden 1) o en el pixel x+1 (orden 2), en coordenadas continuas.
#[inline]
fn edge_pos(x: usize, order: usize) -> f64 {
    if order == 1 { x as f64 + 1.0 } else { x as f64 + 1.5 }
}

fn positions(n: usize, order: usize) -> Vec<f64> {
    (0..n).map(|x| edge_pos(x, order)).collect()
}

fn centered(p: &[f64]) -> Vec<f64> {
    let mut m = 0.0;
    for &v in p {
        m += v;
    }
    m /= p.len() as f64;
    p.iter().map(|v| v - m).collect()
}

// Muesca JPEG: las muestras que caen en una frontera de bloque de 8 px se sustituyen
// por la media de sus vecinas, para que la retícula JPEG no arrastre la fase.
fn notch_jpeg(p: &[f64], order: usize) -> Vec<f64> {
    let hit = |x: usize| if order == 1 { (x + 1) % 8 == 0 } else { (x + 1) % 8 == 0 || (x + 2) % 8 == 0 };
    let mut q = p.to_vec();
    for x in 0..p.len() {
        if hit(x) {
            let mut a = x as isize - 1;
            while a >= 0 && hit(a as usize) {
                a -= 1;
            }
            let mut b = x + 1;
            while b < p.len() && hit(b) {
                b += 1;
            }
            q[x] = if a >= 0 && b < p.len() {
                (p[a as usize] + p[b]) / 2.0
            } else if a >= 0 {
                p[a as usize]
            } else {
                p.get(b).copied().unwrap_or(f64::NAN)
            };
        }
    }
    q
}

// Fase integrada φ(t): lineal (t / s0) o a tramos entre los centros de las ventanas.
enum PhiAt {
    Linear(f64),
    Piecewise { centers: Vec<f64>, sm: Vec<f64>, f_in: f64, f_out: f64, s: f64, hop: f64 },
}

impl PhiAt {
    fn at(&self, t: f64) -> f64 {
        match self {
            PhiAt::Linear(s0) => t / s0,
            PhiAt::Piecewise { centers, sm, f_in, f_out, s, hop } => {
                if t <= centers[0] {
                    return f_in * t;
                }
                let mut acc = f_in * centers[0];
                for j in 0..sm.len() {
                    let (a, b) = (centers[j], centers[j + 1]);
                    let f = 1.0 / s + sm[j] / hop;
                    if t <= b {
                        return acc + f * (t - a);
                    }
                    acc += f * (b - a);
                }
                acc + f_out * (t - centers[centers.len() - 1])
            }
        }
    }
}

struct Track {
    cycles: f64,
    rel: f64,
    phi_at: PhiAt,
}

fn median_of(window: &[f64], buf: &mut Vec<f64>) -> f64 {
    buf.clear();
    buf.extend_from_slice(window);
    buf.sort_by(|a, b| cmp_asc(*a, *b));
    buf[buf.len() >> 1]
}

// Seguimiento de la fase de la fundamental: cada banda se demodula en ventanas de 4
// celdas; el incremento de fase entre ventanas vecinas (sumado entre bandas, así la
// fase propia de cada banda se cancela) da la frecuencia local, depurada con una
// mediana contra saltos y suavizada. Integrarla da la fase φ(t) y las celdas contadas
// (válido con deriva). rel mide cuánto de la energía del perfil explica la línea.
fn follow_phase(profiles: &[Vec<f64>], order: usize, extent: usize, s0: f64, iters: usize) -> Track {
    let n = profiles[0].len();
    let nf = n as f64;
    let ext = extent as f64;
    let mut s = s0;
    let mut out = Track { cycles: ext / s0, rel: 0.0, phi_at: PhiAt::Linear(s0) };
    let cprof: Vec<Vec<f64>> = profiles.iter().map(|p| centered(p)).collect();
    let mut energy = 0.0;
    for p in &cprof {
        for v in p {
            energy += v * v;
        }
    }
    let bands = profiles.len() as f64;
    let mut ec = vec![0f64; n];
    let mut es = vec![0f64; n];
    let mut cre = vec![0f64; n + 1];
    let mut cim = vec![0f64; n + 1];
    let mut buf = Vec::with_capacity(7);
    for _ in 0..iters {
        let win = max(4.0, round(4.0 * s));
        let hop = max(1.0, s);
        let mut centers = Vec::new();
        let mut c = win / 2.0;
        while c + win / 2.0 <= nf {
            centers.push(c);
            c += hop;
        }
        if centers.len() < 4 {
            return out;
        }
        for t in 0..n {
            let a = -2.0 * PI * edge_pos(t, order) / s;
            ec[t] = a.cos();
            es[t] = a.sin();
        }
        let zs: Vec<Vec<(f64, f64)>> = cprof
            .iter()
            .map(|p| {
                for t in 0..n {
                    cre[t + 1] = cre[t] + p[t] * ec[t];
                    cim[t + 1] = cim[t] + p[t] * es[t];
                }
                centers
                    .iter()
                    .map(|&c| {
                        let t0 = round(c - win / 2.0) as usize;
                        let t1 = round(c + win / 2.0) as usize;
                        (cre[t1] - cre[t0], cim[t1] - cim[t0])
                    })
                    .collect()
            })
            .collect();
        let len = centers.len() - 1;
        let mut inc = Vec::with_capacity(len);
        let mut wt = Vec::with_capacity(len);
        for j in 0..len {
            let (mut re, mut im) = (0.0f64, 0.0f64);
            for z in &zs {
                let ((a, b), (c, d)) = (z[j + 1], z[j]);
                re += a * c + b * d;
                im += b * c - a * d;
            }
            inc.push(im.atan2(re) / (2.0 * PI));
            wt.push(hypot(re, im));
        }
        let med: Vec<f64> = (0..len).map(|i| median_of(&inc[i.saturating_sub(3)..len.min(i + 4)], &mut buf)).collect();
        let clean: Vec<f64> = (0..len).map(|i| if (inc[i] - med[i]).abs() > 0.12 { med[i] } else { inc[i] }).collect();
        let sm: Vec<f64> = (0..len)
            .map(|i| {
                let (mut a, mut w) = (0.0f64, 0.0f64);
                for j in i.saturating_sub(3)..=(len - 1).min(i + 3) {
                    a += wt[j] * clean[j];
                    w += wt[j];
                }
                if w > 0.0 { a / w } else { 0.0 }
            })
            .collect();
        let f_in = 1.0 / s + sm[0] / hop;
        let f_out = 1.0 / s + sm[len - 1] / hop;
        let mut cycles = f_in * centers[0] + f_out * (ext - centers[centers.len() - 1]);
        for j in 0..len {
            cycles += (centers[j + 1] - centers[j]) * (1.0 / s + sm[j] / hop);
        }
        let mut strength = 0.0;
        for &w in &wt {
            strength += w;
        }
        strength /= len as f64;
        out = Track {
            cycles,
            rel: strength / (energy / bands * win + 1e-9) * bands,
            phi_at: PhiAt::Piecewise { centers, sm, f_in, f_out, s, hop },
        };
        s = ext / cycles;
    }
    out
}

struct Coherence {
    f: f64,
    zb: Vec<(f64, f64)>,
    cs: Vec<f64>,
    sn: Vec<f64>,
}

fn coherence(cprof: &[Vec<f64>], phi: &[f64]) -> Coherence {
    let cs: Vec<f64> = phi.iter().map(|v| (2.0 * PI * v).cos()).collect();
    let sn: Vec<f64> = phi.iter().map(|v| (2.0 * PI * v).sin()).collect();
    let mut f = 0.0;
    let zb = cprof
        .iter()
        .map(|v| {
            let (mut re, mut im) = (0.0f64, 0.0f64);
            for x in 0..phi.len() {
                re += v[x] * cs[x];
                im -= v[x] * sn[x];
            }
            f += re * re + im * im;
            (re, im)
        })
        .collect();
    Coherence { f, zb, cs, sn }
}

struct Warp {
    f: f64,
    phi: Vec<f64>,
    cycles: f64,
}

// Ajuste de la fase deformada, tipo Gauss-Newton: demodula con φ, alinea la fase de
// cada banda, suaviza el residuo en ~1.5 celdas, lo desenrolla siguiendo los puntos
// fiables y lo ajusta por mínimos cuadrados ponderados con c + β t/L + Σ a_k sin(πkt/L)
// (de grueso a fino: k crece con las iteraciones). Devuelve φ, su coherencia
// Σ_banda |Σ_x p e^{-2πiφ}|² y las celdas φ(L) - φ(0).
fn warp_phase(cprof: &[Vec<f64>], order: usize, extent: f64, phi0: Vec<f64>, kmax: usize, iters: usize) -> Warp {
    let n = phi0.len();
    let np = kmax + 2;
    let pos = positions(n, order);
    let mut basis = vec![vec![1f64; n], pos.iter().map(|t| t / extent).collect::<Vec<f64>>()];
    for k in 1..=kmax {
        basis.push(pos.iter().map(|&t| (PI * k as f64 * t / extent).sin()).collect());
    }
    let mut phi = phi0;
    let mut cur = coherence(cprof, &phi);
    let mut zr = vec![0f64; n];
    let mut zi = vec![0f64; n];
    let mut cr = vec![0f64; n + 1];
    let mut ci = vec![0f64; n + 1];
    let mut rr = vec![0f64; n];
    let mut ww = vec![0f64; n];
    for it in 0..iters {
        zr.fill(0.0);
        zi.fill(0.0);
        for (b, v) in cprof.iter().enumerate() {
            let (re, im) = cur.zb[b];
            let m = or_one(hypot(re, im));
            let (ar, ai) = (re / m, -im / m);
            for x in 0..n {
                let (er, ei) = (cur.cs[x], -cur.sn[x]);
                zr[x] += v[x] * (er * ar - ei * ai);
                zi[x] += v[x] * (er * ai + ei * ar);
            }
        }
        let cell = extent / max(1.0, phi[n - 1] - phi[0]) * (if it < 2 { 3.0 } else { 1.5 });
        let h = max(1.0, round(cell / 2.0)) as usize;
        for x in 0..n {
            cr[x + 1] = cr[x] + zr[x];
            ci[x + 1] = ci[x] + zi[x];
        }
        let mut wmax = 0.0;
        for x in 0..n {
            let (a, b) = (x.saturating_sub(h), n.min(x.saturating_add(h).saturating_add(1)));
            let (re, im) = (cr[b] - cr[a], ci[b] - ci[a]);
            ww[x] = hypot(re, im);
            rr[x] = im.atan2(re) / (2.0 * PI);
            if ww[x] > wmax {
                wmax = ww[x];
            }
        }
        let mut prev: Option<f64> = None;
        for x in 0..n {
            if let Some(p) = prev {
                rr[x] += round(p - rr[x]);
            }
            if ww[x] < 0.15 * wmax {
                ww[x] *= 0.2;
                continue;
            }
            prev = Some(rr[x]);
        }
        let pact = kmax.min(2 + 2 * it) + 2;
        let mut mm = vec![vec![0f64; np]; np];
        let mut rhs = vec![0f64; np];
        for x in 0..n {
            let w = ww[x];
            if w <= 0.0 {
                continue;
            }
            for p in 0..pact {
                let bw = basis[p][x] * w;
                rhs[p] += bw * rr[x];
                let row = &mut mm[p];
                for q in 0..pact {
                    row[q] += bw * basis[q][x];
                }
            }
        }
        for p in pact..np {
            mm[p][p] = 1.0;
        }
        for p in 0..np {
            mm[p][p] += 1e-9 * (mm[p][p] + 1.0);
        }
        for i in 0..np {
            for j in i + 1..np {
                let f = mm[j][i] / mm[i][i];
                for k in i..np {
                    mm[j][k] -= f * mm[i][k];
                }
                rhs[j] -= f * rhs[i];
            }
        }
        let mut c = vec![0f64; np];
        for i in (0..np).rev() {
            let mut v = rhs[i];
            for k in i + 1..np {
                v -= mm[i][k] * c[k];
            }
            c[i] = v / mm[i][i];
        }
        let next_phi: Vec<f64> = (0..n)
            .map(|x| {
                let mut d = 0.0;
                for p in 1..np {
                    d += c[p] * basis[p][x];
                }
                phi[x] + d
            })
            .collect();
        let next = coherence(cprof, &next_phi);
        if next.f < cur.f && it >= 3 {
            break;
        }
        phi = next_phi;
        cur = next;
    }
    let slope = (phi[n - 1] - phi[n - 2]) / (pos[n - 1] - pos[n - 2]);
    let cycles = phi[n - 1] + slope * (extent - pos[n - 1]) - (phi[0] - slope * pos[0]);
    Warp { f: cur.f, phi, cycles }
}

// Fase de los bordes: φ* tal que los bordes caen donde φ(t) - φ* es entero (media de
// las fases por banda, ponderada por su potencia).
fn edge_phase(cprof: &[Vec<f64>], phi: &[f64]) -> f64 {
    let (mut re, mut im) = (0.0f64, 0.0f64);
    let cs: Vec<f64> = phi.iter().map(|v| (2.0 * PI * v).cos()).collect();
    let sn: Vec<f64> = phi.iter().map(|v| (2.0 * PI * v).sin()).collect();
    for v in cprof {
        let (mut r, mut i) = (0.0f64, 0.0f64);
        for x in 0..phi.len() {
            r += v[x] * cs[x];
            i -= v[x] * sn[x];
        }
        let m = hypot(r, i);
        re += r * m;
        im += i * m;
    }
    -im.atan2(re) / (2.0 * PI)
}

// Cortes donde φ(t) - φ* cruza un entero (φ interpolada linealmente, extrapolada en los extremos).
fn phase_cuts(phi: &[f64], pos: &[f64], extent: usize, phi_star: f64) -> Vec<usize> {
    let n = phi.len();
    let at = |t: f64| {
        let i = min((n - 2) as f64, max(0.0, floor(t - pos[0]))) as usize;
        phi[i] + (t - pos[i]) * (phi[i + 1] - phi[i]) / (pos[i + 1] - pos[i])
    };
    // Barrido monótono: un corte por entero, en el primer pixel en que φ lo alcanza
    // (una φ no monótona cerca de los bordes no duplica cortes).
    let mut out = vec![0usize];
    let mut next = floor(at(0.0) - phi_star + 1e-6) + 1.0;
    for t in 1..extent {
        let v = at(t as f64) - phi_star;
        if v >= next {
            out.push(t);
            next = floor(v) + 1.0;
        }
    }
    out.push(extent);
    out
}

// Error intra-segmento (1D, luma) de unos cortes, relativo a la varianza de cada línea.
fn cell_error(luma: &[f32], extent: usize, lines: usize, cuts: &[usize]) -> f64 {
    let stride = 1.max(lines / 128);
    let mut s1 = vec![0f64; extent + 1];
    let mut s2 = vec![0f64; extent + 1];
    let (mut e, mut total) = (0.0f64, 0.0f64);
    for line in (0..lines).step_by(stride) {
        let o = line * extent;
        for x in 0..extent {
            let v = luma[o + x] as f64;
            s1[x + 1] = s1[x] + v;
            s2[x + 1] = s2[x] + v * v;
        }
        total += s2[extent] - s1[extent] * s1[extent] / extent as f64;
        for w in cuts.windows(2) {
            let (a, b) = (w[0], w[1]);
            if b > a {
                let s = s1[b] - s1[a];
                e += s2[b] - s2[a] - s * s / (b - a) as f64;
            }
        }
    }
    e / or_one(total)
}

// Ranking de conteos: logit condicional sobre los rasgos de count_candidates, ajustado
// con corpus propios de calibración. Gana el de mayor peso·rasgo.
// Orden de claves de COUNT_WEIGHTS en grid.js (la suma sigue ese orden).
const COUNT_WEIGHTS: [f64; 60] = [
    0.04187, 0.2092, -1.384, 1.174, -1.125, 0.2734, 1.862, 0.3978, -0.06228, 0.2352, // lP1 lP4 lP8 lE1 lE4 lK4 lCE ad d2 dt
    -0.01984, -0.8938, 0.6743, -0.2183, // rKP rWK k4max rKP4
    0.08917, -0.07998, -0.4041, 0.1762, 0.3784, 0.1138, -0.2703, 0.06621, -0.2568, 0.01874, // lP1_gK … lK4_gK rKP_gK rWK_gK
    -0.04219, 0.8426, 0.1212, 0.5565, 0.6817, 0.2064, -0.04341, -0.6421, -0.06163, 0.3074, // lP1_fK … rWK_fK
    0.588, -0.8985, -1.052, 0.5679, 1.845, -1.277, -1.497, 0.9798, // lP1_c … lE4_c lCE_c ad_c lK4_c
    0.8733, -0.177, // isBase isBase_c
    1.254, 4.548, 13.78, -0.1836, 2.742, -1.261, -9.462, 3.271, // lP1_t … ad_t lK4_t
    -2.082, 12.19, 0.6699, -2.613, 4.489, -3.326, 4.358, -0.7624, // lP1_r … ad_r lK4_r
];

struct CountCand {
    n: i64,
    p1: f64,
    p4: f64,
    p8: f64,
    e1: f64,
    e4: f64,
    k4: f64,
    wa: f64,
    ce: f64,
    t4: f64,
    f: [f64; 60],
}

// Rasgos de cada conteo uniforme candidato n: potencia coherente global y por
// teselas (4 y 8: tolera saltos de fase por bloques) y en 4 tramos con cortes libres
// (K4, ver segment_power), en la feature seguida y en E1;
// error de celda de la rejilla uniforme de n celdas con su mejor fase; distancia al
// conteo seguido; si es el de la regla simple. Todo relativo al mejor candidato, y
// cruzado con dos rasgos del eje: la coherencia y la fracción de energía de la
// fundamental por tesela. Además, cuánto ganan los tramos frente a la fase global
// (rKP; frente a las teselas fijas, rKP4), cuánto ganan aún las ventanas libres frente
// a los tramos (rWK), si el candidato es el de mayor K4, y los rasgos cruzados con esas
// dos ganancias en el conteo seguido (gK, fK). Ver countCandidates en grid.js.
#[allow(clippy::too_many_arguments)]
fn count_candidates(
    features: &[Feature],
    cprof: &[Vec<f64>],
    order: usize,
    luma: &[f32],
    extent: usize,
    lines: usize,
    tracked: i64,
    cycles: f64,
    rule_count: i64,
) -> Vec<CountCand> {
    let e1: Vec<Vec<f64>> = features[0].profiles.iter().map(|p| centered(p)).collect();
    let nn = cprof[0].len();
    let nf = nn as f64;
    let ext = extent as f64;
    let pos = positions(nn, order);
    let mut cands = Vec::new();
    for n in 1.max(tracked - 3)..=tracked + 3 {
        let s = ext / n as f64;
        let t4 = max(1.0, min(4.0, floor(nf / (3.0 * s))));
        let t8 = max(1.0, min(8.0, floor(nf / (3.0 * s))));
        let flat: Vec<f64> = pos.iter().map(|&t| n as f64 * t / ext).collect();
        let cuts = phase_cuts(&flat, &pos, extent, edge_phase(cprof, &flat));
        let (k4, wa) = segment_power(cprof, s, 4);
        cands.push(CountCand {
            n,
            p1: coherent_power(cprof, s, 1),
            p4: coherent_power(cprof, s, t4 as usize),
            p8: coherent_power(cprof, s, t8 as usize),
            e1: coherent_power(&e1, s, 1),
            e4: coherent_power(&e1, s, t4 as usize),
            k4,
            wa,
            ce: cell_error(luma, extent, lines, &cuts),
            t4,
            f: [0.0; 60],
        });
    }
    let lg = |v: f64| max(v, 1e-12).ln();
    let top = |get: fn(&CountCand) -> f64| cands.iter().fold(f64::NEG_INFINITY, |a, c| max(a, get(c)));
    let (m1, m4, m8, me1, me4) = (top(|c| c.p1), top(|c| c.p4), top(|c| c.p8), top(|c| c.e1), top(|c| c.e4));
    let mk4 = top(|c| c.k4);
    let mn = cands.iter().fold(f64::INFINITY, |a, c| min(a, c.ce));
    // Coherencia del eje: potencia global frente a la suma por teselas (1 si la fase es
    // continua, 1/teselas si salta entre bloques).
    let rf = cands.iter().find(|c| c.n == tracked).unwrap_or(&cands[0]);
    let coh = if rf.p4 > 0.0 { rf.p1 / (rf.t4 * rf.p4) } else { 1.0 };
    // Fracción de la energía que explica la fundamental dentro de cada tesela: alta con
    // saltos de fase entre bloques limpios, baja con ruido.
    let mut energy = 0.0;
    for p in cprof {
        for x in 0..nn {
            energy += p[x] * p[x];
        }
    }
    let tile_frac = if energy > 0.0 { rf.p4 * 2.0 * rf.t4 / (nf * energy) } else { 0.0 };
    let reset = tile_frac * (1.0 - coh);
    let (g_k, f_k) = (lg(rf.k4) - lg(rf.p1), lg(rf.wa) - lg(rf.k4));
    for c in cands.iter_mut() {
        let d = c.n as f64 - cycles;
        // Mismo orden que las claves de COUNT_WEIGHTS en grid.js.
        let base = [
            lg(c.p1) - lg(m1),
            lg(c.p4) - lg(m4),
            lg(c.p8) - lg(m8),
            lg(c.e1) - lg(me1),
            lg(c.e4) - lg(me4),
            lg(c.k4) - lg(mk4),
            min(8.0, lg(c.ce) - lg(mn)),
            d.abs(),
        ];
        // Rasgos con interacciones, en el orden de grid.js (lK4 al final).
        let inter = [base[0], base[1], base[2], base[3], base[4], base[6], base[7], base[5]];
        let r_kp = lg(c.k4) - lg(c.p1);
        let r_wk = lg(c.wa) - lg(c.k4);
        let gated = [inter[0], inter[1], inter[2], inter[3], inter[4], inter[5], inter[6], inter[7], r_kp, r_wk];
        let is_base = if c.n == rule_count { 1.0 } else { 0.0 };
        let k4_max = if c.k4 == mk4 { 1.0 } else { 0.0 };
        let r_kp4 = lg(c.k4) - lg(c.p4);
        let f = &mut c.f;
        f[..8].copy_from_slice(&base);
        f[8] = d * d;
        f[9] = (c.n - tracked) as f64;
        f[10] = r_kp;
        f[11] = r_wk;
        f[12] = k4_max;
        f[13] = r_kp4;
        // Cruces con las ganancias de los tramos (gK) y de las ventanas (fK) del eje.
        for k in 0..10 {
            f[14 + k] = min(8.0, gated[k]) * g_k;
            f[24 + k] = min(8.0, gated[k]) * f_k;
        }
        // Interacciones con la coherencia (el peso de cada rasgo cambia si la fase salta) y
        // con la fracción por tesela, sola y por 1 - coherencia (saltos de fase por bloques).
        for k in 0..8 {
            f[34 + k] = min(8.0, inter[k]) * coh;
            f[44 + k] = min(8.0, inter[k]) * tile_frac;
            f[52 + k] = min(8.0, inter[k]) * reset;
        }
        f[42] = is_base;
        f[43] = min(8.0, is_base) * coh;
    }
    cands
}

pub struct Counting {
    count: usize,
    cuts: Option<Vec<usize>>,
}

// Conteo final para un paso elegido. Se sigue la fase en cada feature y se usa la de
// mayor rel. El conteo uniforme sale del ranking de conteos (±3 del seguido); entre
// sus rasgos está la regla simple (el entero ±2 de mayor potencia coherente por banda).
// La rejilla deformada se ajusta desde la fase seguida (probando ±1 celda) y se acepta
// solo si concentra claramente más la fundamental (×1.5) y además deja celdas más
// homogéneas (error < 0.92 del uniforme), y si no la explican casi igual cuatro tramos
// de fase constante (saltos de fase por bloques; ×2.5).
fn count_axis(features: &[Feature], luma: &[f32], extent: usize, lines: usize, step: f64) -> Counting {
    let runs: Vec<Track> = features.iter().map(|f| follow_phase(&f.profiles, f.order, extent, step, 2)).collect();
    let mut bi = 0;
    for i in 1..runs.len() {
        if runs[i].rel > runs[bi].rel {
            bi = i;
        }
    }
    let (f, track) = (&features[bi], &runs[bi]);
    let order = f.order;
    let cprof: Vec<Vec<f64>> = f.profiles.iter().map(|p| centered(p)).collect();
    let nn = cprof[0].len();
    let ext = extent as f64;
    // Conteo uniforme: potencia coherente con fase libre por banda (robusto a
    // deformaciones que desplazan cada banda de forma distinta).
    let tracked = max(1.0, round(track.cycles)) as i64;
    let (mut uniform, mut uniform_p) = (tracked, f64::NEG_INFINITY);
    for n in 1.max(tracked - 2)..=tracked + 2 {
        let p = coherent_power(&cprof, ext / n as f64, 1);
        if p > uniform_p {
            uniform_p = p;
            uniform = n;
        }
    }
    let rule_count = uniform;
    // Ranking del conteo uniforme (ver COUNT_WEIGHTS): candidatos ±3 del seguido.
    let cands = count_candidates(features, &cprof, order, luma, extent, lines, tracked, track.cycles, rule_count);
    let mut best = f64::NEG_INFINITY;
    for c in &cands {
        let mut score = 0.0;
        for k in 0..COUNT_WEIGHTS.len() {
            score += COUNT_WEIGHTS[k] * finite_or_zero(c.f[k]);
        }
        if score > best {
            best = score;
            uniform = c.n;
        }
    }
    let uniform_result = Counting { count: uniform as usize, cuts: None };
    if nn < 8 {
        return uniform_result;
    }
    let pos = positions(nn, order);
    let band_power = |phi: &[f64]| {
        let cs: Vec<f64> = phi.iter().map(|v| (2.0 * PI * v).cos()).collect();
        let sn: Vec<f64> = phi.iter().map(|v| (2.0 * PI * v).sin()).collect();
        let mut g = 0.0;
        for v in &cprof {
            let (mut re, mut im) = (0.0f64, 0.0f64);
            for x in 0..nn {
                re += v[x] * cs[x];
                im += v[x] * sn[x];
            }
            g += re * re + im * im;
        }
        g
    };
    let flat: Vec<f64> = pos.iter().map(|&t| uniform as f64 * t / ext).collect();
    let flat_power = band_power(&flat);
    let phi_t: Vec<f64> = pos.iter().map(|&t| track.phi_at.at(t)).collect();
    let c0 = track.phi_at.at(ext);
    let mut warp: Option<Warp> = None;
    let rc0 = round(c0) as i64;
    for n in rc0 - 1..=rc0 + 1 {
        if n < 1 {
            continue;
        }
        let r = warp_phase(&cprof, order, ext, phi_t.iter().map(|&v| v * n as f64 / c0).collect(), 8, 8);
        if warp.as_ref().map_or(true, |w| r.f > w.f) {
            warp = Some(r);
        }
    }
    // Sin ningún conteo ≥ 1 cerca de c0, grid.js lanzaría; aquí queda la rejilla uniforme.
    let Some(warp) = warp else { return uniform_result };
    let err_w = cell_error(luma, extent, lines, &phase_cuts(&warp.phi, &pos, extent, edge_phase(&cprof, &warp.phi)));
    let err_u = cell_error(luma, extent, lines, &phase_cuts(&flat, &pos, extent, edge_phase(&cprof, &flat)));
    let count = max(1.0, round(warp.cycles));
    // Con saltos de fase por bloques, cuatro tramos de fase constante (K4) explican la
    // fundamental casi tan bien como la rejilla deformada: ahí se queda la uniforme.
    let k4 = cands.iter().find(|c| c.n == uniform).map_or(0.0, |c| c.k4);
    if warp.f > 1.5 * flat_power && err_w < 0.92 * err_u && warp.f >= 2.5 * k4 {
        // Rejilla deformada normalizada para abarcar la imagen con `count` celdas.
        let phi = &warp.phi;
        let slope0 = (phi[1] - phi[0]) / (pos[1] - pos[0]);
        let slope1 = (phi[nn - 1] - phi[nn - 2]) / (pos[nn - 1] - pos[nn - 2]);
        let p0 = phi[0] - slope0 * pos[0];
        let pl = phi[nn - 1] + slope1 * (ext - pos[nn - 1]);
        let norm: Vec<f64> = phi.iter().map(|&v| (v - p0) / (pl - p0) * count).collect();
        let cuts = phase_cuts(&norm, &pos, extent, 0.0);
        return Counting { count: cuts.len() - 1, cuts: Some(cuts) };
    }
    uniform_result
}

// ---- Selección del paso: ranking de candidatos ----
// Error por fase de una rejilla (sx, sy) en teselas de ~6 celdas, con la fase del eje
// analizado libre (best = mejor fase, worst = peor) y la otra en 0; normalizado por la
// varianza total. Rejilla correcta: best ≪ worst y best pequeño.
#[derive(Clone, Copy)]
struct PhaseError {
    best: f64,
    worst: f64,
}

// Cortes enteros de [a, b) con paso st y fase ph en buf.
fn cuts_of(buf: &mut Vec<usize>, a: usize, b: usize, st: f64, ph: f64) {
    buf.clear();
    buf.push(a);
    let mut k = 0usize;
    loop {
        let c = round(a as f64 + (ph + k as f64) * st);
        if c >= b as f64 {
            break;
        }
        if c > *buf.last().unwrap() as f64 {
            buf.push(c as usize);
        }
        k += 1;
    }
    buf.push(b);
}

#[inline(always)]
fn corner<const NT: usize>(tables: &[f64], o: usize) -> [f64; NT] {
    tables[o * NT..o * NT + NT].try_into().unwrap()
}

// Σ_canales S²/n de una caja a partir de sus esquinas (arriba-izquierda, arriba-derecha,
// abajo-izquierda, abajo-derecha): el error de la caja es (Σ cuadrados) - esto.
#[inline(always)]
fn explained_from<const NT: usize>(a: &[f64; NT], b: &[f64; NT], c: &[f64; NT], d: &[f64; NT], area: usize) -> f64 {
    let mut s2 = 0.0;
    for t in 0..NT {
        let s = d[t] - b[t] - c[t] + a[t];
        s2 += s * s;
    }
    s2 / area as i64 as f64
}

fn phase_errors(sat: &Sat, sx: f64, sy: f64, axis_x: bool, phases: usize, max_tiles: usize) -> PhaseError {
    match sat.nt {
        3 => phase_errors_nt::<3>(sat, sx, sy, axis_x, phases, max_tiles),
        4 => phase_errors_nt::<4>(sat, sx, sy, axis_x, phases, max_tiles),
        n => panic!("número de canales inesperado: {n}"),
    }
}

fn phase_errors_nt<const NT: usize>(sat: &Sat, sx: f64, sy: f64, axis_x: bool, phases: usize, max_tiles: usize) -> PhaseError {
    let (width, height) = (sat.width, sat.height);
    let (wf, hf) = (width as f64, height as f64);
    let w1 = width + 1;
    let (tables, squares) = (&sat.tables[..], &sat.squares);
    let tw = min(wf, max(48.0, round(6.0 * sx)));
    let th = min(hf, max(48.0, round(6.0 * sy)));
    let tiles_x = max(1.0, round(wf / tw)) as usize;
    let tiles_y = max(1.0, round(hf / th)) as usize;
    let mut cx: Vec<usize> = Vec::new();
    let mut cy: Vec<usize> = Vec::new();
    let explained = |x0: usize, y0: usize, x1: usize, y1: usize| {
        let (a, b) = (corner::<NT>(tables, y0 * w1 + x0), corner::<NT>(tables, y0 * w1 + x1));
        let (c, d) = (corner::<NT>(tables, y1 * w1 + x0), corner::<NT>(tables, y1 * w1 + x1));
        explained_from(&a, &b, &c, &d, (x1 - x0) * (y1 - y0))
    };
    // Como mucho max_tiles teselas, repartidas uniformemente (acota el coste).
    let every = 1.max((tiles_x * tiles_y).div_ceil(max_tiles));
    let (mut best, mut worst, mut total) = (0.0f64, 0.0f64, 0.0f64);
    for ty in 0..tiles_y {
        let y0 = round((ty * height) as f64 / tiles_y as f64) as usize;
        let y1 = round(((ty + 1) * height) as f64 / tiles_y as f64) as usize;
        for tx in 0..tiles_x {
            if (ty * tiles_x + tx) % every != 0 {
                continue;
            }
            let x0 = round((tx * width) as f64 / tiles_x as f64) as usize;
            let x1 = round(((tx + 1) * width) as f64 / tiles_x as f64) as usize;
            let q = squares[y1 * w1 + x1] - squares[y0 * w1 + x1] - squares[y1 * w1 + x0] + squares[y0 * w1 + x0];
            total += q - explained(x0, y0, x1, y1);
            let (mut b, mut w) = (f64::INFINITY, f64::NEG_INFINITY);
            if axis_x {
                cuts_of(&mut cy, y0, y1, sy, 0.0);
            } else {
                cuts_of(&mut cx, x0, x1, sx, 0.0);
            }
            for p in 0..phases {
                let ph = p as f64 / phases as f64;
                let phased = if axis_x { &mut cx } else { &mut cy };
                if axis_x {
                    cuts_of(phased, x0, x1, sx, ph);
                } else {
                    cuts_of(phased, y0, y1, sy, ph);
                }
                // Las esquinas derechas de cada caja son las izquierdas de la siguiente.
                let mut e = q;
                for j in 0..cy.len() - 1 {
                    let (r0, r1, dy) = (cy[j] * w1, cy[j + 1] * w1, cy[j + 1] - cy[j]);
                    let (mut a, mut c) = (corner::<NT>(tables, r0 + cx[0]), corner::<NT>(tables, r1 + cx[0]));
                    for i in 0..cx.len() - 1 {
                        let (b, d) = (corner::<NT>(tables, r0 + cx[i + 1]), corner::<NT>(tables, r1 + cx[i + 1]));
                        e -= explained_from(&a, &b, &c, &d, (cx[i + 1] - cx[i]) * dy);
                        (a, c) = (b, d);
                    }
                }
                if e < b {
                    b = e;
                }
                if e > w {
                    w = e;
                }
            }
            best += b;
            worst += w;
        }
    }
    if total > 0.0 {
        PhaseError { best: best / total, worst: worst / total }
    } else {
        PhaseError { best: 0.0, worst: 0.0 }
    }
}

// Escala de detalle: semiancho a media altura de la autocorrelación de la luma a lo
// largo del eje (un pixel de arte no puede ser mucho menor que el detalle más fino).
fn detail_scale(luma: &[f32], length: usize, lines: usize) -> f64 {
    let max_lag = (length / 2).min(120);
    let mut acf = vec![0f64; max_lag + 1];
    let stride = 1.max(lines / 96);
    let mut dev = vec![0f64; length];
    for line in (0..lines).step_by(stride) {
        let row = &luma[line * length..(line + 1) * length];
        let mut mean = 0.0;
        for &v in row {
            mean += v as f64;
        }
        mean /= length as f64;
        for x in 0..length {
            dev[x] = row[x] as f64 - mean;
        }
        // Ocho retardos a la vez: cada suma sigue su propio orden en x, como en grid.js.
        const B: usize = 8;
        let mut lag = 0;
        while lag + B <= max_lag + 1 {
            let mut acc = [0f64; B];
            let common = length - lag - (B - 1);
            for x in 0..common {
                let d = dev[x];
                for l in 0..B {
                    acc[l] += d * dev[x + lag + l];
                }
            }
            for l in 0..B {
                for x in common..length - lag - l {
                    acc[l] += dev[x] * dev[x + lag + l];
                }
                acf[lag + l] += acc[l] / (length - lag - l) as f64;
            }
            lag += B;
        }
        for lag in lag..=max_lag {
            let mut a = 0.0;
            for x in 0..length - lag {
                a += dev[x] * dev[x + lag];
            }
            acf[lag] += a / (length - lag) as f64;
        }
    }
    for lag in 1..=max_lag {
        if acf[lag] < 0.5 * acf[0] {
            return (lag - 1) as f64 + (acf[lag - 1] - 0.5 * acf[0]) / (acf[lag - 1] - acf[lag]);
        }
    }
    max_lag as f64
}

// Pesos del ranking (logit condicional ajustado con los corpus de calibración, sobre
// rasgos en crudo). Cada candidato suma peso·rasgo; gana el mayor.
// Orden: por feature (E1, E2, Q1) lsnr, fund, rsnr, h2, hH; luego u, urel, ucontrast,
// gHalf, lstep, lcount, ldetail, jpeg8, jpeg4.
const RANK_WEIGHTS: [f64; 24] = [
    0.27379, 2.3579, 0.24141, 0.22213, -0.083609,
    0.44871, 34.441, 0.4044, -0.17927, -0.1519,
    1.1481, 0.86815, 1.0082, -0.2178, -0.27223,
    -10.353, -0.72201, 17.61, 1.6987, -2.7495,
    2.9083, -2.426, 0.33938, 0.26746,
];
// Interacciones por pares (y cuadrados) de los rasgos principales, centrados en su media
// de calibración: score += peso · (a − media_a) · (b − media_b), en el orden de grid.js.
const RANK_MEANS: [f64; 24] = [
    0.237332, 0.0379958, 0.0, 0.0, 0.0, 0.249579,
    0.0438388, 0.0, -1.37946, -1.08294, 0.223613, 0.0423068,
    0.0, 0.0, -1.09219, 0.271151, 0.0, 0.279841,
    -0.452595, 2.56925, 0.0, -0.0769824, 0.00459028, 0.0,
];
const RANK_PAIRS: [(usize, usize, f64); 120] = [
    (0, 5, -0.10519), (0, 10, -0.083701), (0, 1, -1.508), (0, 6, 0.43052),
    (0, 11, 5.2048), (0, 15, 0.59299), (0, 17, 0.57277), (0, 19, -0.040134),
    (0, 21, 0.041456), (0, 18, -0.65833), (0, 8, 0.21844), (0, 9, -0.12013),
    (0, 14, 0.089997), (0, 22, -3.2376), (5, 10, -0.028726), (5, 1, 0.41056),
    (5, 6, -2.8227), (5, 11, -4.4681), (5, 15, -2.971), (5, 17, -0.36115),
    (5, 19, 0.097043), (5, 21, 0.12593), (5, 18, -1.1042), (5, 8, -0.38697),
    (5, 9, 0.15934), (5, 14, 0.024068), (5, 22, 0.9197), (10, 1, -6.059),
    (10, 6, -2.0757), (10, 11, 7.1398), (10, 15, 1.1926), (10, 17, -1.7079),
    (10, 19, 0.47983), (10, 21, -0.28617), (10, 18, 1.7475), (10, 8, -0.025418),
    (10, 9, 0.042497), (10, 14, 0.0088619), (10, 22, 5.7972), (1, 6, -18.683),
    (1, 11, 15.07), (1, 15, 19.803), (1, 17, -7.7021), (1, 19, -4.4202),
    (1, 21, -0.058627), (1, 18, 1.1357), (1, 8, -4.4706), (1, 9, -0.43487),
    (1, 14, 0.013661), (1, 22, 37.653), (6, 11, 20.12), (6, 15, -7.3179),
    (6, 17, -13.26), (6, 19, 7.1382), (6, 21, 2.1612), (6, 18, 0.97132),
    (6, 8, -0.048183), (6, 9, -0.20745), (6, 14, 0.12112), (6, 22, -0.62947),
    (11, 15, 57.283), (11, 17, 23.945), (11, 19, -5.7326), (11, 21, -3.4931),
    (11, 18, -2.9014), (11, 8, 3.7476), (11, 9, -0.17893), (11, 14, 0.5488),
    (11, 22, -50.912), (15, 17, -8.9602), (15, 19, 3.3957), (15, 21, -0.98531),
    (15, 18, 14.883), (15, 8, -0.273), (15, 9, -0.45797), (15, 14, -0.7048),
    (15, 22, 23.649), (17, 19, 6.3042), (17, 21, -0.91662), (17, 18, -0.15988),
    (17, 8, -0.21793), (17, 9, 0.16212), (17, 14, -0.36331), (17, 22, 11.119),
    (19, 21, -0.83419), (19, 18, -1.2153), (19, 8, -0.27686), (19, 9, -0.19864),
    (19, 14, -0.46948), (19, 22, 5.5674), (21, 18, 0.040986), (21, 8, 0.16561),
    (21, 9, 0.044162), (21, 14, -0.077977), (21, 22, 0.67138), (18, 8, -0.0024648),
    (18, 9, -0.196), (18, 14, 0.36929), (18, 22, 0.20751), (8, 9, 0.045662),
    (8, 14, -0.011101), (8, 22, 1.2889), (9, 14, 0.027608), (9, 22, 0.26943),
    (14, 22, -0.16998), (0, 0, 0.040194), (5, 5, -0.087198), (10, 10, 0.021177),
    (1, 1, -2.258), (6, 6, -9.2065), (11, 11, -30.159), (15, 15, 27.18),
    (17, 17, -12.692), (19, 19, -1.6852), (21, 21, -0.073509), (18, 18, -0.24466),
    (8, 8, -0.18936), (9, 9, 0.053917), (14, 14, 0.040315), (22, 22, 0.34252),
];

struct Feature {
    order: usize,
    profiles: Vec<Vec<f64>>,
    scan: Vec<ScanPoint>,
}

#[derive(Clone)]
struct Candidate {
    step: f64,
    snr: [f64; 3],
    fund: [f64; 3],
    snr2: [f64; 3],
    snr_h: [f64; 3],
    u: f64,
    uw: f64,
    uh: f64,
    score: f64,
    // El paso ganó por los bordes (o tomó el del otro eje por eso): ver aligned_rival.
    by_edges: bool,
}

// |ln(a / b)| < tol, como en grid.js. El cociente se descarta antes contra exp(±tol)
// con holgura, sin calcular el logaritmo; la decisión final es la misma prueba exacta.
#[inline]
fn log_close(a: f64, b: f64, tol: f64) -> bool {
    let r = a / b;
    let bound = (tol * (1.0 + 1e-6)).exp();
    r < bound && r * bound > 1.0 && r.ln().abs() < tol
}

// Candidatos: los 12 pasos de mayor SNR (todas las features), los 4 de mayor línea
// neta (fund) y los armónicos ×2, ×3 y ×⅓ de los 5 primeros. Para cada uno, rasgos de
// línea (SNR en s, 2s y s/2 y línea neta, por feature) y de homogeneidad (error por fase
// en s y en s/2, y contraste entre la mejor y la peor fase), más la escala del detalle.
#[allow(clippy::too_many_arguments)]
fn rank_candidates(
    features: &[Feature],
    sat: &Sat,
    axis_x: bool,
    length: usize,
    luma: &[f32],
    lines: usize,
    notched: bool,
    tol: f64,
) -> Vec<Candidate> {
    let lenf = length as f64;
    let mut peaks: Vec<ScanPoint> = features.iter().flat_map(|f| local_peaks(&f.scan)).collect();
    peaks.sort_by(|a, b| cmp_asc(b.snr, a.snr));
    let mut steps: Vec<f64> = Vec::new();
    let add = |steps: &mut Vec<f64>, step: f64| {
        if step < 1.8 || step > lenf / 2.0 {
            return;
        }
        if !steps.iter().any(|&c| log_close(c, step, 0.02)) {
            steps.push(step);
        }
    };
    // Pasos distintos (una misma línea aparece en varias features).
    let mut unique: Vec<ScanPoint> = Vec::new();
    for p in &peaks {
        if !unique.iter().any(|u| log_close(u.step, p.step, 0.02)) {
            unique.push(*p);
        }
    }
    for p in unique.iter().take(12) {
        add(&mut steps, p.step);
    }
    let mut by_fund: Vec<ScanPoint> = unique.iter().filter(|p| p.fund > 0.0).copied().collect();
    by_fund.sort_by(|a, b| cmp_asc(b.fund, a.fund));
    for p in by_fund.iter().take(4) {
        add(&mut steps, p.step);
    }
    for p in unique.iter().take(5) {
        for m in [2.0, 3.0, 1.0 / 3.0] {
            add(&mut steps, p.step * m);
        }
    }
    if steps.is_empty() {
        steps.push(max(1.8, min(lenf / 2.0, lenf / 8.0)));
    }
    let near = |scan: &[ScanPoint], st: f64| -> (f64, f64) {
        let mut b: Option<&ScanPoint> = None;
        for p in scan {
            if log_close(p.step, st, tol) && b.map_or(true, |b| p.snr > b.snr) {
                b = Some(p);
            }
        }
        b.map_or((0.0, 0.0), |p| (p.snr, p.fund))
    };
    let thin = 2.0;
    let (phases, tiles) = (8, 16);
    let mut memo: HashMap<u64, PhaseError> = HashMap::new();
    let mut pe = |st: f64| {
        *memo.entry(st.to_bits()).or_insert_with(|| {
            if axis_x {
                phase_errors(sat, st, thin, true, phases, tiles)
            } else {
                phase_errors(sat, thin, st, false, phases, tiles)
            }
        })
    };
    let hw = detail_scale(luma, length, lines);
    let eps = 1e-3;
    let lg = |v: f64| (max(v, 0.0) + eps).ln();
    let mut cands: Vec<Candidate> = steps
        .iter()
        .map(|&step| {
            let mut c = Candidate {
                step,
                snr: [0.0; 3],
                fund: [0.0; 3],
                snr2: [0.0; 3],
                snr_h: [0.0; 3],
                u: 0.0,
                uw: 0.0,
                uh: 0.0,
                score: 0.0,
                by_edges: false,
            };
            for (k, f) in features.iter().enumerate() {
                (c.snr[k], c.fund[k]) = near(&f.scan, step);
                c.snr2[k] = near(&f.scan, step * 2.0).0;
                c.snr_h[k] = near(&f.scan, step / 2.0).0;
            }
            let a = pe(step);
            c.u = a.best;
            c.uw = a.worst;
            c.uh = pe(max(1.5, step / 2.0)).best;
            c
        })
        .collect();
    let umin = cands.iter().fold(f64::INFINITY, |a, c| min(a, c.u));
    let mut ms = [0f64; 3];
    for k in 0..features.len() {
        ms[k] = cands.iter().fold(f64::NEG_INFINITY, |a, c| max(a, c.snr[k]));
    }
    for c in cands.iter_mut() {
        let mut r = [0f64; 24];
        for k in 0..features.len() {
            r[5 * k] = lg(c.snr[k]);
            r[5 * k + 1] = c.fund[k];
            r[5 * k + 2] = lg(c.snr[k]) - lg(ms[k]);
            r[5 * k + 3] = lg(c.snr2[k]) - lg(c.snr[k]);
            r[5 * k + 4] = lg(c.snr_h[k]) - lg(c.snr[k]);
        }
        let u = c.u;
        r[15] = u;
        r[16] = lg(u) - lg(umin);
        r[17] = (c.uw - u) / (c.uw + 1e-6);
        r[18] = lg(c.uh) - lg(u);
        r[19] = c.step.ln();
        r[20] = (lenf / c.step).ln();
        r[21] = (c.step / (2.0 * hw + 1e-3)).ln();
        r[22] = if notched && (c.step / 8.0).ln().abs() < 0.03 { 1.0 } else { 0.0 };
        r[23] = if notched && (c.step / 4.0).ln().abs() < 0.03 { 1.0 } else { 0.0 };
        let mut score = 0.0;
        for k in 0..RANK_WEIGHTS.len() {
            score += RANK_WEIGHTS[k] * finite_or_zero(r[k]);
        }
        let val = |k: usize| finite_or_zero(r[k]) - RANK_MEANS[k];
        for &(a, b, w) in RANK_PAIRS.iter() {
            score += w * val(a) * val(b);
        }
        c.score = score;
    }
    cands.sort_by(|a, b| cmp_asc(b.score, a.score));
    cands
}

struct Axis {
    features: Vec<Feature>,
    length: usize,
    lines: usize,
    candidates: Vec<Candidate>,
    peaks: Vec<f64>,
}

// ---- Alineación con los bordes (igual que grid.js) ----
// Un paso equivocado que no es múltiplo ni divisor entero del correcto parte celdas
// reales: muchos bordes caen lejos de sus cortes. Bordes: máximos locales del perfil de
// |Δ| de todos los canales y líneas, con al menos el 15 % del mayor; todos cuentan igual.
const ALIGN_PEAK: f64 = 0.15;
const ALIGN_MIN_STEP: f64 = 6.0;
const ALIGN_MIN: f64 = 0.9;
const ALIGN_GAIN: f64 = 0.15;
const ALIGN_TIE: f64 = 0.03;

fn edge_peaks(channels: &Channels, length: usize, lines: usize) -> Vec<f64> {
    let sum = band_profiles(channels, length, lines, lines, 1).swap_remove(0);
    let n = sum.len();
    let max = sum.iter().cloned().fold(0.0, f64::max);
    let mut peaks = Vec::new();
    for x in 0..n {
        let v = sum[x];
        if v >= ALIGN_PEAK * max && v > 0.0 && (x == 0 || v >= sum[x - 1]) && (x == n - 1 || v > sum[x + 1]) {
            peaks.push((x + 1) as f64);
        }
    }
    peaks
}

// Fracción de los bordes a ≤ 1 px de una rejilla uniforme, con el mejor paso a ±3 % y la
// mejor fase (la de algún borde).
fn edge_alignment(peaks: &[f64], step: f64) -> f64 {
    let n = peaks.len();
    if n < 3 {
        return 0.0;
    }
    let mut ph = vec![0f64; n];
    let mut ext = vec![0f64; 3 * n];
    let mut best = 0usize;
    for k in -15i32..=15 {
        let st = step * (1.0 + 0.002 * k as f64);
        for i in 0..n {
            ph[i] = peaks[i] % st;
        }
        ph.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for i in 0..n {
            ext[i] = ph[i] - st;
            ext[n + i] = ph[i];
            ext[2 * n + i] = ph[i] + st;
        }
        let (mut lo, mut hi) = (0usize, 0usize);
        for i in n..2 * n {
            while ext[lo] < ext[i] - 1.0 - 1e-9 {
                lo += 1;
            }
            if hi < i {
                hi = i;
            }
            while hi + 1 < 3 * n && ext[hi + 1] <= ext[i] + 1.0 + 1e-9 {
                hi += 1;
            }
            best = best.max(n.min(hi - lo + 1));
        }
    }
    best as f64 / n as f64
}

fn integer_ratio(a: f64, b: f64) -> bool {
    let q = max(a, b) / min(a, b);
    (q - q.round()).abs() < 0.12
}

// Índice del candidato que explica casi todos los bordes cuando el elegido (el primero)
// deja fuera muchos y está en razón no entera con él; entre los que los explican igual
// de bien, el más grueso.
fn aligned_rival(cands: &[Candidate], peaks: &[f64]) -> Option<usize> {
    let pick = &cands[0];
    let a0 = edge_alignment(peaks, pick.step);
    let mut rivals: Vec<(usize, f64)> = Vec::new();
    for (i, c) in cands.iter().enumerate().skip(1) {
        if c.step < ALIGN_MIN_STEP || c.step < pick.step / 2.0 || integer_ratio(c.step, pick.step) {
            continue;
        }
        let a = edge_alignment(peaks, c.step);
        if a >= ALIGN_MIN && a >= a0 + ALIGN_GAIN {
            rivals.push((i, a));
        }
    }
    let top = rivals.iter().map(|r| r.1).fold(f64::NEG_INFINITY, f64::max);
    let mut best: Option<usize> = None;
    for &(i, a) in &rivals {
        if a >= top - ALIGN_TIE && best.is_none_or(|b| cands[i].step > cands[b].step) {
            best = Some(i);
        }
    }
    best
}

fn analyze_axis(sources: [(&Channels, usize); 3], length: usize, lines: usize, sat: &Sat, axis_x: bool, notched: bool) -> Axis {
    // Como mucho 8 bandas de líneas (de 8 líneas como mínimo): acota el coste en imágenes grandes.
    let band_height = 8.max(lines.div_ceil(8));
    let ratio = 1.03f64;
    let steps = step_grid(1.8, length as f64 / 3.0, ratio);
    let half = round(15.0 * 1.015f64.ln() / ratio.ln()) as usize;
    let features: Vec<Feature> = sources
        .iter()
        .map(|&(channels, order)| {
            let mut profiles = band_profiles(channels, length, lines, band_height, order);
            // Con bloques JPEG, la retícula de 8 px se quita de los perfiles antes de medir.
            if notched {
                profiles = profiles.iter().map(|p| notch_jpeg(p, order)).collect();
            }
            let mut scan = periodicity(&profiles, &steps, 4.0);
            with_snr(&mut scan, half);
            Feature { order, profiles, scan }
        })
        .collect();
    let luma = &sources[0].0[0];
    let mut candidates = rank_candidates(&features, sat, axis_x, length, luma, lines, notched, max(0.02, 0.7 * ratio.ln()));
    let peaks = edge_peaks(sources[0].0, length, lines);
    if let Some(i) = aligned_rival(&candidates, &peaks) {
        // Pasa a encabezar el ranking con la ventaja que tenía el primero sobre el segundo.
        candidates[i].by_edges = true;
        candidates[i].score = candidates[0].score + max(2.0, candidates[0].score - candidates[1].score);
        candidates.sort_by(|a, b| cmp_asc(b.score, a.score));
    }
    Axis { features, length, lines, candidates, peaks }
}

// Elección conjunta de los dos ejes: los pixeles suelen ser cuadrados, así que un par
// de pasos parecidos suma un premio (gaussiano en log-paso) a las puntuaciones de cada
// eje. Devuelve los índices elegidos y su probabilidad marginal bajo el softmax de los pares.
fn joint_pick(cx: &[Candidate], cy: &[Candidate], beta: f64) -> (usize, usize, f64, f64) {
    let width = 0.06;
    let (mut best, mut bi, mut bj) = (f64::NEG_INFINITY, 0, 0);
    let jm: Vec<Vec<f64>> = cx
        .iter()
        .map(|a| {
            cy.iter()
                .map(|b| {
                    let d = (a.step / b.step).ln() / width;
                    a.score + b.score + beta * (-0.5 * d * d).exp()
                })
                .collect()
        })
        .collect();
    for i in 0..cx.len() {
        for j in 0..cy.len() {
            if jm[i][j] > best {
                best = jm[i][j];
                bi = i;
                bj = j;
            }
        }
    }
    let mut z = 0.0;
    let mut px = vec![0f64; cx.len()];
    let mut py = vec![0f64; cy.len()];
    for i in 0..cx.len() {
        for j in 0..cy.len() {
            let e = (jm[i][j] - best).exp();
            z += e;
            px[i] += e;
            py[j] += e;
        }
    }
    (bi, bj, px[bi] / z, py[bj] / z)
}

// Por debajo de esta confianza la app avisa «baja»; ahí se exige que las celdas sean cuadradas.
const LOW_CONFIDENCE: f64 = 0.5;
const SQUARE_BETA: f64 = 8.0;

pub struct Grid {
    pub cols: usize,
    pub rows: usize,
    pub step_x: f64,
    pub step_y: f64,
    pub cuts_x: Option<Vec<usize>>,
    pub cuts_y: Option<Vec<usize>>,
    pub confidence: f64,
}

pub fn detect_grid(rgba: &[u8], width: usize, height: usize) -> Grid {
    let channels = to_channels(rgba, width, height);
    let quantized = label_channels(&quantize(&channels, 16, 1, rgba));
    let sat = summed_tables(&quantized, width, height);
    let y_channels = transpose(&channels, width, height);
    // Bloques JPEG: exceso de bordes en las fronteras de 8 px en los dos ejes (son 2D).
    let jx = jpeg_blockiness(&channels[0], width, height);
    let jy = jpeg_blockiness(&y_channels[0], height, width);
    let notched = min(jx, jy) > 0.12 && max(jx, jy) < 4.0;
    let ax = analyze_axis([(&channels, 1), (&channels, 2), (&quantized, 1)], width, height, &sat, true, notched);
    let yq = transpose(&quantized, width, height);
    let ay = analyze_axis([(&y_channels, 1), (&y_channels, 2), (&yq, 1)], height, width, &sat, false, notched);
    let (mut bi, mut bj, mut prob_x, mut prob_y) = joint_pick(&ax.candidates, &ay.candidates, 2.0);
    // Si un eje cambió de paso por los bordes, el otro toma un paso parecido (celdas
    // cuadradas) cuando explica sus bordes igual de bien que el suyo; hereda la confianza.
    let square_to = |fixed: f64, a: &Axis, pick: usize| -> Option<usize> {
        if (fixed / a.candidates[pick].step).ln().abs() < 0.1 {
            return None;
        }
        let own = edge_alignment(&a.peaks, a.candidates[pick].step);
        let mut best: Option<usize> = None;
        for (i, c) in a.candidates.iter().enumerate() {
            if (c.step / fixed).ln().abs() < 0.06 && edge_alignment(&a.peaks, c.step) >= own - ALIGN_TIE && best.is_none_or(|b| c.score > a.candidates[b].score) {
                best = Some(i);
            }
        }
        best
    };
    if ax.candidates[bi].by_edges && !ay.candidates[bj].by_edges {
        if let Some(j) = square_to(ax.candidates[bi].step, &ay, bj) {
            bj = j;
            prob_y = prob_x;
        }
    } else if ay.candidates[bj].by_edges && !ax.candidates[bi].by_edges {
        if let Some(i) = square_to(ay.candidates[bj].step, &ax, bi) {
            bi = i;
            prob_x = prob_y;
        }
    }
    let finish = |a: &Axis, luma: &[f32], step: f64| count_axis(&a.features, luma, a.length, a.lines, step);
    let mut cx = finish(&ax, &channels[0], ax.candidates[bi].step);
    let mut cy = finish(&ay, &y_channels[0], ay.candidates[bj].step);
    let confidence = js::round(min(prob_x, prob_y) * 1000.0) / 1000.0;
    // Con confianza baja y celdas muy distintas entre ejes (lo normal en una imagen sin
    // rejilla), se repite la elección con un premio fuerte a las celdas cuadradas, y solo
    // se acepta si las celdas nuevas quedan cuadradas de verdad (igual que grid.js).
    let skew = |cols: usize, rows: usize| ((width as f64 / cols as f64) / (height as f64 / rows as f64)).ln().abs();
    let limit = 1.1f64.ln();
    if confidence < LOW_CONFIDENCE && skew(cx.count, cy.count) > limit {
        let (si, sj, _, _) = joint_pick(&ax.candidates, &ay.candidates, SQUARE_BETA);
        if si != bi || sj != bj {
            let nx = finish(&ax, &channels[0], ax.candidates[si].step);
            let ny = finish(&ay, &y_channels[0], ay.candidates[sj].step);
            if skew(nx.count, ny.count) < limit {
                cx = nx;
                cy = ny;
            }
        }
    }
    // Celdas más de tres veces más largas que anchas no salen de un pixel art real: el eje
    // menos seguro toma el paso del más seguro y se cuenta como rejilla uniforme (igual que grid.js).
    if skew(cx.count, cy.count) > 3f64.ln() {
        if prob_x >= prob_y {
            let step = width as f64 / cx.count as f64;
            cy.count = ((height as f64 / step).round() as usize).max(1);
            cy.cuts = None;
        } else {
            let step = height as f64 / cy.count as f64;
            cx.count = ((width as f64 / step).round() as usize).max(1);
            cx.cuts = None;
        }
    }
    Grid {
        cols: cx.count,
        rows: cy.count,
        step_x: width as f64 / cx.count as f64,
        step_y: height as f64 / cy.count as f64,
        cuts_x: cx.cuts,
        cuts_y: cy.cuts,
        confidence,
    }
}
