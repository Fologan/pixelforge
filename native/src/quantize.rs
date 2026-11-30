// Canales de trabajo y cuantización de color (toChannels y quantize de grid.js).
use crate::js::{floor, SeededRandom};

pub type Channels = Vec<Vec<f32>>;

// Canales de trabajo: luma y dos oponentes de color, premultiplicados por alfa;
// si la imagen tiene transparencia, el alfa es un canal más. Se guardan en f32
// (Float32Array) y se calculan en f64.
pub fn to_channels(rgba: &[u8], width: usize, height: usize) -> Channels {
    let n = width * height;
    let has_alpha = rgba.iter().skip(3).step_by(4).any(|&a| a != 255);
    let count = if has_alpha { 4 } else { 3 };
    let mut channels: Channels = (0..count).map(|_| vec![0f32; n]).collect();
    let (lum_rg, rest) = channels.split_at_mut(2);
    let (lum, rg) = lum_rg.split_at_mut(1);
    let (yb, al) = rest.split_at_mut(1);
    let (lum, rg, yb) = (&mut lum[0], &mut rg[0], &mut yb[0]);
    for i in 0..n {
        let p = i * 4;
        let a = rgba[p + 3] as f64 / 255.0;
        let r = rgba[p] as f64 * a;
        let g = rgba[p + 1] as f64 * a;
        let b = rgba[p + 2] as f64 * a;
        lum[i] = (0.299 * r + 0.587 * g + 0.114 * b) as f32;
        rg[i] = (0.5 * (r - g)) as f32;
        yb[i] = (0.25 * (r + g) - 0.5 * b) as f32;
        if let Some(al) = al.first_mut() {
            al[i] = rgba[p + 3] as f32;
        }
    }
    channels
}

pub struct Quantized {
    pub labels: Vec<u8>,
    pub centers: Vec<f64>,
    pub k: usize,
    pub dims: usize,
}

// k-means (k-means++ con semilla) sobre el histograma de color: cada pixel cae en
// una caja de 5 bits por canal (3 de alfa si hay transparencia); el k-means corre
// sobre las cajas ocupadas, pesadas por su número de pixeles, y la etiqueta de cada
// pixel sale de la tabla de su caja.
pub fn quantize(channels: &Channels, k: usize, seed: u32, rgba: &[u8]) -> Quantized {
    match channels.len() {
        3 => quantize_dims::<3>(channels, k, seed, rgba),
        4 => quantize_dims::<4>(channels, k, seed, rgba),
        d => panic!("número de canales inesperado: {d}"),
    }
}

fn quantize_dims<const D: usize>(channels: &Channels, mut k: usize, seed: u32, rgba: &[u8]) -> Quantized {
    let n = channels[0].len();
    let alpha_bits = if D == 4 { 3 } else { 0 };
    let slots = 1usize << (15 + alpha_bits);
    let mut slot_of = vec![-1i32; slots];
    let mut key = vec![0u32; n];
    let mut sums: Vec<f64> = Vec::new();
    let mut counts: Vec<f64> = Vec::new();
    let mut m = 0usize;
    for i in 0..n {
        let p = i * 4;
        let mut kk = ((rgba[p] as usize >> 3) << 10) | ((rgba[p + 1] as usize >> 3) << 5) | (rgba[p + 2] as usize >> 3);
        if alpha_bits != 0 {
            kk |= (rgba[p + 3] as usize >> 5) << 15;
        }
        let mut slot = slot_of[kk];
        if slot < 0 {
            slot = m as i32;
            slot_of[kk] = slot;
            m += 1;
            counts.push(0.0);
            sums.extend_from_slice(&[0.0; D]);
        }
        let slot = slot as usize;
        key[i] = slot as u32;
        counts[slot] += 1.0;
        for d in 0..D {
            sums[slot * D + d] += channels[d][i] as f64;
        }
    }
    // Puntos y centros por dimensión (SoA): las distancias se vectorizan entre puntos o
    // entre centros, y cada una se sigue sumando en el orden de las dimensiones.
    let wts = counts;
    let pts: [Vec<f64>; D] = std::array::from_fn(|d| (0..m).map(|s| sums[s * D + d] / wts[s]).collect());
    let mut random = SeededRandom::new(seed);
    let mut centers = vec![0f64; k * D];
    let mut near = vec![f64::INFINITY; m];
    let mut chosen = floor(random.next() * m as f64) as usize;
    for c in 0..k {
        for d in 0..D {
            centers[c * D + d] = pts[d][chosen];
        }
        let center: [f64; D] = std::array::from_fn(|d| centers[c * D + d]);
        for i in 0..m {
            let mut s = 0.0;
            for d in 0..D {
                let v = pts[d][i] - center[d];
                s += v * v;
            }
            near[i] = near[i].min(s);
        }
        let mut total = 0.0;
        for i in 0..m {
            total += near[i] * wts[i];
        }
        if total == 0.0 {
            k = c + 1;
            break;
        }
        let mut r = random.next() * total;
        chosen = 0;
        while chosen + 1 < m {
            r -= near[chosen] * wts[chosen];
            if !(r > 0.0) { break; }
            chosen += 1;
        }
    }
    let mut assign = vec![0usize; m];
    let mut sum = vec![0f64; k * D];
    let mut count = vec![0f64; k];
    let mut by_dim: [Vec<f64>; D] = std::array::from_fn(|_| vec![0f64; k]);
    let mut dist = vec![0f64; k];
    for _ in 0..12 {
        sum.fill(0.0);
        count.fill(0.0);
        for d in 0..D {
            for c in 0..k {
                by_dim[d][c] = centers[c * D + d];
            }
        }
        for i in 0..m {
            let p: [f64; D] = std::array::from_fn(|d| pts[d][i]);
            for c in 0..k {
                let mut s = 0.0;
                for d in 0..D {
                    let v = p[d] - by_dim[d][c];
                    s += v * v;
                }
                dist[c] = s;
            }
            let (mut best, mut bd) = (0usize, f64::INFINITY);
            for (c, &dd) in dist.iter().enumerate() {
                if dd < bd {
                    bd = dd;
                    best = c;
                }
            }
            assign[i] = best;
            count[best] += wts[i];
            for d in 0..D {
                sum[best * D + d] += p[d] * wts[i];
            }
        }
        for c in 0..k {
            if count[c] != 0.0 {
                for d in 0..D {
                    centers[c * D + d] = sum[c * D + d] / count[c];
                }
            }
        }
    }
    let labels = key.iter().map(|&s| assign[s as usize] as u8).collect();
    centers.truncate(k * D);
    Quantized { labels, centers, k, dims: D }
}
