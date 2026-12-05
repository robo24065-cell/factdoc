// Render OBJ(+MTL) part lists with rast.js (alpha test from "# bf_alpha", so face decals look right) into a grid PNG.
// Usage: node render_objs.js <out.png> <tileW> <tileH> <cols> "a.obj+b.obj" ...
'use strict';
const fs = require('fs'), path = require('path');
const { render, grid } = require('./rast.js');
const { encodePng, decodeImage } = require('./imgcodec.js');
const imgCache = new Map();
function img(p) { if (!imgCache.has(p)) { let r = null; try { const d = decodeImage(p); r = { w: d.w, h: d.h, rgba: d.rgba }; } catch (e) { r = null; } imgCache.set(p, r); } return imgCache.get(p); }
function readObj(file) {
  const txt = fs.readFileSync(file, 'utf8'), P = [], T = [], N = [], I = [], S = [];
  for (const ln of txt.split(/\r?\n/)) {
    if (ln.startsWith('v ')) { const q = ln.split(/\s+/); P.push(+q[1], +q[2], +q[3]); }
    else if (ln.startsWith('vt ')) { const q = ln.split(/\s+/); T.push(+q[1], 1 - +q[2]); }   // back to D3D v
    else if (ln.startsWith('vn ')) { const q = ln.split(/\s+/); N.push(+q[1], +q[2], +q[3]); }
    else if (ln.startsWith('f ')) { const q = ln.split(/\s+/).slice(1).map(s => parseInt(s, 10) - 1); for (let k = 1; k + 1 < q.length; k++) I.push(q[0], q[k], q[k + 1]); }
    else if (ln.startsWith('usemtl ')) S.push({ mat: ln.slice(7).trim(), start: I.length });
  }
  const mats = new Map(), mtl = file.replace(/\.obj$/i, '.mtl');
  if (fs.existsSync(mtl)) { let cur = null; for (const l of fs.readFileSync(mtl, 'utf8').split(/\r?\n/)) { const m = /^\s*(newmtl|map_Kd|# bf_alpha)\s+(.+?)\s*$/.exec(l); if (!m) continue; if (m[1] === 'newmtl') { cur = { tex: null, mode: 'opaque', thr: 0.5 }; mats.set(m[2], cur); } else if (cur && m[1] === 'map_Kd') cur.tex = path.resolve(path.dirname(file), m[2]); else if (cur) { const q = m[2].split(/\s+/); cur.mode = q[0]; cur.thr = +q[1] || 0.5; } } }
  const ranges = S.length ? S : [{ mat: [...mats.keys()][0], start: 0 }];
  const groups = ranges.map((r, k) => { const end = k + 1 < ranges.length ? ranges[k + 1].start : I.length, mt = mats.get(r.mat) || [...mats.values()][0] || { tex: null, mode: 'opaque' }; return { start: r.start, count: end - r.start, tex: mt.tex ? img(mt.tex) : null, mode: mt.mode, thr: mt.thr }; });
  return { pos: Float32Array.from(P), nrm: Float32Array.from(N), uv: Float32Array.from(T), idx: Uint32Array.from(I), groups };
}
let [out, tw, th, cols, ...specs] = process.argv.slice(2);
if (specs.length === 1 && specs[0].startsWith('@')) specs = fs.readFileSync(specs[0].slice(1), 'utf8').split(/\r?\n/).filter(Boolean);   // @list.txt: one spec per line
const tiles = specs.map(s => render(s.split('+').filter(Boolean).map(readObj), { W: +tw, H: +th, ss: 2, yaw: 0.5, pitch: 0.15 }));
const g = grid(tiles, +tw, +th, +cols);
fs.writeFileSync(out, encodePng(g.W, g.H, g.img));
console.log(`wrote ${out} ${g.W}x${g.H} (${tiles.length} tiles)`);
