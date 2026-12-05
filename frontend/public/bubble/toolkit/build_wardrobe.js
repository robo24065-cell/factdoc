// build_wardrobe.js — build the offline dress-up viewer ("의상실") from the converted costume OBJ tree (convert_all.js --scope costumes).
// Output: <outDir>/<htmlName> (app + embedded index) and <outDir>/wardrobe_data/
//   <Char>/Default.js, <Char>/<series>.js   geometry chunks: BFW.g("<Char>/<series>", { "<itemId>": [bbox, parts, base64(zlib(quantized))] })
//   tex/<nnnn>.js                            one texture per file: BFW.t(n, "data:image/png;base64,...") — keeps the alpha (team-colour mask)
//   s<nn>.png                                thumbnail sheets (items rendered on a representative character, blue team colour)
// Plain <script> chunks + PNG sheets, so the page works when double-clicked (file://), no server needed.
//
// Team colour: textures of the main characters keep a mask in alpha; the game shows  colour = rgb*a + team*(1-a).
// The OBJ tree has that baked in blue (_tex/), with the originals in _tex/원본/. The viewer gets the originals and tints live.
//
// Usage: node build_wardrobe.js <outDir> <template.html> <htmlName> [--models <modelsRoot>] [--chars A,B] [--series N] [--no-thumbs]
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { decodePng, encodePng } = require('./imgcodec.js');
const { render } = require('./rast.js');
const shop = require('./shopitems.json');

const args = process.argv.slice(2);
const opt = (k) => args.includes(k) ? args[args.indexOf(k) + 1] : null;
const [outDir, templatePath, htmlName] = args;
if (!htmlName) { console.log('usage: node build_wardrobe.js <outDir> <template.html> <htmlName> [--models <modelsRoot>] [--chars A,B] [--series N] [--no-thumbs]'); process.exit(1); }
const modelsRoot = opt('--models') || path.join(outDir, 'models');
const ONLY = opt('--chars') ? new Set(opt('--chars').split(',').map(s => s.trim().toLowerCase())) : null;
const SERIES_LIMIT = opt('--series') ? +opt('--series') : Infinity;   // quick test builds
const THUMBS = !args.includes('--no-thumbs');
const DATA = path.join(outDir, 'wardrobe_data');
const CH_ROOT = path.join(modelsRoot, 'Models', 'Characters');
const TEX = path.join(modelsRoot, '_tex'), TEX_ORIG = path.join(TEX, '원본');
const TINT0 = '#3373ff', TINT0_F = [0x33 / 255, 0x73 / 255, 0xff / 255];
const num = (a, b) => (+a) - (+b);

const CHARS = [['Bazzi', '배찌'], ['Dao', '다오'], ['Dizni', '디지니'], ['Uni', '우니'], ['Kephi', '케피'], ['Mos', '모스'], ['Ethi', '에띠'], ['Marid', '마리드'],
  ['Rhea', '레아'], ['Leo', '레오'], ['Lavi', '라비'], ['Twotop', '투탑'], ['Su', '수'], ['Lucy', '루시'], ['Lili', '리리'],
  ['LXBazzi', '럭셔리 배찌'], ['LXUni', '럭셔리 우니'], ['LXLavi', '럭셔리 라비'], ['LXMarid', '럭셔리 마리드']];
// body slots; an item "occupies" the slots named in the shop table plus the slots its own meshes are named after
const PARTS = ['Head', 'Face', 'Eyebrow', 'BodyU', 'BodyD', 'ArmL', 'ArmR', 'HandL', 'HandR', 'Legs', 'Feet', 'Body'];
const CANON = new Map(PARTS.map(p => [p.toLowerCase(), p]));
const canon = (n) => CANON.get(n.toLowerCase()) || n;
const bitOf = (n) => { const i = PARTS.indexOf(canon(n)); return i >= 0 ? 1 << i : 0; };
const maskOf = (names) => names.reduce((m, n) => m | bitOf(n), 0);
const M = (...n) => maskOf(n);
const HANDS = M('HandL', 'HandR');

// ---------------------------------------------------------------- shop table: names, slots, sets
const byId = new Map(shop.items.map(it => [it.itemId, it]));
const variants = new Map();                     // model id -> rows that use it (itself + rows whose modelFrom points at it)
for (const it of shop.items) { const m = it.modelFrom || it.itemId; if (!variants.has(m)) variants.set(m, []); variants.get(m).push(it); }
const TAB_BY_SUB = { Hats: 'hat', Shirts: 'top', Pants: 'bottom', Gloves: 'gloves', Shoes: 'shoes', Costumes: 'suit', PCRoomCostumes: 'suit', ClanCostumes: 'suit', LuxuryClubCostumes: 'suit' };
const TAB_MASKS = [['hat', M('Head', 'Face', 'Eyebrow')], ['top', M('BodyU', 'ArmL', 'ArmR', 'Body')], ['bottom', M('BodyD', 'Legs')], ['gloves', HANDS], ['shoes', M('Feet')]];
function tabOf(row, mask) {
  if (row && TAB_BY_SUB[row.subCategory]) return TAB_BY_SUB[row.subCategory];
  const hit = TAB_MASKS.find(([, m]) => mask && (mask & ~m) === 0);
  return hit ? hit[0] : 'suit';
}
const rowMask = (row) => row ? maskOf((row.partLocation + ' ' + row.secPartLocation).trim().split(/\s+/).filter(Boolean)) : 0;

// ---------------------------------------------------------------- OBJ / MTL
function readObj(file) {                         // same parser as build_dex.js (the converter writes identical v/vt/vn indices)
  const txt = fs.readFileSync(file, 'utf8');
  const P = [], T = [], N = [], I = [], S = [];
  let p0 = 0; const len = txt.length;
  while (p0 < len) {
    let p1 = txt.indexOf('\n', p0); if (p1 < 0) p1 = len;
    const c0 = txt.charCodeAt(p0), c1 = txt.charCodeAt(p0 + 1);
    if (c0 === 118) {
      const q = txt.substring(p0, p1).trim().split(/\s+/);
      if (c1 === 32) P.push(+q[1], +q[2], +q[3]); else if (c1 === 116) T.push(+q[1], +q[2]); else if (c1 === 110) N.push(+q[1], +q[2], +q[3]);
    } else if (c0 === 102 && c1 === 32) {
      const q = txt.substring(p0, p1).trim().split(/\s+/), a = [];
      for (let k = 1; k < q.length; k++) a.push(parseInt(q[k], 10) - 1);
      for (let k = 1; k + 1 < a.length; k++) I.push(a[0], a[k], a[k + 1]);
    } else if (c0 === 117 && txt.startsWith('usemtl ', p0)) S.push({ mat: txt.substring(p0 + 7, p1).trim(), start: I.length });
    p0 = p1 + 1;
  }
  const v = P.length / 3;
  while (T.length < v * 2) T.push(0);
  while (N.length < v * 3) N.push(0, 0, 1);
  for (const i of I) if (i < 0 || i >= v) throw new Error('bad index in ' + file);
  return { v, P, T, N, I, S };
}
// material -> { file: texture file name in _tex | null, kind: 'tint' | 'test' | 'plain', thr }
//   tint : converter baked the team colour ("# bf_tint") — the viewer tints live from the original in _tex/원본
//   test : decal cut by alpha ("# bf_alpha test t")
//   plain: texture used as is (alpha not used)
function readMtl(objFile) {
  const out = new Map(), mtl = objFile.replace(/\.obj$/i, '.mtl');
  if (!fs.existsSync(mtl)) return out;
  let cur = null;
  for (const ln of fs.readFileSync(mtl, 'utf8').split(/\r?\n/)) {
    let m;
    if ((m = /^newmtl\s+(.+?)\s*$/.exec(ln))) { cur = { file: null, kind: 'plain', thr: 0.5 }; out.set(m[1], cur); }
    else if (!cur) continue;
    else if ((m = /^map_Kd\s+(.+?)\s*$/.exec(ln))) { if (!cur.file) cur.file = path.basename(m[1]); }
    else if ((m = /^# bf_alpha\s+(\S+)(?:\s+(\S+))?/.exec(ln))) { if (m[1] === 'test') { cur.kind = 'test'; cur.thr = Math.min(0.999, Math.max(0.001, +m[2] || 0.5)); } }
    else if (/^# bf_tint\b/.test(ln)) { if (cur.kind !== 'test') cur.kind = 'tint'; }
  }
  return out;
}

// ---------------------------------------------------------------- scan the tree
const t0 = Date.now();
const chars = CHARS.filter(([id]) => fs.existsSync(path.join(CH_ROOT, id)) && (!ONLY || ONLY.has(id.toLowerCase()))).map(([cid, kor], ci) => {
  const cdir = path.join(CH_ROOT, cid);
  const series = fs.readdirSync(cdir).filter(s => /^\d+$/.test(s)).sort(num).slice(0, SERIES_LIMIT).map(s => ({
    s, items: fs.readdirSync(path.join(cdir, s)).filter(id => /^\d+$/.test(id)).sort(num).map(id => {
      const dir = path.join(cdir, s, id);
      return { id, dir, objs: fs.readdirSync(dir).filter(f => /\.obj$/i.test(f)).sort() };
    }).filter(it => it.objs.length),
  }));
  const defDir = path.join(cdir, 'Default');
  return { cid, kor, ci, cdir, series, defDir, defObjs: fs.readdirSync(defDir).filter(f => /\.obj$/i.test(f)).sort() };
});
if (!chars.length) throw new Error('no characters under ' + CH_ROOT);

// texture use pass (so a texture's alpha handling is decided before any chunk is written)
const texUse = new Map();                       // file -> Set(kind)
const allObjs = [];
for (const c of chars) {
  for (const f of c.defObjs) allObjs.push(path.join(c.defDir, f));
  for (const s of c.series) for (const it of s.items) for (const f of it.objs) allObjs.push(path.join(it.dir, f));
}
for (const o of allObjs) for (const m of readMtl(o).values()) if (m.file) { if (!texUse.has(m.file)) texUse.set(m.file, new Set()); texUse.get(m.file).add(m.kind); }
let mixedPlain = 0;
for (const [f, set] of texUse) if (set.has('plain') && set.size > 1) mixedPlain++;
console.log(`scan: ${chars.length} characters, ${allObjs.length} OBJ, ${texUse.size} textures (plain+other mixes ${mixedPlain})  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
// a texture that is also used with its alpha keeps the alpha; its "plain" uses become tint uses (alpha 255 there = no change)
const finalKind = (m) => (m.kind === 'plain' && texUse.get(m.file).size > 1) ? (texUse.get(m.file).has('tint') ? 'tint' : 'test') : m.kind;

// ---------------------------------------------------------------- textures
const texIds = new Map(), texList = [];         // file -> id ; { file, src, kinds:Set }
let texMissing = 0;
function texId(file, kind) {
  if (!file) return -1;
  if (texIds.has(file)) { texList[texIds.get(file)].kinds.add(kind); return texIds.get(file); }
  const orig = path.join(TEX_ORIG, file), top = path.join(TEX, file);
  const src = fs.existsSync(orig) ? orig : fs.existsSync(top) ? top : null;
  if (!src) { texMissing++; texIds.set(file, -1); return -1; }
  const id = texList.length;
  texList.push({ file, src, kinds: new Set([kind]) });
  texIds.set(file, id); return id;
}
const imgCache = new Map(); let imgBytes = 0;
function texImage(id) {                         // decoded straight-alpha RGBA for the thumbnail renderer (LRU)
  if (id < 0) return null;
  const t = texList[id];
  if (imgCache.has(id)) { const v = imgCache.get(id); imgCache.delete(id); imgCache.set(id, v); return v; }
  let img = null; try { img = decodePng(fs.readFileSync(t.src)); } catch (e) { img = null; }
  imgCache.set(id, img); imgBytes += img ? img.rgba.length : 0;
  for (const [k, v] of imgCache) { if (imgBytes < 512 * 1048576) break; if (k === id) continue; imgBytes -= v ? v.rgba.length : 0; imgCache.delete(k); }
  return img;
}

// ---------------------------------------------------------------- one entry (a character's Default, or one item) -> quantized blob
const q16 = (v, mn, ext) => { const q = Math.round((v - mn) / ext * 65535) - 32768; return q < -32768 ? -32768 : q > 32767 ? 32767 : q; };
const r7 = (x) => +x.toPrecision(10);
const KIND = { tint: 0, plain: 1, test: 2 };
let maxPosErr = 0, rawBytes = 0, zBytes = 0, nParts = 0, nTris = 0, nMulti = 0, nUntex = 0;
function buildEntry(dir, objNames, isDefault) {
  const parts = objNames.map(f => {
    const abs = path.join(dir, f), o = readObj(abs), mats = readMtl(abs);
    o.name = canon(f.replace(/\.obj$/i, ''));
    const ranges = o.S.length && o.S[0].start === 0 ? o.S.slice() : [{ mat: null, start: 0 }, ...o.S];
    const subs = [];
    ranges.forEach((r, k) => {
      const end = k + 1 < ranges.length ? ranges[k + 1].start : o.I.length;
      if (end <= r.start) return;
      const mt = r.mat !== null ? mats.get(r.mat) : [...mats.values()][0];
      const kind = mt && mt.file ? finalKind(mt) : 'plain', tid = mt ? texId(mt.file, kind) : -1;
      const sub = [r.start, end - r.start, tid, tid >= 0 ? KIND[kind] : KIND.plain];
      if (sub[3] === KIND.test) sub.push(mt.thr);
      const last = subs[subs.length - 1];
      if (last && last[2] === sub[2] && last[3] === sub[3] && last[4] === sub[4] && last[0] + last[1] === sub[0]) last[1] += sub[1];
      else subs.push(sub);
    });
    if (!subs.length) subs.push([0, 0, -1, KIND.plain]);
    if (subs.length > 1) nMulti++;
    if (subs.every(s => s[2] < 0)) nUntex++;
    o.subs = subs;
    if (o.v > 65535) throw new Error('more than 65535 vertices: ' + abs);
    return o;
  });
  // visibility: the one-piece "Body" is an alternative to BodyU(+BodyD): the Default's is never shown, an item's only when it has no BodyU
  const names = new Set(parts.map(p => p.name));
  for (const p of parts) p.vis = p.name === 'Body' ? (!isDefault && !names.has('BodyU') ? 1 : 0) : /collision/i.test(p.name) ? 0 : 1;
  // one quantization frame for the entry
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let k = 0; k < p.P.length; k += 3) for (let j = 0; j < 3; j++) { const v = p.P[k + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
  if (!isFinite(mn[0])) { mn.fill(0); mx.fill(1); }
  const bb = [...mn, ...mx].map(r7), ext = [0, 1, 2].map(j => (bb[3 + j] - bb[j]) || 1);
  const meta = [], bufs = [];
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
        const back = bb[j] + (pos[k * 3 + j] + 32768) / 65535 * ext[j]; maxPosErr = Math.max(maxPosErr, Math.abs(back - p.P[k * 3 + j]));
      }
      uv[k * 2] = q16(p.T[k * 2], uvr[0], eu); uv[k * 2 + 1] = q16(p.T[k * 2 + 1], uvr[1], ev);
    }
    bufs.push(Buffer.from(pos.buffer), Buffer.from(nrm.buffer), Buffer.from(uv.buffer), Buffer.from(idx.buffer));
    meta.push([p.name, p.v, p.I.length, ...uvr, p.vis, p.subs]);
    nParts++; nTris += p.I.length / 3;
  }
  const blob = Buffer.concat(bufs), z = zlib.deflateSync(blob, { level: 9 });
  rawBytes += blob.length; zBytes += z.length;
  return { bb, meta, b64: z.toString('base64'), parts };
}

// ---------------------------------------------------------------- thumbnails
const TS = 128, COLS = 16, PER_SHEET = COLS * 16;
const thumbs = [];                               // cell -> RGBA (TS*TS*4) | null
function rastParts(parts) {
  return parts.map(p => {
    const uv = new Float32Array(p.v * 2);
    for (let k = 0; k < p.v; k++) { uv[k * 2] = p.T[k * 2]; uv[k * 2 + 1] = 1 - p.T[k * 2 + 1]; }   // back to D3D v (down)
    return {
      pos: Float32Array.from(p.P), nrm: Float32Array.from(p.N), uv, idx: Uint32Array.from(p.I),
      groups: p.subs.map(s => ({ start: s[0], count: s[1], tex: texImage(s[2]), mode: s[3] === KIND.test ? 'test' : 'opaque', thr: s[4] || 0.5, tint: s[3] === KIND.tint })),
    };
  });
}
function bbox(p) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < p.P.length; k += 3) for (let j = 0; j < 3; j++) { const v = p.P[k + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
  return { c: [0, 1, 2].map(j => (mn[j] + mx[j]) / 2), w: mx[0] - mn[0] };
}
function glovePair(parts) {                      // hands hang at the ends of the arms: move the left one next to the right one
  const R = parts.find(p => p.name === 'HandR'), L = parts.find(p => p.name === 'HandL');
  if (!R || !L) return parts;
  const br = bbox(R), bl = bbox(L), side = Math.sign(bl.c[0] - br.c[0]) || 1;
  const d = [br.c[0] + side * (br.w / 2 + bl.w / 2 + 0.12 * Math.max(br.w, bl.w)) - bl.c[0], br.c[1] - bl.c[1], br.c[2] - bl.c[2]];
  return [R, Object.assign({}, L, { P: L.P.map((v, k) => v + d[k % 3]) })];
}
function thumb(parts, yaw = 0.5, pitch = 0.15) {
  if (!THUMBS || !parts.length) return null;
  return render(rastParts(parts), { W: TS, H: TS, ss: 2, yaw, pitch, fit: 0.88, tint: TINT0_F, tintMode: 'lerp' });
}

// ---------------------------------------------------------------- items index (all characters)
const itemInfo = new Map();                      // id -> { cell, rep (char index), tab, tmask, flags, name, alts }
for (const c of chars) for (const s of c.series) for (const it of s.items) if (!itemInfo.has(it.id)) itemInfo.set(it.id, { rep: c.ci });
const itemIds = [...itemInfo.keys()].sort(num);
itemIds.forEach((id, k) => {
  const info = itemInfo.get(id), row = byId.get(id), rows = variants.get(id) || (row ? [row] : []);
  const main = row || rows[0] || null;
  info.cell = k;
  info.tmask = rows.reduce((m, r) => m | rowMask(r), 0);
  info.flags = rows.some(r => /NoEyebrow/i.test(r.options)) ? 1 : 0;
  info.name = main ? main.itemName : '';
  info.alts = [...new Set(rows.map(r => r.itemName).filter(n => n && n !== info.name))].slice(0, 8);
  info.row = main;
});
const charCell0 = itemIds.length;

// ---------------------------------------------------------------- build geometry chunks (+ thumbnails on the representative character)
fs.mkdirSync(DATA, { recursive: true });
for (const f of fs.readdirSync(DATA)) if (/^s\d+\.png$/.test(f)) fs.unlinkSync(path.join(DATA, f));       // our own stale sheets
const C = [];
let nChunks = 0, nItems = 0;
for (const c of chars) {
  const cdata = path.join(DATA, c.cid);
  fs.mkdirSync(cdata, { recursive: true });
  for (const f of fs.readdirSync(cdata)) if (/^(Default|\d+)\.js$/.test(f)) fs.unlinkSync(path.join(cdata, f));   // our own stale chunks
  const def = buildEntry(c.defDir, c.defObjs, true);
  fs.writeFileSync(path.join(cdata, 'Default.js'), 'BFW.g(' + JSON.stringify(c.cid + '/Default') + ',' + JSON.stringify({ Default: [def.bb, def.meta, def.b64] }) + ');\n');
  nChunks++;
  thumbs[charCell0 + c.ci] = thumb(def.parts.filter(p => p.vis), 0.45, 0.12);
  const defFace = def.parts.filter(p => p.vis && (p.name === 'Face' || p.name === 'Eyebrow'));
  const seriesOut = [];
  for (const s of c.series) {
    const chunk = {}, ids = [], masks = [];
    for (const it of s.items) {
      const e = buildEntry(it.dir, it.objs, false);
      chunk[it.id] = [e.bb, e.meta, e.b64];
      const mmask = maskOf(e.parts.map(p => p.name));
      ids.push(+it.id); masks.push(mmask);
      const info = itemInfo.get(it.id);
      if (info.tab === undefined) info.tab = tabOf(info.row, info.tmask | mmask);
      if (info.rep === c.ci && thumbs[info.cell] === undefined) {
        let tp = e.parts.filter(p => p.vis);
        if (((info.tmask | mmask) & ~HANDS) === 0) tp = glovePair(tp);   // gloves: the two hands side by side
        if (info.tab === 'hat' && !((info.tmask | mmask) & bitOf('Face'))) tp = tp.concat(defFace.filter(p => !(p.name === 'Eyebrow' && info.flags & 1)));    // hats: with the face
        thumbs[info.cell] = thumb(tp);
      }
      nItems++;
    }
    fs.writeFileSync(path.join(cdata, s.s + '.js'), 'BFW.g(' + JSON.stringify(c.cid + '/' + s.s) + ',' + JSON.stringify(chunk) + ');\n');
    nChunks++;
    seriesOut.push([s.s, ids, masks]);
  }
  C.push([c.cid, c.kor, charCell0 + c.ci, seriesOut]);
  console.log(`  ${c.cid}: ${c.series.reduce((n, s) => n + s.items.length, 0)} items  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}

// ---------------------------------------------------------------- thumbnail sheets
let nSheets = 0;
if (THUMBS) {
  const total = charCell0 + chars.length;
  for (let s0 = 0; s0 < total; s0 += PER_SHEET) {
    const n = Math.min(PER_SHEET, total - s0), rows = Math.ceil(n / COLS), W = COLS * TS, H = rows * TS, img = Buffer.alloc(W * H * 4);
    for (let k = 0; k < n; k++) {
      const t = thumbs[s0 + k]; if (!t) continue;
      const ox = (k % COLS) * TS, oy = Math.floor(k / COLS) * TS;
      for (let y = 0; y < TS; y++) t.copy(img, ((oy + y) * W + ox) * 4, y * TS * 4, (y + 1) * TS * 4);
    }
    fs.writeFileSync(path.join(DATA, 's' + String(nSheets).padStart(2, '0') + '.png'), encodePng(W, H, img));
    nSheets++;
  }
}

// ---------------------------------------------------------------- textures: one script per texture (data: URL keeps the alpha)
const TDIR = path.join(DATA, 'tex');
fs.mkdirSync(TDIR, { recursive: true });
for (const f of fs.readdirSync(TDIR)) if (/^\d+\.js$/.test(f)) fs.unlinkSync(path.join(TDIR, f));
const T = [];
let flattened = 0, texBytes = 0;
texList.forEach((t, id) => {
  let bytes = fs.readFileSync(t.src), w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
  if (t.kinds.size === 1 && t.kinds.has('plain')) {            // alpha nobody uses: drop it so premultiplied upload cannot darken the colours
    const img = decodePng(bytes); let cut = false;
    for (let k = 3; k < img.rgba.length; k += 4) if (img.rgba[k] !== 255) { img.rgba[k] = 255; cut = true; }
    if (cut) { bytes = encodePng(img.w, img.h, Buffer.from(img.rgba)); flattened++; }
  }
  const url = 'data:image/png;base64,' + bytes.toString('base64');
  fs.writeFileSync(path.join(TDIR, String(id).padStart(4, '0') + '.js'), 'BFW.t(' + id + ',"' + url + '");\n');
  texBytes += url.length;
  T.push([t.file, w, h]);
});

// ---------------------------------------------------------------- sets (game set table, mapped to model ids that exist)
const modelOf = (id) => { const r = byId.get(id); return r && r.modelFrom ? r.modelFrom : id; };
const S = [], seen = new Set();
for (const r of shop.sets.slice(1)) {
  if (!r[0]) continue;
  const ids = [...new Set(r.slice(7, 17).filter(x => x && x !== '0').map(modelOf))].filter(id => itemInfo.has(id)).sort(num);
  if (ids.length < 2 || ids.length !== new Set(r.slice(7, 17).filter(x => x && x !== '0').map(modelOf)).size) continue;   // all pieces must exist
  const key = ids.join(','); if (seen.has(key)) continue; seen.add(key);
  S.push([r[2], ids.map(Number)]);
}

// ---------------------------------------------------------------- html
const I = {};
for (const id of itemIds) { const f = itemInfo.get(id); I[id] = [f.name, f.tab || 'suit', f.tmask, f.flags, f.cell, f.alts]; }
const W = { v: 1, built: new Date().toISOString().slice(0, 10), root: 'models', ts: TS, cols: COLS, tint0: TINT0, parts: PARTS, C, I, S, T };
let html = fs.readFileSync(templatePath, 'utf8');
if (!html.includes('/*__WARDROBE__*/')) throw new Error('template has no /*__WARDROBE__*/ marker');
html = html.replace('/*__WARDROBE__*/', () => 'window.WARDROBE=' + JSON.stringify(W).replace(/</g, '\\u003c') + ';');
fs.writeFileSync(path.join(outDir, htmlName), html);

const du = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((s, e) => s + (e.isDirectory() ? du(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
const tabs = {}; for (const id of itemIds) { const t = itemInfo.get(id).tab || 'suit'; tabs[t] = (tabs[t] || 0) + 1; }
console.log(`\ncharacters=${C.length} items(unique)=${itemIds.length} item entries=${nItems} chunks=${nChunks} parts=${nParts} (multi-material ${nMulti}, untextured ${nUntex}) tris=${nTris}`);
console.log(`tabs ${JSON.stringify(tabs)}  sets=${S.length}`);
console.log(`quantization max position error ${maxPosErr.toExponential(2)} (game units)`);
console.log(`geometry raw=${(rawBytes / 1048576).toFixed(1)}MB deflated=${(zBytes / 1048576).toFixed(1)}MB  textures=${T.length} (${(texBytes / 1048576).toFixed(1)}MB as data URLs, alpha dropped ${flattened}, missing refs ${texMissing})  sheets=${nSheets}`);
console.log(`html=${(fs.statSync(path.join(outDir, htmlName)).size / 1024).toFixed(0)}KB  wardrobe_data=${(du(DATA) / 1048576).toFixed(1)}MB  time=${((Date.now() - t0) / 1000).toFixed(0)}s`);
