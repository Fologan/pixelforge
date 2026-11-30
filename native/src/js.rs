// Réplicas exactas de las primitivas de JavaScript que usa grid.js: redondeo,
// máximo y mínimo con NaN, Math.hypot de V8, mulberry32, Uint8ClampedArray y el
// formato de números de JSON.stringify.
use std::cmp::Ordering;

// Math.floor sin llamada a la CRT (x86_64 base no tiene roundsd). Exacta salvo el
// signo de -0, que pasa a +0.
#[inline(always)]
pub fn floor(x: f64) -> f64 {
    if x.abs() < 4503599627370496.0 {
        let t = x as i64 as f64;
        if t > x { t - 1.0 } else { t }
    } else {
        x
    }
}

// Math.round: el entero más cercano, empates hacia +∞.
#[inline(always)]
pub fn round(x: f64) -> f64 {
    let f = floor(x);
    if x - f >= 0.5 { f + 1.0 } else { f }
}

// Math.max / Math.min de dos números: NaN si alguno es NaN.
#[inline]
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else if a > b { a } else { b }
}

#[inline]
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else if a < b { a } else { b }
}

// Math.hypot(a, b) tal como lo calcula V8: normaliza por el mayor y suma con Kahan.
pub fn hypot(a: f64, b: f64) -> f64 {
    let nan = a.is_nan() || b.is_nan();
    let (x, y) = (a.abs(), b.abs());
    let mut m = 0.0;
    if !a.is_nan() && x > m { m = x; }
    if !b.is_nan() && y > m { m = y; }
    if m == f64::INFINITY { return f64::INFINITY; }
    if nan { return f64::NAN; }
    if m == 0.0 { return 0.0; }
    let (mut sum, mut compensation) = (0.0f64, 0.0f64);
    for v in [x, y] {
        let n = v / m;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * m
}

// `x || 1`: 0 y NaN son falsos.
#[inline]
pub fn or_one(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() { 1.0 } else { x }
}

// `Number.isFinite(v) ? v : 0`.
#[inline]
pub fn finite_or_zero(v: f64) -> f64 {
    if v.is_finite() { v } else { 0.0 }
}

// Comparador `(a, b) => a - b`: un resultado NaN cuenta como empate.
#[inline]
pub fn cmp_asc(a: f64, b: f64) -> Ordering {
    let d = a - b;
    if d < 0.0 { Ordering::Less } else if d > 0.0 { Ordering::Greater } else { Ordering::Equal }
}

// Generador pseudoaleatorio con semilla (mulberry32), aritmética u32 como Math.imul y >>>.
pub struct SeededRandom {
    state: u32,
}

impl SeededRandom {
    pub fn new(seed: u32) -> Self {
        SeededRandom { state: seed }
    }

    pub fn next(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x6D2B79F5);
        let s = self.state;
        let mut t = (s ^ (s >> 15)).wrapping_mul(1 | s);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        (t ^ (t >> 14)) as f64 / 4294967296.0
    }
}

// Asignación a Uint8ClampedArray: NaN → 0, recorte a [0, 255], empates al par.
#[inline]
pub fn to_uint8_clamped(v: f64) -> u8 {
    if !(v > 0.0) { return 0; }
    if v >= 255.0 { return 255; }
    let f = floor(v);
    let d = v - f;
    let r = if d > 0.5 { f + 1.0 } else if d < 0.5 { f } else if f % 2.0 == 0.0 { f } else { f + 1.0 };
    r as u8
}

// Número para JSON.stringify: no finitos → null; el resto con la representación más
// corta que se relee igual (la misma que JS en el rango de valores de la cabecera).
pub fn json_number(x: f64) -> String {
    if !x.is_finite() { return "null".to_string(); }
    if x == 0.0 { return "0".to_string(); }
    format!("{}", x)
}
