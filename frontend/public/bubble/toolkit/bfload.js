// Shared loader for Bubble Fighter packs: open every pack once, look up entries by path, resolve a mesh's
// texture the same way convert_all.js does (nearest folder, then exact extension), decode meshes and images.
'use strict';
const fs = require('fs'), path = require('path');
const { openPack, closePack } = require('./pkn.js');
const { decodeEntry } = require('./codec.js');
const { parseMsh, applyMatrix } = require('./msh2obj.js');
const { decodeDDS } = require('./dds2png.js');
const { decodePng, decodeTGA } = require('./imgcodec.js');

const PACKS = 'G:\\내 드라이브\\BubbleFighter\\BubbleFighter\\Packs';
const TEX = new Set(['png', 'dds', 'tga', 'jpg', 'bmp']);
const norm = s => s.replace(/\\/g, '/');
const ext = s => (s.split('.').pop() || '').toLowerCase();

function openAll(dir = PACKS) {
  const packs = [], byPath = new Map(), texByFull = new Map(), texByStem = new Map();
  for (const pf of fs.readdirSync(dir).filter(n => /\.pkn$/i.test(n)).sort()) {
    let pk; try { pk = openPack(path.join(dir, pf)); } catch (e) { continue; }
    packs.push(pk);
    for (const e of pk.entries) {
      const n = norm(e.name), c = { pk, e, name: n };
      if (!byPath.has(n.toLowerCase())) byPath.set(n.toLowerCase(), c);
      if (TEX.has(ext(n))) {
        const base = n.split('/').pop().toLowerCase(), stem = base.replace(/\.[^.]+$/, '');
        if (!texByFull.has(base)) texByFull.set(base, []); texByFull.get(base).push(c);
        if (!texByStem.has(stem)) texByStem.set(stem, []); texByStem.get(stem).push(c);
      }
    }
  }
  const sharedDirs = (a, b) => { const x = a.toLowerCase().split('/'), y = b.toLowerCase().split('/'); let k = 0; while (k < x.length - 1 && k < y.length - 1 && x[k] === y[k]) k++; return k; };
  function findTexture(meshName, ref) {
    const base = ref.split(/[\/\\]/).pop().toLowerCase(), stem = base.replace(/\.[^.]+$/, '');
    const exact = texByFull.get(base) || [], loose = texByStem.get(stem) || [];
    let best = null, bestScore = -1;
    for (const c of [...exact, ...loose]) { const s = sharedDirs(meshName, c.name) * 2 + (exact.includes(c) ? 1 : 0); if (s > bestScore) { best = c; bestScore = s; } }
    return best;
  }
  const read = (c) => decodeEntry(c.pk, c.e);
  const get = (p) => byPath.get(norm(p).toLowerCase()) || null;
  const imgCache = new Map();
  // -> { w, h, rgba } or null
  function image(c) {
    const k = c.name.toLowerCase();
    if (imgCache.has(k)) return imgCache.get(k);
    let r = null;
    try {
      const d = read(c), x = ext(c.name);
      const t = x === 'dds' ? decodeDDS(d) : x === 'tga' ? decodeTGA(d) : (x === 'png' && d.readUInt32BE(0) === 0x89504e47) ? decodePng(d) : null;
      if (t) r = { w: t.w || t.width, h: t.h || t.height, rgba: t.rgba };
    } catch (e) { r = null; }
    imgCache.set(k, r);
    return r;
  }
  // mesh path -> parsed mesh with the node matrix applied (unless raw)
  function mesh(c, { raw = false } = {}) { const m = parseMsh(read(c)); if (!raw) applyMatrix(m); return m; }
  const close = () => { for (const pk of packs) closePack(pk); };
  return { packs, byPath, get, read, findTexture, image, mesh, close, texByFull, texByStem };
}

// parsed mesh -> flat typed arrays + one draw group per subset
function meshArrays(m) {
  const n = m.verts.length, pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  m.verts.forEach((v, i) => { pos.set(v.p, i * 3); nrm.set(v.n, i * 3); uv[i * 2] = v.uv[0]; uv[i * 2 + 1] = v.uv[1]; });
  return { pos, nrm, uv, idx: Uint32Array.from(m.idx) };
}

module.exports = { openAll, meshArrays, norm, ext, PACKS };
