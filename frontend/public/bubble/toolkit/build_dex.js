// build_dex.js — build the offline model-collection viewer ("모델 도감") from the converted OBJ tree.
// Output: <outDir>/<htmlName> (app + embedded catalog) and <outDir>/dex_data/ (geometry/texture chunks + thumbnail sheets).
// Data files are plain <script> chunks + PNG sheets, so the page works when double-clicked (file://), no server needed.
//
// Usage: node build_dex.js <modelsRoot> <outDir> <template.html> <htmlName> [--limit N] [--dry]
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { decodePng, decodeTGA, encodePng } = require('./imgcodec.js');

const args = process.argv.slice(2);
const [modelsRoot, outDir, templatePath, htmlName] = args;
const LIMIT = args.includes('--limit') ? +args[args.indexOf('--limit') + 1] : Infinity;   // groups per category (quick tests)
const DRY = args.includes('--dry');
if (!modelsRoot || (!DRY && !htmlName)) { console.log('usage: node build_dex.js <modelsRoot> <outDir> <template.html> <htmlName> [--limit N] [--dry]'); process.exit(1); }
const DATA = path.join(outDir || '.', 'dex_data');
const nat = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

// ---------------------------------------------------------------- OBJ / MTL
function readObj(file) {
  const txt = fs.readFileSync(file, 'utf8');
  const P = [], T = [], N = [], I = [], S = [];   // S: material ranges [{mat, start}] (start in index units)
  let p0 = 0; const len = txt.length;
  while (p0 < len) {
    let p1 = txt.indexOf('\n', p0); if (p1 < 0) p1 = len;
    const c0 = txt.charCodeAt(p0), c1 = txt.charCodeAt(p0 + 1);
    if (c0 === 118) {                       // v / vt / vn
      const q = txt.substring(p0, p1).trim().split(/\s+/);
      if (c1 === 32) P.push(+q[1], +q[2], +q[3]); else if (c1 === 116) T.push(+q[1], +q[2]); else if (c1 === 110) N.push(+q[1], +q[2], +q[3]);
    } else if (c0 === 102 && c1 === 32) {   // f a/a/a b/b/b c/c/c  (the converter writes identical v/vt/vn indices)
      const q = txt.substring(p0, p1).trim().split(/\s+/), a = [];
      for (let k = 1; k < q.length; k++) a.push(parseInt(q[k], 10) - 1);
      for (let k = 1; k + 1 < a.length; k++) I.push(a[0], a[k], a[k + 1]);
    } else if (c0 === 117 && txt.startsWith('usemtl ', p0)) {
      S.push({ mat: txt.substring(p0 + 7, p1).trim(), start: I.length });
    }
    p0 = p1 + 1;
  }
  const v = P.length / 3;
  while (T.length < v * 2) T.push(0);
  while (N.length < v * 3) N.push(0, 0, 1);
  for (const i of I) if (i < 0 || i >= v) throw new Error('bad index in ' + file);
  return { v, P, T, N, I, S };
}
// material name -> { tex: absolute texture path | null, mode }
// mode: 0 opaque, 0<m<1 alpha test (discard below m), 2 alpha blended — from the converter's "# bf_alpha" line
function mtlTextures(objFile) {
  const mtl = objFile.replace(/\.obj$/i, '.mtl'), out = new Map();
  if (!fs.existsSync(mtl)) return out;
  let cur = null;
  for (const ln of fs.readFileSync(mtl, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(newmtl|map_Kd|# bf_alpha)\s+(.+?)\s*$/.exec(ln);
    if (!m || (m[1] !== 'newmtl' && cur === null)) continue;
    if (m[1] === 'newmtl') { cur = { tex: null, mode: 0 }; out.set(m[2], cur); }
    else if (m[1] === 'map_Kd') { if (!cur.tex) cur.tex = path.resolve(path.dirname(objFile), m[2]); }
    else { const q = m[2].split(/\s+/); cur.mode = q[0] === 'blend' ? 2 : q[0] === 'test' ? Math.min(0.999, Math.max(0.001, +q[1] || 0.5)) : 0; }
  }
  return out;
}
function mtlTexture(objFile) { for (const t of mtlTextures(objFile).values()) if (t.tex) return t.tex; return null; }
function partSubs(o, mats) {              // [[indexStart, indexCount, texId, mode]], neighbouring ranges with one texture+mode merged
  const ranges = o.S.length && o.S[0].start === 0 ? o.S.slice() : [{ mat: null, start: 0 }, ...o.S];
  const subs = [];
  ranges.forEach((r, k) => {
    const end = k + 1 < ranges.length ? ranges[k + 1].start : o.I.length;
    if (end <= r.start) return;
    const mt = r.mat !== null ? mats.get(r.mat) : null;
    const tid = mt ? texId(mt.tex) : -1, mode = tid >= 0 ? mt.mode : 0;
    if (tid >= 0 && mode) texList[tid].needsAlpha = true;
    const last = subs[subs.length - 1];
    if (last && last[2] === tid && last[3] === mode && last[0] + last[1] === r.start) last[1] += end - r.start;
    else subs.push([r.start, end - r.start, tid, mode]);
  });
  if (!subs.length) subs.push([0, 0, -1, 0]);
  return subs;
}

// ---------------------------------------------------------------- walk + classify
const objs = [];
(function walk(d) {
  for (const n of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, n.name);
    if (n.isDirectory()) { if (n.name !== '_tex') walk(p); } else if (/\.obj$/i.test(n.name)) objs.push(path.relative(modelsRoot, p).replace(/\\/g, '/'));
  }
})(modelsRoot);

const MAIN = new Set(['bazzi', 'dao', 'dizni', 'ethi', 'kephi', 'lavi', 'leo', 'lili', 'lucy', 'lxbazzi', 'lxlavi', 'lxmarid', 'lxuni', 'marid', 'mos', 'rhea', 'su', 'twotop', 'uni', 'mudada', 'avatar']);
const WT = { rifle: 'rifle', shotgun: 'shotgun', sniperrifle: 'sniper', sniper: 'sniper', pistol: 'pistol', hammer: 'hammer', grenade: 'grenade', machinegun: 'mg' };
const wtype = (name) => WT[name.replace(/[0-9_].*$/, '').toLowerCase()] || 'special';
function ctype(name) {
  const n = name.toLowerCase();
  if (n.startsWith('pet_')) return 'pet';
  if (/zombie|boss/.test(n)) return 'zombie';
  if (n.startsWith('npc_') || n.startsWith('aos_')) return 'npc';
  if (MAIN.has(n)) return 'main';
  return 'special';
}
function classify(rel) {
  const s = rel.split('/');
  if (s[0] === 'Models' && s[1] === 'Weapon') return { key: s.slice(0, 3).join('/'), cat: 'w', sub: wtype(s[2]) };
  if (s[0] === 'Models' && s[1] === 'Characters') return { key: s.slice(0, 3).join('/'), cat: 'c', sub: ctype(s[2]) };
  if (s[0] === 'NpcMode') return { key: s.slice(0, 4).join('/'), cat: 'c', sub: 'npcmode' };
  if (s[0] === 'Models' && s[1] === 'SlotItem') return { key: s.slice(0, -1).join('/'), cat: 'i', sub: null };
  if (s[0] === 'Models' && s[1] === 'Map') return { key: rel, cat: 'm', sub: null };
  if (s[0] === 'Scenes') return { key: rel, cat: 'm', sub: 'scene' };
  if (s[0] === 'Effects') return { key: rel, cat: 'm', sub: 'gimmick' };
  return { key: rel, cat: 'e', sub: 'etc' };
}
const groupsMap = new Map();
for (const rel of objs) {
  const c = classify(rel);
  if (!groupsMap.has(c.key)) groupsMap.set(c.key, { key: c.key, cat: c.cat, sub: c.sub, files: [] });
  groupsMap.get(c.key).files.push(rel);
}
const ITEM_RX = [['head', /^k(head|face|eye|mask|ear|mouth|nose|hair)/i], ['body', /^k(body|neck|pelvic|tail|back|chest|waist|spine|wing)/i], ['limb', /^k(wrist|elbow|lower|upper|hand|foot|knee|shoulder|arm|leg|ankle|calf|thigh)/i]];
const SET_RX = /^(head|face|arml|armr|body|bodyu|bodyd|handl|handr|feet|legs|eyebrow)$/i;
function itemSub(files) {
  const names = files.map(f => path.basename(f, '.obj'));
  if (names.filter(n => SET_RX.test(n)).length >= 3) return 'set';
  const cnt = {};
  for (const n of names) { const hit = ITEM_RX.find(([, rx]) => rx.test(n)); const k = hit ? hit[0] : 'etc'; cnt[k] = (cnt[k] || 0) + 1; }
  return Object.entries(cnt).sort((a, b) => b[1] - a[1])[0][0];
}
const CAT_ORDER = ['w', 'c', 'i', 'm', 'e'];
const SUB_ORDER = {
  w: ['rifle', 'shotgun', 'sniper', 'pistol', 'mg', 'hammer', 'grenade', 'special'],
  c: ['main', 'special', 'zombie', 'npc', 'npcmode', 'pet'],
  i: ['head', 'body', 'limb', 'set', 'etc'],
  m: ['bnb', 'piece', 'scene', 'gimmick'],
  e: ['etc'],
};
const groups = [...groupsMap.values()];
for (const g of groups) {
  g.files.sort(nat);
  if (g.cat === 'i') g.sub = itemSub(g.files);
  if (g.cat === 'm' && !g.sub) { const t = mtlTexture(path.join(modelsRoot, g.files[0])); g.sub = t && /^bnb_/i.test(path.basename(t)) ? 'bnb' : 'piece'; }
}
groups.sort((a, b) => (CAT_ORDER.indexOf(a.cat) - CAT_ORDER.indexOf(b.cat)) || (SUB_ORDER[a.cat].indexOf(a.sub) - SUB_ORDER[b.cat].indexOf(b.sub)) || nat(a.key, b.key));

if (DRY) {
  const tally = {}; for (const g of groups) { const k = g.cat + '/' + g.sub; tally[k] = (tally[k] || 0) + 1; }
  console.log('groups', groups.length, tally);
  for (const sub of SUB_ORDER.c) console.log(`\n[c/${sub}]`, groups.filter(g => g.cat === 'c' && g.sub === sub).map(g => g.key.split('/').pop()).join(', '));
  const pre = {}; for (const g of groups.filter(g => g.cat === 'w')) { const p = g.key.split('/')[2].replace(/[0-9_].*$/, '').toLowerCase(); pre[p] = (pre[p] || 0) + 1; }
  console.log('\n[w prefixes]', Object.entries(pre).sort((a, b) => b[1] - a[1]).map(x => x.join(':')).join(' '));
  console.log('\n[w/special]', groups.filter(g => g.cat === 'w' && g.sub === 'special').map(g => g.key.split('/').pop()).join(', '));
  process.exit(0);
}
let work = groups;
if (isFinite(LIMIT)) { const per = {}; work = groups.filter(g => (per[g.cat] = (per[g.cat] || 0) + 1) <= LIMIT); }
fs.mkdirSync(DATA, { recursive: true });
for (const f of fs.readdirSync(DATA)) if (/^[gts]\d+\.(js|png)$/.test(f)) fs.unlinkSync(path.join(DATA, f));   // stale chunks from older builds

// ---------------------------------------------------------------- textures
const texIds = new Map(), texList = [];          // abs path -> id ; {file, abs, alpha, opaque, decoded, w, h}
const cache = new Map(); let cacheBytes = 0; const CACHE_MAX = 768 * 1048576;
function loadImage(abs) {
  if (cache.has(abs)) { const v = cache.get(abs); cache.delete(abs); cache.set(abs, v); return v; }   // LRU touch
  let img = null;
  try { const b = fs.readFileSync(abs); img = /\.tga$/i.test(abs) ? decodeTGA(b) : (b.readUInt32BE(0) === 0x89504e47 ? decodePng(b) : null); } catch (e) { img = null; }
  cache.set(abs, img); cacheBytes += img ? img.rgba.length : 0;
  for (const [k, v] of cache) { if (cacheBytes <= CACHE_MAX) break; if (k === abs) continue; cacheBytes -= v ? v.rgba.length : 0; cache.delete(k); }
  return img;
}
function texId(abs) {
  if (!abs || !fs.existsSync(abs)) return -1;
  if (texIds.has(abs)) return texIds.get(abs);
  const img = loadImage(abs);
  let alpha = 0, opaque = 1, w = 0, h = 0;
  if (img) {                               // alpha test only when the channel really cuts (some pixels kept, some dropped)
    let lo = 0, hi = 0, part = 0; const n = img.w * img.h;
    for (let k = 3; k < n * 4; k += 4) { const a = img.rgba[k]; if (a < 128) lo++; else hi++; if (a !== 255) part++; }
    alpha = lo > 0 && hi > 0 ? 1 : 0; opaque = part === 0 ? 1 : 0; w = img.w; h = img.h;
  }
  const id = texList.length;
  texList.push({ file: path.basename(abs), abs, alpha, opaque, decoded: !!img, w, h, needsAlpha: false });
  texIds.set(abs, id); return id;
}

// ---------------------------------------------------------------- thumbnail rasterizer
const TS = 128, SS = 2, RS = TS * SS;
const SHEET_COLS = 16, SHEET_ROWS = 16, PER_SHEET = SHEET_COLS * SHEET_ROWS;
const PITCH = 0.3;                       // camera slightly above, looking down (same convention as the viewer)
function viewYaw(parts) {                // side view for long-in-z models (weapons), 3/4 front view otherwise
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let k = 0; k < p.P.length; k += 3) for (let j = 0; j < 3; j++) { const v = p.P[k + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
  if (!isFinite(mn[0])) return 0.62;
  return (mx[2] - mn[2]) > 1.3 * (mx[0] - mn[0]) ? -Math.PI / 2 + 0.5 : 0.62;
}
function renderThumb(parts, yaw) {
  const img = new Float32Array(RS * RS * 4), zb = new Float32Array(RS * RS).fill(Infinity);
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let k = 0; k < p.P.length; k += 3) for (let j = 0; j < 3; j++) { const v = p.P[k + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
  if (!isFinite(mn[0])) return new Uint8ClampedArray(TS * TS * 4);
  const C = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  const rad = 0.5 * Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const fov = 34 * Math.PI / 180, f = 1 / Math.tan(fov / 2), dist = rad / Math.sin(fov / 2) * 1.02;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(PITCH), sx = Math.sin(PITCH);
  let L = [0.45, 0.75, 0.55]; { const m = Math.hypot(...L); L = L.map(x => x / m); }
  const proj = parts.map((p) => {
    const n = p.v, SX = new Float32Array(n), SY = new Float32Array(n), W = new Float32Array(n), NX = new Float32Array(n), NY = new Float32Array(n), NZ = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const x = p.P[k * 3] - C[0], y = p.P[k * 3 + 1] - C[1], z = p.P[k * 3 + 2] - C[2];
      const x1 = x * cy + z * sy, z1 = -x * sy + z * cy, y2 = y * cx - z1 * sx, z2 = y * sx + z1 * cx;
      const w = dist - z2; W[k] = w;
      SX[k] = (f * x1 / w * 0.5 + 0.5) * RS; SY[k] = (1 - (f * y2 / w * 0.5 + 0.5)) * RS;
      const nx = p.N[k * 3], ny = p.N[k * 3 + 1], nz = p.N[k * 3 + 2];
      const a1 = nx * cy + nz * sy, c1 = -nx * sy + nz * cy; NX[k] = a1; NY[k] = ny * cx - c1 * sx; NZ[k] = ny * sx + c1 * cx;
    }
    return { p, SX, SY, W, NX, NY, NZ };
  });
  // pass 0: opaque + alpha-tested ranges (z-buffered); pass 1: blended ranges composited over them (no z write)
  for (const pass of [0, 1]) for (const { p, SX, SY, W, NX, NY, NZ } of proj) for (const [s0, sc, tid, mode] of p.subs) {
    if ((mode === 2) !== (pass === 1)) continue;
    const tex = tid >= 0 ? texList[tid] : null, timg = tex && tex.decoded ? loadImage(tex.abs) : null;
    const cut = mode > 0 && mode < 1 ? mode * 255 : -1;
    for (let t = s0; t < s0 + sc; t += 3) {
      const i0 = p.I[t], i1 = p.I[t + 1], i2 = p.I[t + 2];
      if (W[i0] <= 1e-4 || W[i1] <= 1e-4 || W[i2] <= 1e-4) continue;
      const x0 = SX[i0], y0 = SY[i0], x1 = SX[i1], y1 = SY[i1], x2 = SX[i2], y2 = SY[i2];
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0); if (Math.abs(area) < 1e-9) continue;
      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(RS - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(RS - 1, Math.ceil(Math.max(y0, y1, y2)));
      const iw0 = 1 / W[i0], iw1 = 1 / W[i1], iw2 = 1 / W[i2];
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5, py = y + 0.5;
        const b0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) / area, b1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) / area, b2 = 1 - b0 - b1;
        if (b0 < 0 || b1 < 0 || b2 < 0) continue;
        const iw = b0 * iw0 + b1 * iw1 + b2 * iw2, depth = 1 / iw, di = y * RS + x;
        if (depth >= zb[di]) continue;
        let r = 205, g = 207, bb = 214, a = 1;
        if (timg) {
          let u = (b0 * p.T[i0 * 2] * iw0 + b1 * p.T[i1 * 2] * iw1 + b2 * p.T[i2 * 2] * iw2) / iw;
          let v = (b0 * p.T[i0 * 2 + 1] * iw0 + b1 * p.T[i1 * 2 + 1] * iw1 + b2 * p.T[i2 * 2 + 1] * iw2) / iw;
          u -= Math.floor(u); v -= Math.floor(v);
          const tx = Math.min(timg.w - 1, (u * timg.w) | 0), ty = Math.min(timg.h - 1, ((1 - v) * timg.h) | 0), ti = (ty * timg.w + tx) * 4;
          if (timg.rgba[ti + 3] < cut) continue;
          if (pass === 1) { a = timg.rgba[ti + 3] / 255; if (a <= 0) continue; }
          r = timg.rgba[ti]; g = timg.rgba[ti + 1]; bb = timg.rgba[ti + 2];
        }
        const nx = b0 * NX[i0] + b1 * NX[i1] + b2 * NX[i2], ny = b0 * NY[i0] + b1 * NY[i1] + b2 * NY[i2], nz = b0 * NZ[i0] + b1 * NZ[i1] + b2 * NZ[i2];
        const nm = Math.hypot(nx, ny, nz) || 1, d = Math.abs((nx * L[0] + ny * L[1] + nz * L[2]) / nm), sh = 0.46 + 0.62 * d;
        const o = di * 4, cr = Math.min(255, r * sh), cg = Math.min(255, g * sh), cb = Math.min(255, bb * sh);
        if (pass === 0) { zb[di] = depth; img[o] = cr; img[o + 1] = cg; img[o + 2] = cb; img[o + 3] = 255; }
        else {                                   // "over" onto what is already there (straight alpha)
          const da = img[o + 3] / 255, oa = a + da * (1 - a);
          img[o] = (cr * a + img[o] * da * (1 - a)) / oa; img[o + 1] = (cg * a + img[o + 1] * da * (1 - a)) / oa; img[o + 2] = (cb * a + img[o + 2] * da * (1 - a)) / oa;
          img[o + 3] = oa * 255;
        }
      }
    }
  }
  const out = new Uint8ClampedArray(TS * TS * 4);         // alpha-weighted 2x2 downsample
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) { const o = ((y * SS + dy) * RS + x * SS + dx) * 4, al = img[o + 3]; r += img[o] * al; g += img[o + 1] * al; b += img[o + 2] * al; a += al; }
    const o = (y * TS + x) * 4;
    if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a / (SS * SS); }
  }
  return out;
}

// ---------------------------------------------------------------- default part visibility
function setVisibility(parts) {
  // one instance per part name: the shallowest (then first by name); nested variants start hidden
  const best = new Map();
  for (const p of parts) {
    const b = path.basename(p.rel).toLowerCase(), dep = p.rel.split('/').length;
    const cur = best.get(b); if (!cur || dep < cur.dep) best.set(b, { p, dep });
  }
  for (const p of parts) p.vis = best.get(path.basename(p.rel).toLowerCase()).p === p ? 1 : 0;
  const shown = new Set(parts.filter(p => p.vis).map(p => path.basename(p.rel).toLowerCase()));
  for (const p of parts) {
    const b = path.basename(p.rel).toLowerCase();
    if (b === 'body.obj' && (shown.has('bodyu.obj') || shown.has('bodyd.obj'))) p.vis = 0;     // alternative one-piece body
    if (b === 'gunr.obj' && shown.has('gun.obj')) p.vis = 0;                                     // second-hand copy
    if (/collision/.test(b)) p.vis = 0;
  }
  if (!parts.some(p => p.vis)) parts.forEach(p => p.vis = 1);
}

// ---------------------------------------------------------------- build geometry + thumbnails
const CHUNK_CHARS = 2.5e6;
let gChunk = {}, gChunkChars = 0, gChunkIdx = 0;
function flushG() { if (!Object.keys(gChunk).length) return; fs.writeFileSync(path.join(DATA, 'g' + String(gChunkIdx).padStart(3, '0') + '.js'), 'BFDEX.g(' + gChunkIdx + ',' + JSON.stringify(gChunk) + ');\n'); gChunk = {}; gChunkChars = 0; gChunkIdx++; }
let sheet = null, sheetIdx = 0, sheetFill = 0;
function flushSheet() { if (!sheet || !sheetFill) return; const rows = Math.ceil(sheetFill / SHEET_COLS), W = SHEET_COLS * TS, H = rows * TS; fs.writeFileSync(path.join(DATA, 's' + String(sheetIdx).padStart(2, '0') + '.png'), encodePng(W, H, sheet.subarray(0, W * H * 4))); sheetIdx++; sheet = null; }
const q16 = (v, mn, ext) => { const q = Math.round((v - mn) / ext * 65535) - 32768; return q < -32768 ? -32768 : q > 32767 ? 32767 : q; };
const r7 = (x) => +x.toPrecision(10);   // keep the quantization frame (bbox / uv range) exact enough for float32
let maxPosErr = 0, maxUvErr = 0;

const catalog = [];
let visTris = 0, allTris = 0, rawBytes = 0, zBytes = 0, multiParts = 0;
const t0 = Date.now();
work.forEach((g, gi) => {
  const parts = g.files.map(rel => {
    const abs = path.join(modelsRoot, rel), o = readObj(abs);
    o.rel = rel; o.subs = partSubs(o, mtlTextures(abs));
    // main texture (labels/search): the one covering the most triangles
    const main = o.subs.filter(s => s[2] >= 0).sort((a, b) => b[1] - a[1])[0];
    o.tex = main ? main[2] : -1;
    if (o.subs.length > 1) multiParts++;
    return o;
  });
  const dir = g.key === g.files[0] ? path.posix.dirname(g.files[0]) : g.key;     // folder used for Blender paths
  for (const p of parts) p.name = p.rel.slice(dir.length + 1);
  setVisibility(parts);
  // group bbox over ALL parts (one quantization frame, so toggling parts never shifts anything)
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let k = 0; k < p.P.length; k += 3) for (let j = 0; j < 3; j++) { const v = p.P[k + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
  if (!isFinite(mn[0])) { mn.fill(0); mx.fill(1); }
  const bb = [...mn, ...mx].map(r7), ext = [0, 1, 2].map(j => (bb[3 + j] - bb[j]) || 1);
  // blob per part: pos Int16[v*3] | nrm Int8[v*3 (+1 pad)] | uv Int16[v*2] | idx Uint16[i]
  const pmeta = [], bufs = [];
  for (const p of parts) {
    let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
    for (let k = 0; k < p.v; k++) { const u = p.T[k * 2], v = p.T[k * 2 + 1]; if (u < umin) umin = u; if (u > umax) umax = u; if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
    if (!isFinite(umin)) { umin = vmin = 0; umax = vmax = 1; }
    const uvr = [umin, vmin, umax, vmax].map(r7), eu = (uvr[2] - uvr[0]) || 1, ev = (uvr[3] - uvr[1]) || 1;
    const pos = new Int16Array(p.v * 3), nrm = new Int8Array(p.v * 3 + (p.v * 3) % 2), uv = new Int16Array(p.v * 2), idx = new Uint16Array(p.I);
    for (let k = 0; k < p.v; k++) {
      for (let j = 0; j < 3; j++) {
        pos[k * 3 + j] = q16(p.P[k * 3 + j], bb[j], ext[j]);
        nrm[k * 3 + j] = Math.max(-127, Math.min(127, Math.round(p.N[k * 3 + j] * 127)));
        const back = bb[j] + (pos[k * 3 + j] + 32768) / 65535 * ext[j]; maxPosErr = Math.max(maxPosErr, Math.abs(back - p.P[k * 3 + j]) / Math.max(...ext));
      }
      uv[k * 2] = q16(p.T[k * 2], uvr[0], eu); uv[k * 2 + 1] = q16(p.T[k * 2 + 1], uvr[1], ev);
      maxUvErr = Math.max(maxUvErr, Math.abs(uvr[0] + (uv[k * 2] + 32768) / 65535 * eu - p.T[k * 2]), Math.abs(uvr[1] + (uv[k * 2 + 1] + 32768) / 65535 * ev - p.T[k * 2 + 1]));
    }
    bufs.push(Buffer.from(pos.buffer), Buffer.from(nrm.buffer), Buffer.from(uv.buffer), Buffer.from(idx.buffer));
    // [9] = material ranges [start, count, texId, mode], stored unless the part is one opaque range
    pmeta.push([p.name, p.v, p.I.length, p.tex, p.vis, ...uvr, ...(p.subs.length > 1 || p.subs[0][3] ? [p.subs] : [])]);
    allTris += p.I.length / 3; if (p.vis) visTris += p.I.length / 3;
  }
  const blob = Buffer.concat(bufs), z = zlib.deflateSync(blob, { level: 9 }), b64 = z.toString('base64');
  rawBytes += blob.length; zBytes += z.length;
  if (gChunkChars + b64.length > CHUNK_CHARS && gChunkChars > 0) flushG();
  gChunk[catalog.length] = b64; gChunkChars += b64.length;
  const gc = gChunkIdx;
  // thumbnail
  const vparts = parts.filter(p => p.vis), yaw = viewYaw(vparts);
  if (!sheet) { sheet = new Uint8ClampedArray(SHEET_COLS * TS * SHEET_ROWS * TS * 4); sheetFill = 0; }
  const th = renderThumb(vparts, yaw);
  const cell = sheetFill, cxp = (cell % SHEET_COLS) * TS, cyp = Math.floor(cell / SHEET_COLS) * TS, SW = SHEET_COLS * TS;
  for (let y = 0; y < TS; y++) sheet.set(th.subarray(y * TS * 4, (y + 1) * TS * 4), ((cyp + y) * SW + cxp) * 4);
  const shIdx = sheetIdx; sheetFill++;
  if (sheetFill >= PER_SHEET) flushSheet();
  // labels
  const tStem = (p) => p && p.tex >= 0 ? texList[p.tex].file.replace(/\.[^.]+$/, '').replace(/^.*__/, '') : '';   // drop the "Folder__" prefix of renamed duplicates
  const primary = vparts[0] || parts[0], hidden = parts.length - vparts.length;
  let name, detail;
  if (g.cat === 'w') { name = g.key.split('/').pop(); detail = tStem(primary); }
  else if (g.cat === 'c') { name = g.key.split('/').pop(); detail = `파츠 ${vparts.length}개` + (hidden ? ` · 숨김 ${hidden}` : ''); }
  else if (g.cat === 'i') { name = g.key.split('/').pop(); const st = tStem(primary); detail = parts.map(p => path.basename(p.name, '.obj')).join(', ') + (st && st !== name ? ' · ' + st : ''); }
  else { name = path.basename(g.key, '.obj'); detail = tStem(primary); }
  catalog.push([g.cat, g.sub, name, detail, dir, gc, shIdx, cell, bb, +yaw.toFixed(4), pmeta]);
  if ((gi + 1) % 200 === 0) console.log(`  ${gi + 1}/${work.length}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
});
flushG(); flushSheet();

// ---------------------------------------------------------------- texture chunks
const T = [];
let tChunk = {}, tChars = 0, tIdx = 0, flattened = 0, converted = 0;
function flushT() { if (!Object.keys(tChunk).length) return; fs.writeFileSync(path.join(DATA, 't' + String(tIdx).padStart(3, '0') + '.js'), 'BFDEX.t(' + tIdx + ',' + JSON.stringify(tChunk) + ');\n'); tChunk = {}; tChars = 0; tIdx++; }
texList.forEach((t) => {
  let bytes, mime = 'png';
  const isTga = /\.tga$/i.test(t.abs), isJpg = /\.jpe?g$/i.test(t.abs);
  const flatten = t.decoded && !t.opaque && !t.needsAlpha;   // alpha nobody uses: drop it so the browser cannot black out the colours
  if (t.decoded && (isTga || flatten)) {
    const img = loadImage(t.abs), rgba = Buffer.from(img.rgba);
    if (flatten) { for (let k = 3; k < rgba.length; k += 4) rgba[k] = 255; flattened++; }
    bytes = encodePng(img.w, img.h, rgba, 6); if (isTga) converted++;
  } else { bytes = fs.readFileSync(t.abs); if (isJpg) mime = 'jpeg'; }
  const url = 'data:image/' + mime + ';base64,' + bytes.toString('base64');
  if (tChars + url.length > CHUNK_CHARS && tChars > 0) flushT();
  tChunk[T.length] = url; tChars += url.length;
  T.push([t.file, tIdx, t.needsAlpha ? 1 : 0]);
});
flushT();

// ---------------------------------------------------------------- html
const counts = {}; for (const c of catalog) counts[c[0]] = (counts[c[0]] || 0) + 1;
const dex = { v: 2, built: new Date().toISOString().slice(0, 10), root: 'models', ts: TS, cols: SHEET_COLS, G: catalog, T };
let html = fs.readFileSync(templatePath, 'utf8');
if (!html.includes('/*__DEX__*/')) throw new Error('template has no /*__DEX__*/ marker');
html = html.replace('/*__DEX__*/', () => 'window.DEX=' + JSON.stringify(dex).replace(/</g, '\\u003c') + ';');
fs.writeFileSync(path.join(outDir, htmlName), html);

const du = (d) => fs.readdirSync(d).reduce((s, f) => s + fs.statSync(path.join(d, f)).size, 0);
console.log(`\ngroups=${catalog.length} ${JSON.stringify(counts)} parts=${catalog.reduce((s, c) => s + c[10].length, 0)} (multi-material ${multiParts}) tris all=${allTris} visible=${visTris}`);
console.log(`quantization max error: position ${(maxPosErr * 100).toFixed(4)}% of bbox, uv ${maxUvErr.toExponential(2)}`);
console.log(`geometry raw=${(rawBytes / 1048576).toFixed(1)}MB deflated=${(zBytes / 1048576).toFixed(1)}MB chunks=${gChunkIdx}`);
const modeCount = { opaque: 0, test: 0, blend: 0 };
for (const c of catalog) for (const pm of c[10]) for (const s of (pm[9] || [[0, pm[2], pm[3], 0]])) if (s[2] >= 0) modeCount[s[3] === 2 ? 'blend' : s[3] ? 'test' : 'opaque']++;
console.log(`textured ranges by alpha: ${JSON.stringify(modeCount)}`);
console.log(`textures=${texList.length} (alpha used ${texList.filter(t => t.needsAlpha).length}, alphaDropped ${flattened}, tga->png ${converted}, undecodable ${texList.filter(t => !t.decoded).length}) chunks=${tIdx}  sheets=${sheetIdx}`);
console.log(`html=${(fs.statSync(path.join(outDir, htmlName)).size / 1024).toFixed(0)}KB  dex_data=${(du(DATA) / 1048576).toFixed(1)}MB  time=${((Date.now() - t0) / 1000).toFixed(0)}s`);
