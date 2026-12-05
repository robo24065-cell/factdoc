// Minimal image codecs for the toolkit (no dependencies).
//   decodePng: every bit depth (1/2/4/8/16), every color type, tRNS, Adam7 interlace
//   decodeTGA: types 2/10 (true-color, raw/RLE) and 3/11 (grayscale), 24/32-bit (8-bit gray)
//   encodePng: 8-bit RGBA
// Decoders return { w, h, rgba: Buffer(w*h*4) }.
'use strict';
const fs = require('fs'), zlib = require('zlib');

function unfilter(line, prev, f, bpp) {
  const n = line.length;
  if (f === 0) return;
  if (f === 1) { for (let i = bpp; i < n; i++) line[i] = line[i] + line[i - bpp]; return; }
  if (f === 2) { for (let i = 0; i < n; i++) line[i] = line[i] + prev[i]; return; }
  if (f === 3) { for (let i = 0; i < n; i++) line[i] = line[i] + (((i >= bpp ? line[i - bpp] : 0) + prev[i]) >> 1); return; }
  if (f === 4) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      line[i] = line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
    }
    return;
  }
  throw new Error('png filter ' + f);
}

function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a png');
  let o = 8, w = 0, h = 0, bd = 8, ct = 0, il = 0, plte = null, trns = null; const idat = [];
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; il = data[12]; }
    else if (type === 'PLTE') plte = data; else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data); else if (type === 'IEND') break;
    o += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
  if (!ch || ![1, 2, 4, 8, 16].includes(bd)) throw new Error(`png colorType ${ct} bitDepth ${bd}`);
  const bpp = Math.max(1, (ch * bd) >> 3);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(w * h * 4);
  const maxv = (1 << Math.min(bd, 8)) - 1;
  const sample = (line, i) => bd === 8 ? line[i] : bd === 16 ? (line[i * 2] << 8) | line[i * 2 + 1] : (line[(i * bd) >> 3] >> (8 - bd - ((i * bd) & 7))) & maxv;
  const to8 = (v) => bd === 8 ? v : bd === 16 ? v >> 8 : Math.round(v * 255 / maxv);
  const tk = (k) => trns && trns.length >= k * 2 + 2 ? trns.readUInt16BE(k * 2) : -1;
  const passes = il ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  let p = 0;
  for (const [xs, ys, dx, dy] of passes) {
    const pw = Math.ceil((w - xs) / dx), ph = Math.ceil((h - ys) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil(pw * ch * bd / 8);
    let prev = new Uint8Array(stride);
    for (let r = 0; r < ph; r++) {
      const f = raw[p++], line = Uint8Array.from(raw.subarray(p, p + stride)); p += stride;
      unfilter(line, prev, f, bpp); prev = line;
      const y = ys + r * dy;
      for (let c = 0; c < pw; c++) {
        const d = (y * w + xs + c * dx) * 4, s = c * ch;
        if (ct === 6) { out[d] = to8(sample(line, s)); out[d + 1] = to8(sample(line, s + 1)); out[d + 2] = to8(sample(line, s + 2)); out[d + 3] = to8(sample(line, s + 3)); }
        else if (ct === 2) { const R = sample(line, s), G = sample(line, s + 1), B = sample(line, s + 2); out[d] = to8(R); out[d + 1] = to8(G); out[d + 2] = to8(B); out[d + 3] = (R === tk(0) && G === tk(1) && B === tk(2)) ? 0 : 255; }
        else if (ct === 3) { const i = sample(line, s); out[d] = plte[i * 3]; out[d + 1] = plte[i * 3 + 1]; out[d + 2] = plte[i * 3 + 2]; out[d + 3] = trns && i < trns.length ? trns[i] : 255; }
        else if (ct === 4) { const g = to8(sample(line, s)); out[d] = out[d + 1] = out[d + 2] = g; out[d + 3] = to8(sample(line, s + 1)); }
        else { const G = sample(line, s), g = to8(G); out[d] = out[d + 1] = out[d + 2] = g; out[d + 3] = G === tk(0) ? 0 : 255; }
      }
    }
  }
  return { w, h, rgba: out };
}

function decodeTGA(buf) {
  const idlen = buf[0], cmapType = buf[1], type = buf[2], w = buf.readUInt16LE(12), h = buf.readUInt16LE(14), bits = buf[16], desc = buf[17];
  if (cmapType) throw new Error('tga color map');
  const gray = type === 3 || type === 11, rle = type === 10 || type === 11;
  if (![2, 3, 10, 11].includes(type)) throw new Error('tga type ' + type);
  const Bp = bits >> 3; let off = 18 + idlen, i = 0;
  const out = Buffer.alloc(w * h * 4), top = (desc & 0x20) !== 0;
  const px = () => { let r, g, b, a = 255; if (gray) { r = g = b = buf[off]; if (Bp === 2) a = buf[off + 1]; } else { b = buf[off]; g = buf[off + 1]; r = buf[off + 2]; if (Bp === 4) a = buf[off + 3]; } off += Bp; return [r, g, b, a]; };
  const emit = (q) => { const x = i % w, sr = (i / w) | 0, o = ((top ? sr : h - 1 - sr) * w + x) * 4; out[o] = q[0]; out[o + 1] = q[1]; out[o + 2] = q[2]; out[o + 3] = q[3]; i++; };
  if (!rle) while (i < w * h) emit(px());
  else while (i < w * h) { const c = buf[off++], n = (c & 0x7f) + 1; if (c & 0x80) { const q = px(); for (let k = 0; k < n; k++) emit(q); } else for (let k = 0; k < n; k++) emit(px()); }
  return { w, h, rgba: out };
}

const CRCT = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRCT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function encodePng(w, h, rgba, level = 9) {
  const src = Buffer.from(rgba.buffer, rgba.byteOffset, w * h * 4), stride = w * 4, raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) src.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  const mk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])), 8 + data.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), mk('IHDR', ihdr), mk('IDAT', zlib.deflateSync(raw, { level })), mk('IEND', Buffer.alloc(0))]);
}

function decodeImage(file) {
  const b = fs.readFileSync(file);
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) return decodePng(b);
  if (/\.tga$/i.test(file)) return decodeTGA(b);
  throw new Error('unsupported image ' + file);
}

module.exports = { decodePng, decodeTGA, encodePng, decodeImage };
