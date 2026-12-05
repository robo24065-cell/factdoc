// Small software rasterizer for previews and thumbnails (no browser needed).
// parts: [{ pos, nrm, uv (typed arrays), idx, groups: [{ start, count, tex: {w,h,rgba}|null, mode: 'opaque'|'test'|'blend', thr }] }]
// opts: { W, H, ss (supersample), yaw, pitch, fit (padding), tint [r,g,b] 0..1 | null, tintMode 'lerp'|'add'|'none', bg [r,g,b,a] }
// Texture colour: tintMode 'lerp' -> rgb*a + tint*(1-a);  'add' -> rgb + tint*(1-a);  'none' -> rgb  (alpha then only cuts/blends)
'use strict';

function render(parts, o) {
  const ss = o.ss || 2, W = o.W * ss, H = o.H * ss;
  const col = new Float32Array(W * H * 4);          // premultiplied rgba
  const zb = new Float32Array(W * H).fill(Infinity);
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) for (let j = 0; j < 3; j++) { const v = p.pos[i + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
  if (!isFinite(mn[0])) return finish(col, W, H, ss, o);
  const C = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  const yaw = o.yaw ?? 0.6, pitch = o.pitch ?? 0.25, cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const rot = (x, y, z) => { const x1 = x * cy + z * sy, z1 = -x * sy + z * cy; return [x1, y * cp - z1 * sp, y * sp + z1 * cp]; };
  // orthographic fit: project the 8 box corners
  let ex = 0, ey = 0;
  for (const cx of [mn[0], mx[0]]) for (const cyy of [mn[1], mx[1]]) for (const cz of [mn[2], mx[2]]) { const r = rot(cx - C[0], cyy - C[1], cz - C[2]); ex = Math.max(ex, Math.abs(r[0])); ey = Math.max(ey, Math.abs(r[1])); }
  const pad = o.fit ?? 0.9, sc = Math.min(W / (2 * ex || 1), H / (2 * ey || 1)) * pad;
  const L = norm3([-0.35, 0.75, 0.55]);
  const tint = o.tint || null, tm = o.tintMode || 'none';

  const passes = [g => g.mode !== 'blend', g => g.mode === 'blend'];
  for (let pass = 0; pass < 2; pass++) for (const p of parts) {
    const n = p.pos.length / 3, sx = new Float32Array(n), syy = new Float32Array(n), sz = new Float32Array(n), rn = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const r = rot(p.pos[i * 3] - C[0], p.pos[i * 3 + 1] - C[1], p.pos[i * 3 + 2] - C[2]);
      sx[i] = W / 2 + r[0] * sc; syy[i] = H / 2 - r[1] * sc; sz[i] = -r[2];
      const q = rot(p.nrm[i * 3], p.nrm[i * 3 + 1], p.nrm[i * 3 + 2]); rn[i * 3] = q[0]; rn[i * 3 + 1] = q[1]; rn[i * 3 + 2] = q[2];
    }
    for (const g of p.groups) {
      if (!passes[pass](g)) continue;
      const tex = g.tex, blend = g.mode === 'blend', test = g.mode === 'test', thr = (g.thr ?? 0.5) * 255;
      for (let t = g.start; t < g.start + g.count; t += 3) {
        const a = p.idx[t], b = p.idx[t + 1], c = p.idx[t + 2];
        const x0 = sx[a], y0 = syy[a], x1 = sx[b], y1 = syy[b], x2 = sx[c], y2 = syy[c];
        const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
        if (Math.abs(area) < 1e-9) continue;
        const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
        const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
        for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5, py = y + 0.5;
          const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) / area, w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) / area, w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = w0 * sz[a] + w1 * sz[b] + w2 * sz[c], di = y * W + x;
          if (z >= zb[di]) continue;
          let r = 0.78, gg = 0.79, bb = 0.82, al = 1;
          if (tex) {
            const u = w0 * p.uv[a * 2] + w1 * p.uv[b * 2] + w2 * p.uv[c * 2], v = w0 * p.uv[a * 2 + 1] + w1 * p.uv[b * 2 + 1] + w2 * p.uv[c * 2 + 1];
            const s = sample(tex, u, v);
            al = s[3] / 255;
            if (test && s[3] < thr) continue;
            r = s[0] / 255; gg = s[1] / 255; bb = s[2] / 255;
            if (tint && tm !== 'none' && !blend && g.tint !== false) {   // g.tint === false: this range keeps its colours (decals)
              const k = 1 - al;
              if (tm === 'lerp') { r = r * al + tint[0] * k; gg = gg * al + tint[1] * k; bb = bb * al + tint[2] * k; }
              else { r = Math.min(1, r + tint[0] * k); gg = Math.min(1, gg + tint[1] * k); bb = Math.min(1, bb + tint[2] * k); }
            }
            if (!blend) al = 1;
          }
          let nx = w0 * rn[a * 3] + w1 * rn[b * 3] + w2 * rn[c * 3], ny = w0 * rn[a * 3 + 1] + w1 * rn[b * 3 + 1] + w2 * rn[c * 3 + 1], nz = w0 * rn[a * 3 + 2] + w1 * rn[b * 3 + 2] + w2 * rn[c * 3 + 2];
          const nl = Math.hypot(nx, ny, nz) || 1, d = Math.abs((nx * L[0] + ny * L[1] + nz * L[2]) / nl);
          const sh = 0.5 + 0.55 * d;
          r = Math.min(1, r * sh); gg = Math.min(1, gg * sh); bb = Math.min(1, bb * sh);
          const o4 = di * 4;
          if (blend) { col[o4] = r * al + col[o4] * (1 - al); col[o4 + 1] = gg * al + col[o4 + 1] * (1 - al); col[o4 + 2] = bb * al + col[o4 + 2] * (1 - al); col[o4 + 3] = al + col[o4 + 3] * (1 - al); }
          else { zb[di] = z; col[o4] = r; col[o4 + 1] = gg; col[o4 + 2] = bb; col[o4 + 3] = 1; }
        }
      }
    }
  }
  return finish(col, W, H, ss, o);
}
function sample(t, u, v) {          // bilinear, wrapped; D3D convention (v down)
  const fx = (u - Math.floor(u)) * t.w - 0.5, fy = (v - Math.floor(v)) * t.h - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0, out = [0, 0, 0, 0];
  for (const [dx, dy, wt] of [[0, 0, (1 - ax) * (1 - ay)], [1, 0, ax * (1 - ay)], [0, 1, (1 - ax) * ay], [1, 1, ax * ay]]) {
    const xx = ((x0 + dx) % t.w + t.w) % t.w, yy = ((y0 + dy) % t.h + t.h) % t.h, i = (yy * t.w + xx) * 4;
    out[0] += t.rgba[i] * wt; out[1] += t.rgba[i + 1] * wt; out[2] += t.rgba[i + 2] * wt; out[3] += t.rgba[i + 3] * wt;
  }
  return out;
}
function norm3(v) { const l = Math.hypot(...v); return v.map(c => c / l); }
function finish(col, W, H, ss, o) {    // box-filter down to the requested size, -> straight-alpha RGBA bytes over bg
  const w = o.W, h = o.H, out = Buffer.alloc(w * h * 4), bg = o.bg || [0, 0, 0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) { const k = ((y * ss + j) * W + x * ss + i) * 4; r += col[k] * (col[k + 3] ? 1 : 0); g += col[k + 1] * (col[k + 3] ? 1 : 0); b += col[k + 2] * (col[k + 3] ? 1 : 0); a += col[k + 3]; }
    const n = ss * ss; r /= n; g /= n; b /= n; a /= n;
    const ba = bg[3] / 255, oa = a + ba * (1 - a);
    const o4 = (y * w + x) * 4;
    if (oa <= 0) continue;
    out[o4] = Math.round(((r) + bg[0] / 255 * ba * (1 - a)) / oa * 255);
    out[o4 + 1] = Math.round(((g) + bg[1] / 255 * ba * (1 - a)) / oa * 255);
    out[o4 + 2] = Math.round(((b) + bg[2] / 255 * ba * (1 - a)) / oa * 255);
    out[o4 + 3] = Math.round(oa * 255);
  }
  return out;
}
// paste tiles (each w*h rgba) into a grid image
function grid(tiles, w, h, cols, bg = [34, 36, 42, 255]) {
  const rows = Math.ceil(tiles.length / cols), W = cols * w, H = rows * h, img = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) img.set(bg, i * 4);
  tiles.forEach((t, k) => {
    const ox = (k % cols) * w, oy = Math.floor(k / cols) * h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4, d = ((oy + y) * W + ox + x) * 4, a = t[s + 3] / 255;
      for (let c = 0; c < 3; c++) img[d + c] = Math.round(t[s + c] * a + img[d + c] * (1 - a));
    }
  });
  return { W, H, img };
}
module.exports = { render, grid };
