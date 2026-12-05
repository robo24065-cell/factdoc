// Verify the built wardrobe data against the converted OBJ tree, the way the viewer reads it.
//  1) decode random (character, item) entries + every Default and compare with the source OBJ/MTL
//  2) render sample outfits from the decoded data (live team colour like the viewer) -> PNG grid
// Usage: node verify_wardrobe.js <outDir> <htmlName> <samples> <out.png>
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { decodePng, encodePng } = require('./imgcodec.js');
const { render, grid } = require('./rast.js');
const [outDir, htmlName, sampArg, outPng] = process.argv.slice(2);
const html = fs.readFileSync(path.join(outDir, htmlName), 'utf8');
const W = JSON.parse(html.slice(html.indexOf('window.WARDROBE=') + 16, html.indexOf(';</script>', html.indexOf('window.WARDROBE='))).replace(/\\u003c/g, '<'));
const { C, I, S, T, parts: PARTS } = W;
const BIT = Object.fromEntries(PARTS.map((p, i) => [p, 1 << i]));
const models = path.join(outDir, W.root);
let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (a) => a[Math.floor(rnd() * a.length)];

// --- viewer-equivalent decoding
const chunkCache = new Map();
function chunk(cid, s) {
  const k = cid + '/' + s;
  if (!chunkCache.has(k)) { const code = fs.readFileSync(path.join(outDir, 'wardrobe_data', cid, s + '.js'), 'utf8'); chunkCache.set(k, JSON.parse(code.slice(code.indexOf(',') + 1, code.lastIndexOf(')')))); }
  return chunkCache.get(k);
}
function decode(e) {
  const [bb, meta, b64] = e, u8 = zlib.inflateSync(Buffer.from(b64, 'base64'));
  const buf = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength), ext = [0, 1, 2].map(j => (bb[3 + j] - bb[j]) || 1);
  let off = 0; const parts = [];
  for (const [name, nv, ni, u0, v0, u1, v1, vis, subs] of meta) {
    const pos = new Int16Array(buf, off, nv * 3); off += nv * 6;
    const nrm = new Int8Array(buf, off, nv * 3); off += nv * 3 + (nv * 3) % 2;
    const uv = new Int16Array(buf, off, nv * 2); off += nv * 4;
    const idx = new Uint16Array(buf, off, ni); off += ni * 2;
    const P = new Float32Array(nv * 3), N = new Float32Array(nv * 3), UV = new Float32Array(nv * 2);
    for (let k = 0; k < nv * 3; k++) { P[k] = bb[k % 3] + (pos[k] + 32768) / 65535 * ext[k % 3]; N[k] = nrm[k] / 127; }
    const eu = (u1 - u0) || 1, ev = (v1 - v0) || 1;
    for (let k = 0; k < nv; k++) { UV[k * 2] = u0 + (uv[k * 2] + 32768) / 65535 * eu; UV[k * 2 + 1] = v0 + (uv[k * 2 + 1] + 32768) / 65535 * ev; }
    parts.push({ name, nv, ni, vis0: !!vis, subs, P, N, UV, idx });
  }
  if (off !== buf.byteLength) throw new Error('size mismatch');
  return { bb, parts };
}
function readObj(file) {
  const P = [], T2 = [], I2 = [];
  for (const ln of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (ln.startsWith('v ')) { const q = ln.split(/\s+/); P.push(+q[1], +q[2], +q[3]); }
    else if (ln.startsWith('vt ')) { const q = ln.split(/\s+/); T2.push(+q[1], +q[2]); }
    else if (ln.startsWith('f ')) { const q = ln.split(/\s+/).slice(1).map(s => parseInt(s, 10) - 1); for (let k = 1; k + 1 < q.length; k++) I2.push(q[0], q[k], q[k + 1]); }
  }
  return { P, T: T2, I: I2 };
}
function mtlInfo(objFile) {
  const out = []; let cur = null;
  const mtl = objFile.replace(/\.obj$/i, '.mtl'); if (!fs.existsSync(mtl)) return out;
  for (const ln of fs.readFileSync(mtl, 'utf8').split(/\r?\n/)) {
    if (/^newmtl /.test(ln)) { cur = { tex: null, kind: 1 }; out.push(cur); }
    else if (cur && /^map_Kd /.test(ln) && !cur.tex) cur.tex = path.basename(ln.slice(7).trim());
    else if (cur && /^# bf_alpha test/.test(ln)) cur.kind = 2;
    else if (cur && /^# bf_tint/.test(ln) && cur.kind !== 2) cur.kind = 0;
  }
  return out;
}
const seriesOf = (ci, id) => { for (const [s, ids] of C[ci][3]) if (ids.includes(id)) return s; return null; };
const fileOf = (dir, name) => { const f = fs.readdirSync(dir).find(x => x.toLowerCase() === (name + '.obj').toLowerCase()); return f ? path.join(dir, f) : null; };

// --- 1) data check
const N = +sampArg || 300;
const checks = C.map((c, ci) => ({ ci, key: 'Default', s: 'Default', dir: path.join(models, 'Models/Characters', c[0], 'Default') }));
for (let k = 0; k < N; k++) { const ci = Math.floor(rnd() * C.length), [s, ids] = pick(C[ci][3]), id = pick(ids); checks.push({ ci, key: String(id), s, dir: path.join(models, 'Models/Characters', C[ci][0], s, String(id)) }); }
let maxP = 0, maxUV = 0, bad = 0, nParts = 0, texBad = 0, kindBad = 0;
for (const ch of checks) {
  const geo = decode(chunk(C[ch.ci][0], ch.s)[ch.key]);
  const objs = fs.readdirSync(ch.dir).filter(f => /\.obj$/i.test(f));
  if (objs.length !== geo.parts.length) { bad++; console.log('part count differs', ch.dir); continue; }
  for (const p of geo.parts) {
    const f = fileOf(ch.dir, p.name); if (!f) { bad++; console.log('no file for', p.name, ch.dir); continue; }
    const o = readObj(f); nParts++;
    if (o.P.length / 3 !== p.nv || o.I.length !== p.ni) { bad++; console.log('size differs', f); continue; }
    for (let k = 0; k < p.ni; k++) if (o.I[k] !== p.idx[k]) { bad++; console.log('index differs', f); break; }
    for (let k = 0; k < o.P.length; k++) maxP = Math.max(maxP, Math.abs(o.P[k] - p.P[k]));
    for (let k = 0; k < o.T.length; k++) maxUV = Math.max(maxUV, Math.abs(o.T[k] - p.UV[k]));
    const mi = mtlInfo(f);
    for (const sub of p.subs) {
      const want = mi.find(m => m.tex && sub[2] >= 0 && T[sub[2]][0] === m.tex);
      if (sub[2] >= 0 && !want) { texBad++; console.log('texture mismatch', f, T[sub[2]][0], mi.map(m => m.tex)); }
      if (want && want.kind !== sub[3]) { kindBad++; console.log('kind mismatch', f, want.kind, sub[3]); }
    }
  }
}
console.log(`data check: entries=${checks.length} parts=${nParts} problems=${bad} textureMismatch=${texBad} kindMismatch=${kindBad} maxPosErr=${maxP.toExponential(2)} maxUvErr=${maxUV.toExponential(2)}`);

// --- 2) render outfits from decoded data, same visibility rules as the viewer
const texImg = new Map();
function tex(id) {
  if (!texImg.has(id)) { const code = fs.readFileSync(path.join(outDir, 'wardrobe_data/tex', String(id).padStart(4, '0') + '.js'), 'utf8'); const b64 = code.slice(code.indexOf('base64,') + 7, code.lastIndexOf('"')); texImg.set(id, decodePng(Buffer.from(b64, 'base64'))); }
  return texImg.get(id);
}
function rastPart(p, tintOn) {
  const uv = new Float32Array(p.nv * 2); for (let k = 0; k < p.nv; k++) { uv[k * 2] = p.UV[k * 2]; uv[k * 2 + 1] = 1 - p.UV[k * 2 + 1]; }
  return { pos: p.P, nrm: p.N, uv, idx: Uint32Array.from(p.idx), groups: p.subs.map(s => ({ start: s[0], count: s[1], tex: s[2] >= 0 ? tex(s[2]) : null, mode: s[3] === 2 ? 'test' : 'opaque', thr: s[4] || 0.5, tint: s[3] === 0 })) };
}
function outfit(ci, ids) {
  const items = new Map(); for (const [s, list, masks] of C[ci][3]) list.forEach((id, j) => items.set(id, { s, m: masks[j] }));
  const worn = []; for (const id of ids) { if (!items.has(id)) continue; const o = (I[id][2] | items.get(id).m); for (let k = worn.length - 1; k >= 0; k--) if ((I[worn[k]][2] | items.get(worn[k]).m) & o) worn.splice(k, 1); worn.push(id); }
  let occ = 0, nb = false; for (const id of worn) { occ |= I[id][2] | items.get(id).m; if (I[id][3] & 1) nb = true; }
  const def = decode(chunk(C[ci][0], 'Default').Default);
  const parts = def.parts.filter(p => p.vis0 && !((BIT[p.name] || 0) & occ) && !(p.name === 'Eyebrow' && nb));
  for (const id of worn) parts.push(...decode(chunk(C[ci][0], items.get(id).s)[String(id)]).parts.filter(p => p.vis0));
  return { parts, worn };
}
const tiles = [], labels = [];
const charsToShow = [0, 1, 4, 6, 7, 10, 11, 14, 15, 18].filter(k => k < C.length);
for (const ci of charsToShow) {
  const have = new Set(C[ci][3].flatMap(x => x[1]));
  const sets = S.filter(s => s[1].every(id => have.has(id)));
  const set = sets.length ? pick(sets) : null;
  const o = outfit(ci, set ? set[1] : []);
  for (const tint of [[0.2, 0.45, 1.0], [0.886, 0.231, 0.231]]) tiles.push(render(o.parts.map(p => rastPart(p)), { W: 150, H: 180, ss: 2, yaw: 0.5, pitch: 0.15, tint, tintMode: 'lerp' }));
  labels.push(`${C[ci][1]}: ${set ? set[0] + ' [' + o.worn.join(',') + ']' : '기본'}`);
}
const g = grid(tiles, 150, 180, 8);
fs.writeFileSync(outPng, encodePng(g.W, g.H, g.img));
console.log(labels.join('\n'));
console.log('wrote', outPng);
