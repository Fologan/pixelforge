// Binario nativo para medir y comparar con la versión JS: lee RGBA crudo (ancho*alto*4 bytes) por stdin y escribe una
// línea JSON con la detección seguida del RGBA nativo crudo.
// Uso: pixelforge <ancho> <alto> [opcionesJSON]  (las opciones se aceptan y se ignoran)
mod grid;
mod js;
mod quantize;
mod reconstruct;

use std::io::{Read, Write};
use std::process::ExitCode;
use std::time::Instant;

use grid::{detect_grid, MAX_PIXELS};
use js::json_number;
use reconstruct::reconstruct;

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        return Err("uso: pixelforge <ancho> <alto> [opcionesJSON]".into());
    }
    let dim = |s: &str| s.parse::<usize>().map_err(|_| format!("dimensión no válida: {s}"));
    let (width, height) = (dim(&args[1])?, dim(&args[2])?);
    if width * height > MAX_PIXELS {
        return Err("imagen demasiado grande (límite 4 MP)".into());
    }
    let mut rgba = Vec::with_capacity(width * height * 4);
    std::io::stdin().lock().read_to_end(&mut rgba).map_err(|e| e.to_string())?;
    if rgba.len() != width * height * 4 {
        return Err(format!("esperaba {} bytes, llegaron {}", width * height * 4, rgba.len()));
    }
    let t0 = Instant::now();
    let grid = detect_grid(&rgba, width, height);
    let t1 = Instant::now();
    let native = reconstruct(&rgba, width, height, grid.cols, grid.rows, grid.cuts_x.as_deref(), grid.cuts_y.as_deref());
    let t2 = Instant::now();
    let ms = |a: Instant, b: Instant| (b - a).as_secs_f64() * 1000.0;
    let header = format!(
        "{{\"cols\":{},\"rows\":{},\"stepX\":{},\"stepY\":{},\"confidence\":{},\"detectMs\":{},\"reconstructMs\":{}}}\n",
        grid.cols,
        grid.rows,
        json_number(grid.step_x),
        json_number(grid.step_y),
        json_number(grid.confidence),
        json_number(ms(t0, t1)),
        json_number(ms(t1, t2)),
    );
    let mut out = std::io::stdout().lock();
    out.write_all(header.as_bytes()).map_err(|e| e.to_string())?;
    out.write_all(&native).map_err(|e| e.to_string())?;
    out.flush().map_err(|e| e.to_string())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
