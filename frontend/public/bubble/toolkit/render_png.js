// Headless software rasterizer: render converted OBJ(+PNG texture) meshes to a PNG grid.
// Multi-texture: each '+'-joined part keeps its own texture (auto-resolved from its sibling .mtl).
// No server/browser needed. Usage:
//   node render_png.js <out.png> <tileW> <tileH> "obj[+obj2...][::tex.png]" ...
'use strict';
const fs = require('fs'), pathMod = require('path');
const { encodePng, decodeImage } = require('./imgcodec.js');   // PNG (any depth, interlaced) / TGA

// ---- OBJ parse ----
function parseObj(txt) {
  const vs = [], vts = [], vns = [], P = [], T = [], N = [];
  for (const ln of txt.split(/\r?\n/)) {
    const q = ln.trim(); if (!q || q[0] === '#') continue; const p = q.split(/\s+/);
    if (p[0] === 'v') vs.push([+p[1], +p[2], +p[3]]); else if (p[0] === 'vt') vts.push([+p[1], +p[2]]);
    else if (p[0] === 'vn') vns.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'f') { const idx = p.slice(1).map(s => { const a = s.split('/'); return { v: +a[0] - 1, t: a[1] ? +a[1] - 1 : -1, n: a[2] ? +a[2] - 1 : -1 }; });
      for (let k = 1; k + 1 < idx.length; k++) for (const g of [idx[0], idx[k], idx[k + 1]]) { const v = vs[g.v] || [0, 0, 0]; P.push(v[0], v[1], v[2]); const t = (g.t >= 0 && vts[g.t]) ? vts[g.t] : [0, 0]; T.push(t[0], t[1]); const n = (g.n >= 0 && vns[g.n]) ? vns[g.n] : [0, 0, 1]; N.push(n[0], n[1], n[2]); } }
  }
  return { P, T, N };
}
function texFromMtl(objPath) {
  try { const mtl = objPath.replace(/\.obj$/i, '.mtl'); if (!fs.existsSync(mtl)) return null;
    const m = fs.readFileSync(mtl, 'utf8').match(/^\s*map_Kd\s+(.+)\s*$/mi); if (!m) return null;
    return pathMod.resolve(pathMod.dirname(objPath), m[1].trim()); } catch (e) { return null; }
}

// ---- render parts (each with own texture) into one tile ----
function renderTile(parts, W, H) {
  const img = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) { const g = 20 + ((Math.floor(i / W) / H) * 14) | 0; img[i * 4] = g; img[i * 4 + 1] = g + 2; img[i * 4 + 2] = g + 7; img[i * 4 + 3] = 255; }
  const zb = new Float32Array(W * H).fill(1e9);
  let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (const pt of parts) for (let i = 0; i < pt.P.length; i += 3) for (let j = 0; j < 3; j++) { const v = pt.P[i + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
  const C = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  const rad = 0.5 * Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const dist = rad * 3.0, yaw = 0.7, pitch = -0.28, cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch);
  const fov = 45 * Math.PI / 180, f = 1 / Math.tan(fov / 2), asp = W / H;
  const L = [0.4, 0.72, 0.56]; { const m = Math.hypot(...L); L[0] /= m; L[1] /= m; L[2] /= m; }
  const xf = (x, y, z) => { x -= C[0]; y -= C[1]; z -= C[2]; let x1 = x * cy + z * sy, z1 = -x * sy + z * cy; let y2 = y * cx - z1 * sx, z2 = y * sx + z1 * cx; return [x1, y2, z2]; };
  const xfN = (x, y, z) => { let x1 = x * cy + z * sy, z1 = -x * sy + z * cy; let y2 = y * cx - z1 * sx, z2 = y * sx + z1 * cx; return [x1, y2, z2]; };
  for (const pt of parts) {
    const P = pt.P, Tc = pt.T, Nc = pt.N, tex = pt.tex, tw = tex ? tex.w : 0, th = tex ? tex.h : 0;
    for (let t = 0; t < P.length; t += 9) {
      const vp = [], vw = [], vuv = [], vn = [];
      for (let k = 0; k < 3; k++) {
        const o = t + k * 3, ot = (t / 3 + k) * 2;
        const e = xf(P[o], P[o + 1], P[o + 2]); const wv = dist - e[2]; if (wv <= 0.01) { vw.push(-1); vp.push([0, 0]); vuv.push([0, 0]); vn.push([0, 0, 1]); continue; }
        vp.push([(f / asp * e[0] / wv * 0.5 + 0.5) * W, (1 - (f * e[1] / wv * 0.5 + 0.5)) * H]); vw.push(wv);
        vuv.push([Tc[ot], Tc[ot + 1]]); vn.push(xfN(Nc[o], Nc[o + 1], Nc[o + 2]));
      }
      if (vw[0] < 0 || vw[1] < 0 || vw[2] < 0) continue;
      const [p0, p1, p2] = vp, iw = [1 / vw[0], 1 / vw[1], 1 / vw[2]];
      let minx = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0]))), maxx = Math.min(W - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
      let miny = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1]))), maxy = Math.min(H - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));
      const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]); if (Math.abs(area) < 1e-6) continue;
      for (let y = miny; y <= maxy; y++) for (let x = minx; x <= maxx; x++) {
        const w0 = ((p1[0] - x) * (p2[1] - y) - (p2[0] - x) * (p1[1] - y)) / area;
        const w1 = ((p2[0] - x) * (p0[1] - y) - (p0[0] - x) * (p2[1] - y)) / area;
        const w2 = 1 - w0 - w1; if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const iwp = w0 * iw[0] + w1 * iw[1] + w2 * iw[2]; const depth = 1 / iwp;
        const di = y * W + x; if (depth >= zb[di]) continue; zb[di] = depth;
        let r, g, b;
        if (tex) {
          let u = (w0 * vuv[0][0] * iw[0] + w1 * vuv[1][0] * iw[1] + w2 * vuv[2][0] * iw[2]) / iwp;
          let v = (w0 * vuv[0][1] * iw[0] + w1 * vuv[1][1] * iw[1] + w2 * vuv[2][1] * iw[2]) / iwp;
          u -= Math.floor(u); v -= Math.floor(v);
          const tx = Math.min(tw - 1, (u * tw) | 0), ty = Math.min(th - 1, ((1 - v) * th) | 0), ti = (ty * tw + tx) * 4;
          r = tex.rgba[ti]; g = tex.rgba[ti + 1]; b = tex.rgba[ti + 2];
        } else { r = 200; g = 202; b = 210; }
        let nx = w0 * vn[0][0] + w1 * vn[1][0] + w2 * vn[2][0], ny = w0 * vn[0][1] + w1 * vn[1][1] + w2 * vn[2][1], nz = w0 * vn[0][2] + w1 * vn[1][2] + w2 * vn[2][2];
        const nm = Math.hypot(nx, ny, nz) || 1; let d = Math.abs((nx / nm) * L[0] + (ny / nm) * L[1] + (nz / nm) * L[2]); const sh = 0.4 + 0.6 * d;
        const oo = di * 4; img[oo] = Math.min(255, r * sh) | 0; img[oo + 1] = Math.min(255, g * sh) | 0; img[oo + 2] = Math.min(255, b * sh) | 0; img[oo + 3] = 255;
      }
    }
  }
  return img;
}

// ---- main ----
const [out, TW, TH, ...specs] = process.argv.slice(2);
const tileW = +TW, tileH = +TH, tiles = [];
for (const spec of specs) {
  const [objspec, texp0] = spec.split('::');
  const parts = [];
  for (const op of objspec.split('+')) {
    const m = parseObj(fs.readFileSync(op, 'utf8'));
    const tp = texp0 || texFromMtl(op); let tex = null;
    if (tp) { try { tex = decodeImage(tp); } catch (e) {} }
    parts.push({ P: m.P, T: m.T, N: m.N, tex });
  }
  const tris = parts.reduce((s, p) => s + p.P.length / 9, 0), withTex = parts.filter(p => p.tex).length;
  console.log(`  render parts=${parts.length} tris=${tris} tex=${withTex}/${parts.length}`);
  tiles.push(renderTile(parts, tileW, tileH));
}
const cols = Math.ceil(Math.sqrt(tiles.length)), rows = Math.ceil(tiles.length / cols);
const W = cols * tileW, H = rows * tileH, big = Buffer.alloc(W * H * 4, 0);
tiles.forEach((tile, i) => { const ox = (i % cols) * tileW, oy = Math.floor(i / cols) * tileH; for (let y = 0; y < tileH; y++) tile.copy(big, ((oy + y) * W + ox) * 4, y * tileW * 4, y * tileW * 4 + tileW * 4); });
fs.writeFileSync(out, encodePng(W, H, big));
console.log(`wrote ${out}  ${W}x${H}  (${tiles.length} tiles)`);
