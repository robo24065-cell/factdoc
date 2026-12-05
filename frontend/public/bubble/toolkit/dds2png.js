// Minimal DDS (DXT1/DXT3/DXT5 + uncompressed 32-bit) -> PNG decoder, for preview.
// Usage: node dds2png.js <in.dds> <out.png>
'use strict';
const fs = require('fs');
const zlib = require('zlib');

function decodeDDS(buf) {
  if (buf.toString('latin1', 0, 4) !== 'DDS ') throw new Error('not DDS');
  const height = buf.readUInt32LE(12);
  const width = buf.readUInt32LE(16);
  const pfFlags = buf.readUInt32LE(80);
  const fourCC = buf.toString('latin1', 84, 88);
  const rgbBitCount = buf.readUInt32LE(88);
  const rMask = buf.readUInt32LE(92), gMask = buf.readUInt32LE(96), bMask = buf.readUInt32LE(100), aMask = buf.readUInt32LE(104);
  const dataOff = 128;
  const out = Buffer.alloc(width * height * 4);

  function c565(v) { return [((v >> 11) & 0x1f) * 255 / 31 | 0, ((v >> 5) & 0x3f) * 255 / 63 | 0, (v & 0x1f) * 255 / 31 | 0]; }
  function putBlock(bx, by, colors, cidx, alpha) {
    for (let p = 0; p < 16; p++) {
      const x = bx * 4 + (p % 4), y = by * 4 + (p >> 2);
      if (x >= width || y >= height) continue;
      const ci = (cidx >> (2 * p)) & 3;
      const o = (y * width + x) * 4;
      out[o] = colors[ci][0]; out[o + 1] = colors[ci][1]; out[o + 2] = colors[ci][2];
      out[o + 3] = alpha ? alpha(p) : 255;
    }
  }
  if (fourCC === 'DXT1' || fourCC === 'DXT3' || fourCC === 'DXT5') {
    const bw = Math.ceil(width / 4), bh = Math.ceil(height / 4);
    const blockSize = fourCC === 'DXT1' ? 8 : 16;
    let off = dataOff;
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      let alphaFn = null, coff = off;
      if (fourCC === 'DXT3') {
        const alo = off; coff = off + 8;
        alphaFn = (p) => { const nib = buf[alo + (p >> 1)]; const a4 = (p & 1) ? (nib >> 4) : (nib & 0xf); return a4 * 17; };
      } else if (fourCC === 'DXT5') {
        const a0 = buf[off], a1 = buf[off + 1];
        const pal = new Array(8);
        pal[0] = a0; pal[1] = a1;
        if (a0 > a1) { for (let k = 1; k <= 6; k++) pal[k + 1] = (((7 - k) * a0 + k * a1) / 7) | 0; }
        else { for (let k = 1; k <= 4; k++) pal[k + 1] = (((5 - k) * a0 + k * a1) / 5) | 0; pal[6] = 0; pal[7] = 255; }
        const lo = buf[off + 2] | (buf[off + 3] << 8) | (buf[off + 4] << 16);      // bits 0..23  (pixels 0..7)
        const hi = buf[off + 5] | (buf[off + 6] << 8) | (buf[off + 7] << 16);      // bits 24..47 (pixels 8..15)
        coff = off + 8;
        alphaFn = (p) => pal[p < 8 ? (lo >> (3 * p)) & 7 : (hi >> (3 * (p - 8))) & 7];
      }
      const c0 = buf.readUInt16LE(coff), c1 = buf.readUInt16LE(coff + 2), cidx = buf.readUInt32LE(coff + 4);
      const col0 = c565(c0), col1 = c565(c1), colors = [col0, col1, [0, 0, 0], [0, 0, 0]];
      if (fourCC === 'DXT1' && c0 <= c1) {
        colors[2] = [(col0[0] + col1[0]) >> 1, (col0[1] + col1[1]) >> 1, (col0[2] + col1[2]) >> 1];
        colors[3] = [0, 0, 0];
      } else {
        colors[2] = [(2 * col0[0] + col1[0]) / 3 | 0, (2 * col0[1] + col1[1]) / 3 | 0, (2 * col0[2] + col1[2]) / 3 | 0];
        colors[3] = [(col0[0] + 2 * col1[0]) / 3 | 0, (col0[1] + 2 * col1[1]) / 3 | 0, (col0[2] + 2 * col1[2]) / 3 | 0];
      }
      putBlock(bx, by, colors, cidx, alphaFn);
      off += blockSize;
    }
  } else if ((pfFlags & 4) && buf.readUInt32LE(84) === 36) {
    // D3DFMT_A16B16G16R16: 8 bytes per pixel, R,G,B,A as little-endian u16 -> keep the high byte
    if (dataOff + width * height * 8 > buf.length) throw new Error('truncated DDS');
    for (let i = 0; i < width * height; i++) {
      const o = dataOff + i * 8;
      out[i * 4] = buf[o + 1]; out[i * 4 + 1] = buf[o + 3]; out[i * 4 + 2] = buf[o + 5]; out[i * 4 + 3] = buf[o + 7];
    }
  } else if (!(pfFlags & 4) && (rgbBitCount === 16 || rgbBitCount === 24 || rgbBitCount === 32)) {
    // uncompressed RGB(A) with bit masks: 32-bit 8888/X888, 24-bit 888, 16-bit 4444/1555/565 ...
    const bpp = rgbBitCount >> 3;
    if (dataOff + width * height * bpp > buf.length) throw new Error('truncated DDS');
    const chan = (m) => { if (!m) return null; let s = 0; while (s < 32 && !((m >>> s) & 1)) s++; let w = 0; while (s + w < 32 && ((m >>> (s + w)) & 1)) w++; return { m, s, max: 2 ** w - 1 }; };
    const R = chan(rMask), G = chan(gMask), B = chan(bMask), A = (pfFlags & 1) ? chan(aMask) : null;
    const get = (px, c) => c ? Math.round(((px & c.m) >>> c.s) * 255 / c.max) : 0;
    for (let i = 0; i < width * height; i++) {
      const o = dataOff + i * bpp;
      const px = bpp === 4 ? buf.readUInt32LE(o) : bpp === 3 ? (buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16)) : buf.readUInt16LE(o);
      out[i * 4] = get(px, R); out[i * 4 + 1] = get(px, G); out[i * 4 + 2] = get(px, B); out[i * 4 + 3] = A ? get(px, A) : 255;
    }
  } else throw new Error('unsupported DDS format fourCC=' + JSON.stringify(fourCC) + ' bits=' + rgbBitCount);
  return { width, height, rgba: out, fourCC: pfFlags & 4 ? fourCC : `RGB${rgbBitCount}` };
}

function crc32(buf) {
  if (zlib.crc32) return zlib.crc32(buf) >>> 0;
  let c = ~0; for (let i = 0; i < buf.length; i++) { c ^= buf[i]; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return ~c >>> 0;
}
function png(width, height, rgba) {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) { raw[y * (width * 4 + 1)] = 0; rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4); }
  const idat = zlib.deflateSync(raw, { level: 6 });
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const t = Buffer.from(type, 'latin1'); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

if (require.main === module) {
  const buf = fs.readFileSync(process.argv[2]);
  const { width, height, rgba, fourCC } = decodeDDS(buf);
  fs.writeFileSync(process.argv[3], png(width, height, rgba));
  console.log(`${process.argv[2]} -> ${process.argv[3]}  ${width}x${height} ${fourCC}`);
}
module.exports = { decodeDDS, png };
