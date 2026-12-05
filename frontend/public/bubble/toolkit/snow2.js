// SNOW 2.0 stream cipher (128-bit key, IV = 0) + the rho5-style "subtractive" stream used by
// Nexon's rho5/pkn pack family. Tables are generated from the SNOW 2.0 specification
// (Ekdahl & Johansson) rather than copied.  Key-derivation helpers follow the publicly
// documented rho5 scheme (xpoi5010/Kartrider-File-Reader, GPL-3.0) -- re-implemented here.
'use strict';

// ---- AES S-box ----
function buildSbox() {
  const sbox = new Uint8Array(256);
  let p = 1, q = 1;
  do {
    p = p ^ ((p << 1) & 0xff) ^ ((p & 0x80) ? 0x1b : 0);
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xff;
    if (q & 0x80) q ^= 0x09;
    const x = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4));
    sbox[p] = (x ^ 0x63) & 0xff;
  } while (p !== 1);
  sbox[0] = 0x63;
  return sbox;
}
const SBOX = buildSbox();
const xtime = (a) => ((a << 1) ^ ((a & 0x80) ? 0x1b : 0)) & 0xff;

const T0 = new Uint32Array(256), T1 = new Uint32Array(256), T2 = new Uint32Array(256), T3 = new Uint32Array(256);
for (let x = 0; x < 256; x++) {
  const s = SBOX[x], s2 = xtime(s), s3 = s2 ^ s;
  const t = ((s3 << 24) | (s << 16) | (s << 8) | s2) >>> 0;       // snow_T0
  T0[x] = t;
  T1[x] = ((t << 8) | (t >>> 24)) >>> 0;
  T2[x] = ((t << 16) | (t >>> 16)) >>> 0;
  T3[x] = ((t << 24) | (t >>> 8)) >>> 0;
}

// ---- GF(2^8) with beta: x^8 + x^7 + x^5 + x^3 + 1 (0x1A9) ----
function bmul(a, b) {
  let r = 0;
  while (b) { if (b & 1) r ^= a; a <<= 1; if (a & 0x100) a ^= 0x1a9; b >>= 1; }
  return r & 0xff;
}
function bpow(e) { let r = 1; for (let i = 0; i < e; i++) r = bmul(r, 2); return r; }
const B23 = bpow(23), B245 = bpow(245), B48 = bpow(48), B239 = bpow(239);
const B16 = bpow(16), B39 = bpow(39), B6 = bpow(6), B64 = bpow(64);
const ALPHA = new Uint32Array(256), ALPHAINV = new Uint32Array(256);
for (let c = 0; c < 256; c++) {
  ALPHA[c] = ((bmul(c, B23) << 24) | (bmul(c, B245) << 16) | (bmul(c, B48) << 8) | bmul(c, B239)) >>> 0;
  ALPHAINV[c] = ((bmul(c, B16) << 24) | (bmul(c, B39) << 16) | (bmul(c, B6) << 8) | bmul(c, B64)) >>> 0;
}

function selfCheckTables() {
  const exp = [
    [T3[0], 0xC6A56363], [T3[1], 0xF8847C7C], [T2[0], 0x63C6A563], [T1[0], 0x6363C6A5], [T0[0], 0xA56363C6], [T0[255], 0x3A16162C],
    [ALPHAINV[1], 0x180F40CD], [ALPHAINV[2], 0x301E8033], [ALPHAINV[255], 0xB6F3A5E2],
    [ALPHA[1], 0xE19FCF13], [ALPHA[2], 0x6B973726], [ALPHA[255], 0x3F53B5EB],
  ];
  for (const [got, want] of exp) if (got !== want) throw new Error(`table mismatch: got ${got.toString(16)} want ${want.toString(16)}`);
}

const S = (w) => (T0[w & 0xff] ^ T1[(w >>> 8) & 0xff] ^ T2[(w >>> 16) & 0xff] ^ T3[w >>> 24]) >>> 0;
const aMul = (w) => (((w << 8) >>> 0) ^ ALPHA[w >>> 24]) >>> 0;
const aInvMul = (w) => ((w >>> 8) ^ ALPHAINV[w & 0xff]) >>> 0;

class Snow2 {
  // key: 16 bytes. signedBytes=true reproduces the game's sign-extension quirk when packing words.
  constructor(key, signedBytes = true) {
    const k = new Uint32Array(4);
    for (let i = 0; i < 4; i++) {
      let t = 0;
      for (let j = 0; j < 4; j++) {
        const b = key[i * 4 + j];
        const v = signedBytes ? ((b << 24) >> 24) : b;   // sign-extend to int32
        t = ((t << 8) | v) >>> 0;
      }
      k[i] = t;
    }
    const s = new Uint32Array(16);
    s[15] = k[0]; s[14] = k[1]; s[13] = k[2]; s[12] = k[3];
    s[11] = ~k[0] >>> 0; s[10] = ~k[1] >>> 0; s[9] = ~k[2] >>> 0; s[8] = ~k[3] >>> 0;
    s[7] = k[0]; s[6] = k[1]; s[5] = k[2]; s[4] = k[3];
    s[3] = ~k[0] >>> 0; s[2] = ~k[1] >>> 0; s[1] = ~k[2] >>> 0; s[0] = ~k[3] >>> 0;
    this.s = s; this.r1 = 0; this.r2 = 0;
    // 32 initial clocks with FSM output fed back into the LFSR
    for (let i = 0; i < 32; i++) {
      const F = (((this.s[15] + this.r1) >>> 0) ^ this.r2) >>> 0;
      const r = (this.r2 + this.s[5]) >>> 0;
      this.r2 = S(this.r1);
      this.r1 = r;
      const v = (aMul(this.s[0]) ^ this.s[2] ^ aInvMul(this.s[11]) ^ F) >>> 0;
      this.s.copyWithin(0, 1);
      this.s[15] = v;
    }
  }
  next() {
    // clock FSM + LFSR, then output (reference "fast" ordering)
    const r = (this.r2 + this.s[5]) >>> 0;
    this.r2 = S(this.r1);
    this.r1 = r;
    const v = (aMul(this.s[0]) ^ this.s[2] ^ aInvMul(this.s[11])) >>> 0;
    this.s.copyWithin(0, 1);
    this.s[15] = v;
    return ((((this.s[15] + this.r1) >>> 0) ^ this.r2) ^ this.s[0]) >>> 0;
  }
}

// keystream bytes as they appear when "encrypting zeros" (ciphertext word = 0 + z, little-endian)
function keystreamBytes(key, n, signedBytes = true) {
  const c = new Snow2(key, signedBytes);
  const out = Buffer.alloc((n + 3) & ~3);
  for (let i = 0; i < out.length; i += 4) out.writeUInt32LE(c.next(), i);
  return out.subarray(0, n);
}

// decrypt: per 64-byte block, each LE u32 word -= keystream word (rho5 Rho5DecryptStream)
function decrypt(buf, key, signedBytes = true) {
  const c = new Snow2(key, signedBytes);
  const n = buf.length;
  const tmp = Buffer.alloc((n + 3) & ~3);
  buf.copy(tmp);
  for (let i = 0; i < tmp.length; i += 4) tmp.writeUInt32LE((tmp.readUInt32LE(i) - c.next()) >>> 0, i);
  return tmp.subarray(0, n);
}

// ---- rho5-style key material ----
function headerKeyArr(fileName, salt) {
  const s = fileName.toLowerCase() + salt;
  const out = Buffer.alloc(0x80);
  for (let i = 0; i < 128; i++) out[i] = (s.charCodeAt(i % s.length) + i) & 0xff;
  return out;
}
function filesInfoKeyArr(fileName, salt) {
  const s = fileName.toLowerCase() + salt;
  const out = Buffer.alloc(0x80);
  for (let i = 0; i < 128; i++) {
    const idx = i % s.length;
    const mul = (i % 3) + 2;
    out[i] = ((s.charCodeAt(s.length - idx - 1) & 0xff) * mul + i) & 0xff;
  }
  return out;
}
function nameSum(name) { let t = 0; for (const ch of name.toLowerCase()) t += ch.charCodeAt(0); return t; }
const headerOffset = (name) => (nameSum(name) % 312) + 30;
const filesInfoRelOffset = (name) => ((nameSum(name) * 3) % 212) + 42;

function selfTest() {
  selfCheckTables();
  // SNOW 2.0 reference vector: 128-bit key 80 00.., IV=0 -> 8D590AE9 A74A7D05 6DC9CA74 B72D1A45 99B0A083
  const key = Buffer.alloc(16); key[0] = 0x80;
  const c = new Snow2(key, false);
  const z = [c.next(), c.next(), c.next(), c.next(), c.next()].map(x => x.toString(16).toUpperCase().padStart(8, '0'));
  return z.join(' ');
}

module.exports = { Snow2, keystreamBytes, decrypt, headerKeyArr, filesInfoKeyArr, headerOffset, filesInfoRelOffset, nameSum, selfTest };

if (require.main === module) {
  console.log('tables OK; test vector (expect 8D590AE9 A74A7D05 6DC9CA74 B72D1A45 99B0A083):');
  console.log(selfTest());
}
