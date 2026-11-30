#!/usr/bin/env node
// Línea de comandos: convierte una PNG que imita pixel art en pixel art real, un pixel por
// celda. Sin dependencias: lee y escribe PNG con zlib de Node.
// Uso: pixelforge entrada.png [-o salida.png] [--scale N] [--json]
const fs = require('fs');
const zlib = require('zlib');
const { detectGrid, reconstruct } = require('./grid.js');

const USAGE = `Uso: pixelforge entrada.png [-o salida.png] [--scale N] [--json]

  -o, --out    PNG de salida (por defecto: <entrada>.pixel.png)
  --scale N    amplía la salida N veces con vecino más cercano (por defecto 1)
  --json       escribe la detección en stdout como JSON`;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// PNG no entrelazada de 1, 2, 4, 8 o 16 bits por muestra, cualquier tipo de color → RGBA de 8 bits.
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('no es un PNG');
  let pos = 8, ihdr = null, palette = null, trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') ihdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], colorType: data[9], interlace: data[12] };
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!ihdr) throw new Error('PNG sin cabecera IHDR');
  const { width, height, depth, colorType, interlace } = ihdr;
  if (interlace) throw new Error('PNG entrelazado: no soportado');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error('tipo de color PNG desconocido: ' + colorType);
  const bpp = Math.max(1, (channels * depth) >> 3), stride = (width * channels * depth + 7) >> 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride), prev = y ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[i - bpp] : 0, b = prev ? prev[i] : 0, c = prev && i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[i] = v & 255;
    }
  }
  const sample = (y, i) => {
    if (depth === 8) return pixels[y * stride + i];
    if (depth === 16) return pixels[y * stride + 2 * i];
    const bit = i * depth, v = (pixels[y * stride + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    return colorType === 3 ? v : Math.round(v * 255 / ((1 << depth) - 1));
  };
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = (y * width + x) * 4, s = x * channels;
    if (colorType === 3) {
      const idx = sample(y, s);
      rgba[o] = palette[idx * 3]; rgba[o + 1] = palette[idx * 3 + 1]; rgba[o + 2] = palette[idx * 3 + 2];
      rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
    } else if (colorType === 0 || colorType === 4) {
      const v = sample(y, s);
      rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
      rgba[o + 3] = colorType === 4 ? sample(y, s + 1) : 255;
    } else {
      rgba[o] = sample(y, s); rgba[o + 1] = sample(y, s + 1); rgba[o + 2] = sample(y, s + 2);
      rgba[o + 3] = colorType === 6 ? sample(y, s + 3) : 255;
    }
  }
  return { width, height, rgba };
}

function encodePng(rgba, width, height) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0); head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function scaleUp(rgba, width, height, n) {
  const out = new Uint8Array(width * n * height * n * 4);
  for (let y = 0; y < height * n; y++) for (let x = 0; x < width * n; x++) {
    const s = ((Math.floor(y / n) * width) + Math.floor(x / n)) * 4, d = (y * width * n + x) * 4;
    out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = rgba[s + 3];
  }
  return out;
}

function main(argv) {
  let input = null, output = null, scale = 1, json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { console.log(USAGE); return 0; }
    if (a === '-o' || a === '--out') output = argv[++i];
    else if (a === '--scale') scale = Number(argv[++i]);
    else if (a === '--json') json = true;
    else if (!input && !a.startsWith('-')) input = a;
    else { console.error(`Opción desconocida: ${a}\n\n${USAGE}`); return 2; }
  }
  if (!input) { console.error(USAGE); return 2; }
  if (!Number.isInteger(scale) || scale < 1 || scale > 64) { console.error('--scale debe ser un entero entre 1 y 64'); return 2; }
  output ||= input.replace(/\.png$/i, '') + '.pixel.png';

  const { width, height, rgba } = decodePng(fs.readFileSync(input));
  const grid = detectGrid(rgba, width, height);
  const { rgba: native } = reconstruct(rgba, width, height, grid.cols, grid.rows, { cutsX: grid.cutsX, cutsY: grid.cutsY });
  const out = scale > 1 ? scaleUp(native, grid.cols, grid.rows, scale) : native;
  fs.writeFileSync(output, encodePng(out, grid.cols * scale, grid.rows * scale));

  const info = { input, output, cols: grid.cols, rows: grid.rows, stepX: grid.stepX, stepY: grid.stepY, confidence: grid.confidence, warped: !!(grid.cutsX || grid.cutsY) };
  if (json) console.log(JSON.stringify(info));
  else console.error(`${grid.cols} × ${grid.rows} pixeles (paso ${grid.stepX.toFixed(2)} × ${grid.stepY.toFixed(2)} px, confianza ${grid.confidence.toFixed(2)}) → ${output}`);
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error('pixelforge: ' + error.message); process.exitCode = 1; }
}

module.exports = { decodePng, encodePng };
