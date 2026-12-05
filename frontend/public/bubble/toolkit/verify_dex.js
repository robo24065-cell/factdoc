// Verify a built viewer: decode every group exactly like the page does and compare with the source OBJ files.
// Usage: node verify_dex.js <builtHtml> <modelsRoot>
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), vm = require('vm');
const [htmlFile, modelsRoot] = process.argv.slice(2);
const html = fs.readFileSync(htmlFile, 'utf8');
const dataDir = path.join(path.dirname(htmlFile), 'dex_data');
const m = html.match(/window\.DEX=(\{.*?\});<\/script>/s);
if (!m) throw new Error('catalog not found');
const D = JSON.parse(m[1]);
const geo = new Map(), tex = new Map();
const ctx = vm.createContext({ BFDEX: { g(n, o) { for (const k in o) geo.set(+k, o[k]); }, t(n, o) { for (const k in o) tex.set(+k, o[k]); } } });
for (const f of fs.readdirSync(dataDir).filter(f => /\.js$/.test(f)).sort()) vm.runInContext(fs.readFileSync(path.join(dataDir, f), 'utf8'), ctx, { filename: f });

// the page's own inflater must agree too (spot check)
const isrc = html.slice(html.indexOf('/*INFLATE_BEGIN*/'), html.indexOf('/*INFLATE_END*/'));
const inflateZlib = new Function(isrc + '\nreturn inflateZlib;')();

function readObj(file) {
  const P = [], Tc = [], I = [], S = [];
  for (const ln of fs.readFileSync(file, 'utf8').split('\n')) {
    if (ln.startsWith('v ')) { const q = ln.trim().split(/\s+/); P.push(+q[1], +q[2], +q[3]); }
    else if (ln.startsWith('vt ')) { const q = ln.trim().split(/\s+/); Tc.push(+q[1], +q[2]); }
    else if (ln.startsWith('f ')) { const q = ln.trim().split(/\s+/).slice(1).map(s => parseInt(s, 10) - 1); for (let k = 1; k + 1 < q.length; k++) I.push(q[0], q[k], q[k + 1]); }
    else if (ln.startsWith('usemtl ')) S.push({ mat: ln.slice(7).trim(), start: I.length });
  }
  return { P, T: Tc, I, S };
}
function mtlNames(objFile) {             // material -> { file: texture file name | null, mode } ("# bf_alpha" line)
  const f = objFile.replace(/\.obj$/i, '.mtl'), out = new Map();
  if (!fs.existsSync(f)) return out;
  let cur = null;
  for (const ln of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const mm = /^\s*(newmtl|map_Kd|# bf_alpha)\s+(.+?)\s*$/.exec(ln);
    if (!mm || (mm[1] !== 'newmtl' && !cur)) continue;
    if (mm[1] === 'newmtl') { cur = { file: null, mode: 0 }; out.set(mm[2], cur); }
    else if (mm[1] === 'map_Kd') { if (!cur.file) cur.file = mm[2].split(/[\/\\]/).pop(); }
    else { const q = mm[2].split(/\s+/); cur.mode = q[0] === 'blend' ? 2 : q[0] === 'test' ? +q[1] : 0; }
  }
  return out;
}
let groups = 0, parts = 0, errs = 0, maxPos = 0, maxUv = 0, jsInflate = 0, multiParts = 0, texTris = 0, texChecked = 0;
const modeTris = { opaque: 0, test: 0, blend: 0 };
const err = (s) => { errs++; if (errs <= 20) console.log('ERR', s); };
D.G.forEach((g, gi) => {
  const [cat, sub, name, detail, dir, gc, sheet, cell, bb, yaw, pmeta] = g;
  const b64 = geo.get(gi); if (!b64) return err(`group ${gi} ${name}: no geometry`);
  if (!fs.existsSync(path.join(dataDir, 's' + String(sheet).padStart(2, '0') + '.png'))) err(`group ${gi}: sheet ${sheet} missing`);
  const z = Buffer.from(b64, 'base64');
  const u8 = zlib.inflateSync(z);
  if (gi % 97 === 0) { const alt = inflateZlib(new Uint8Array(z)); jsInflate++; if (!Buffer.from(alt).equals(u8)) err(`group ${gi}: JS inflate differs`); }
  const buf = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  const ext = [0, 1, 2].map(j => (bb[3 + j] - bb[j]) || 1), size = Math.max(...ext);
  let off = 0;
  for (const pm of pmeta) {
    const [pname, nv, ni, tid, vis, u0, v0, u1, v1] = pm;
    const pos = new Int16Array(buf, off, nv * 3); off += nv * 6;
    off += nv * 3 + (nv * 3) % 2;
    const uv = new Int16Array(buf, off, nv * 2); off += nv * 4;
    const idx = new Uint16Array(buf, off, ni); off += ni * 2;
    parts++;
    if (tid >= 0 && !tex.has(tid)) err(`${name}/${pname}: texture ${tid} missing`);
    for (const i of idx) if (i >= nv) { err(`${name}/${pname}: index out of range`); break; }
    const src = readObj(path.join(modelsRoot, dir, pname));
    if (src.P.length !== nv * 3 || src.I.length !== ni) { err(`${name}/${pname}: count mismatch v ${src.P.length / 3}/${nv} i ${src.I.length}/${ni}`); continue; }
    for (let k = 0; k < ni; k++) if (src.I[k] !== idx[k]) { err(`${name}/${pname}: index ${k} differs`); break; }
    // material ranges: contiguous, cover every index, and give each triangle the texture its OBJ material names
    const subs = pm[9] || [[0, ni, tid, 0]]; if (pm[9] && pm[9].length > 1) multiParts++;
    let at = 0;
    for (const [s0, sc, t] of subs) { if (s0 !== at || sc % 3) err(`${name}/${pname}: material range ${s0}+${sc} not contiguous`); if (t >= 0 && !tex.has(t)) err(`${name}/${pname}: texture ${t} missing`); at = s0 + sc; }
    if (at !== ni) err(`${name}/${pname}: material ranges cover ${at}/${ni}`);
    const mats = mtlNames(path.join(modelsRoot, dir, pname));
    const expAt = (k) => { let mat = null; for (const r of src.S) { if (r.start <= k) mat = r.mat; else break; } const m = mat !== null ? mats.get(mat) : null; return m && m.file ? m : { file: null, mode: 0 }; };
    let bad = 0;
    for (const [s0, sc, t, mode] of subs) for (let k = s0; k < s0 + sc; k += 3) {
      const got = t >= 0 ? D.T[t][0] : null, want = expAt(k);
      texChecked++; if (want.file) texTris++;
      modeTris[mode === 2 ? 'blend' : mode ? 'test' : 'opaque']++;
      if ((got !== want.file || Math.abs(mode - want.mode) > 1e-6) && bad++ === 0) err(`${name}/${pname}: triangle ${k / 3} texture ${got}/${mode} != ${want.file}/${want.mode}`);
      if (mode && t >= 0 && !D.T[t][2]) { err(`${name}/${pname}: texture ${got} uses alpha but is flagged opaque`); bad++; }
    }
    const eu = (u1 - u0) || 1, ev = (v1 - v0) || 1;
    for (let k = 0; k < nv; k++) {
      for (let j = 0; j < 3; j++) { const p = bb[j] + (pos[k * 3 + j] + 32768) / 65535 * ext[j]; maxPos = Math.max(maxPos, Math.abs(p - src.P[k * 3 + j]) / size); }
      if (src.T.length) { maxUv = Math.max(maxUv, Math.abs(u0 + (uv[k * 2] + 32768) / 65535 * eu - src.T[k * 2]), Math.abs(v0 + (uv[k * 2 + 1] + 32768) / 65535 * ev - src.T[k * 2 + 1])); }
    }
  }
  if (off !== u8.length) err(`group ${gi} ${name}: blob size ${u8.length} != parsed ${off}`);
  groups++;
});
let badTex = 0;
for (const [id, url] of tex) {
  const mm = /^data:image\/(png|jpeg);base64,(.*)$/s.exec(url);
  if (!mm) { badTex++; continue; }
  const b = Buffer.from(mm[2].slice(0, 16), 'base64');
  const ok = mm[1] === 'png' ? b.readUInt32BE(0) === 0x89504e47 : (b[0] === 0xff && b[1] === 0xd8);
  if (!ok) badTex++;
}
console.log(`groups ${groups}/${D.G.length}, parts ${parts}, textures ${tex.size}/${D.T.length} (bad ${badTex}), JS-inflate spot checks ${jsInflate}`);
console.log(`multi-material parts ${multiParts}, triangles checked for texture+alpha ${texChecked} (textured ${texTris}; ${JSON.stringify(modeTris)})`);
console.log(`max position error ${(maxPos * 100).toFixed(5)}% of model size, max uv error ${maxUv.toExponential(2)}, errors ${errs}`);
