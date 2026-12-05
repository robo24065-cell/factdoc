// Batch-convert Bubble Fighter models to Blender-ready OBJ+MTL+PNG.
// Scope "core": all weapons + maps + each character's Default costume (small NPC/pet/boss folders fully).
// Scope "costumes": the 19 main characters' Default parts and every costume item (Models/Characters/<char>/<series>/<item>/).
// Textures are deduped into <outRoot>/_tex and referenced by relative path from each .mtl.
//
// Each mesh's node matrix is applied (assembled characters, mirrored right limbs, items in worn position),
// except weapons, whose raw vertices are the clean standalone pose. --raw keeps every mesh untransformed.
//
// Team colour: the main characters' body and costume textures keep a colour mask in alpha. The game paints
//   colour = texture.rgb * a + teamColour * (1 - a)
// (blue/red team or the player's spray colour). With --tint (on for "costumes"; "--tint none" turns it off) those
// textures are written with that colour baked in (opaque), and the untouched original goes to _tex/원본/.
//
// Usage: node convert_all.js <outRoot> [--scope core|weapons-maps|costumes|full] [--chars A,B] [--tint RRGGBB|none] [--dry] [--limit N] [--raw]
'use strict';
const fs = require('fs'), path = require('path');
const { openPack, closePack } = require('./pkn.js');
const { decodeEntry } = require('./codec.js');
const { parseMsh, applyMatrix, toObj, toMtlMulti } = require('./msh2obj.js');
const { decodeDDS, png } = require('./dds2png.js');
const { decodePng, decodeTGA, encodePng } = require('./imgcodec.js');

const dir = 'G:\\내 드라이브\\BubbleFighter\\BubbleFighter\\Packs';
const args = process.argv.slice(2);
const outRoot = args[0];
const opt = (k) => args.includes(k) ? args[args.indexOf(k) + 1] : null;
const scope = opt('--scope') || 'core';
const dry = args.includes('--dry');
const limit = args.includes('--limit') ? +opt('--limit') : Infinity;
const raw = args.includes('--raw');
const MAIN_CHARS = 'LXBazzi Kephi Dao Leo Uni Lili Lucy LXLavi Su Twotop LXUni Bazzi Ethi Mos Rhea Dizni LXMarid Marid Lavi'.split(' ');
const MAIN = new Set(MAIN_CHARS.map(s => s.toLowerCase()));
const onlyChars = opt('--chars') ? new Set(opt('--chars').split(',').map(s => s.trim().toLowerCase())) : null;
const tintArg = opt('--tint') || (scope === 'costumes' ? '3373FF' : 'none');
const TINT = /^[0-9a-f]{6}$/i.test(tintArg) ? [0, 2, 4].map(i => parseInt(tintArg.slice(i, i + 2), 16)) : null;
if (!outRoot) { console.log('usage: node convert_all.js <outRoot> [--scope core|weapons-maps|costumes|full] [--chars A,B] [--tint RRGGBB|none] [--dry] [--limit N] [--raw]'); process.exit(1); }

const TEX = new Set(['png', 'dds', 'tga', 'jpg', 'bmp']);
const norm = s => s.replace(/\\/g, '/');
const ext = s => (s.split('.').pop() || '').toLowerCase();

// ---- open all packs, index meshes + textures ----
console.log('opening packs...');
const packs = fs.readdirSync(dir).filter(n => n.toLowerCase().endsWith('.pkn')).sort();
const openPacks = [];
// Many textures share a file name (every character has its own f00.png / Body.png ...), so keep every
// candidate and pick the one whose folder is closest to the mesh's folder.
const texByFull = new Map();     // basename+ext(lower) -> [{pk,e,name}]
const texByStem = new Map();     // basename stem(lower)  -> [{pk,e,name}]  (when the extension differs, e.g. .png -> .dds)
const texByNorm = new Map();     // stem with only letters/digits -> [...]  (last resort: "mos_leg" vs "mos-leg")
const normKey = (s) => s.toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9]/g, '');
const allMesh = [];              // {pk,e,name}
for (const pf of packs) {
  let pk; try { pk = openPack(path.join(dir, pf)); } catch (e) { console.log('open fail', pf, e.message); continue; }
  openPacks.push(pk);
  for (const e of pk.entries) {
    const n = norm(e.name), x = ext(n);
    if (x === 'msh') allMesh.push({ pk, e, name: n });
    else if (TEX.has(x)) {
      const base = n.split('/').pop().toLowerCase(), stem = base.replace(/\.[^.]+$/, ''), c = { pk, e, name: n }, nk = normKey(base);
      if (!texByFull.has(base)) texByFull.set(base, []); texByFull.get(base).push(c);
      if (!texByStem.has(stem)) texByStem.set(stem, []); texByStem.get(stem).push(c);
      if (!texByNorm.has(nk)) texByNorm.set(nk, []); texByNorm.get(nk).push(c);
    }
  }
}
console.log(`packs=${openPacks.length} meshes=${allMesh.length} texture names=${texByFull.size}`);
const sharedDirs = (a, b) => { const x = a.toLowerCase().split('/'), y = b.toLowerCase().split('/'); let k = 0; while (k < x.length - 1 && k < y.length - 1 && x[k] === y[k]) k++; return k; };
let texFallback = 0;
function findTexture(meshName, ref) {
  const base = ref.split(/[\/\\]/).pop().toLowerCase(), stem = base.replace(/\.[^.]+$/, '');
  const exact = texByFull.get(base) || [], loose = texByStem.get(stem) || [];
  let cands = [...exact, ...loose];
  if (!cands.length) {                                             // same name with other separators, or without a "_<Character>" suffix
    const nk = normKey(base), noChar = stem.replace(new RegExp(`_(${MAIN_CHARS.join('|')})$`, 'i'), '');
    cands = texByNorm.get(nk) || (noChar !== stem ? (texByStem.get(noChar) || texByNorm.get(normKey(noChar)) || []) : []);
    if (cands.length) texFallback++;
  }
  let best = null, bestScore = -1;
  for (const c of cands) {                                         // nearest folder first, then exact extension, then pack order
    const s = sharedDirs(meshName, c.name) * 2 + (exact.includes(c) ? 1 : 0);
    if (s > bestScore) { best = c; bestScore = s; }
  }
  return best;
}

// ---- characters that have a Default costume folder ----
const charsWithDefault = new Set();
for (const m of allMesh) {
  const s = m.name.split('/');
  if (s[0] === 'Models' && s[1] === 'Characters' && (s[3] || '').toLowerCase() === 'default') charsWithDefault.add(s[2].toLowerCase());
}

function included(name) {
  const s = name.split('/');
  if (scope === 'costumes') {                                      // main characters: Default top-level parts + costume items
    if (!/^Models\/Characters\//i.test(name) || !MAIN.has((s[2] || '').toLowerCase())) return false;
    if (onlyChars && !onlyChars.has(s[2].toLowerCase())) return false;
    return ((s[3] || '').toLowerCase() === 'default' && s.length === 5) || (s.length === 6 && /^\d+$/.test(s[3]) && /^\d+$/.test(s[4]));
  }
  if (/^Models\/Characters\//i.test(name)) {
    if (scope === 'weapons-maps') return false;
    if (scope === 'full') return true;
    const ch = (s[2] || '').toLowerCase();
    return charsWithDefault.has(ch) ? (s[3] || '').toLowerCase() === 'default' : true;   // core
  }
  if (scope === 'full') return true;
  return /^Models\/Weapon\//i.test(name) || /^Models\/SlotItem\//i.test(name) || /^Models\/Map\//i.test(name)
    || /^Models\/etc\//i.test(name) || /^Scenes\//i.test(name) || /^Effects\/map\//i.test(name) || /^NpcMode\/Models\//i.test(name);
}

const sel = allMesh.filter(m => included(m.name));
// category tally
const cat = {};
for (const m of sel) { const s = m.name.split('/'); const c = s[0] === 'Models' && s[1] === 'Characters' ? 'Models/Characters' : s.slice(0, 2).join('/'); cat[c] = (cat[c] || 0) + 1; }
console.log(`\nscope=${scope} selected meshes=${sel.length}`);
Object.entries(cat).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log('   ' + String(v).padStart(6), k));
let estBytes = 0; for (const m of sel) estBytes += m.e.size;
console.log(`est decompressed mesh MB=${(estBytes / 1048576).toFixed(0)} (obj text ~${(estBytes * 2.2 / 1048576).toFixed(0)}MB)`);
if (dry) { for (const pk of openPacks) closePack(pk); console.log('\n[dry run — nothing written]'); process.exit(0); }

// ---- convert ----
const texDir = path.join(outRoot, '_tex');
fs.mkdirSync(texDir, { recursive: true });
const texDone = new Map();        // source entry path(lower) -> { outName, cls } (or null if it failed)
const usedOut = new Set();        // output names taken (lower case: Windows file names ignore case)
function outNameFor(src) {        // keep the plain file name when free, else prefix parent folder names
  const parts = src.split('/'), base = parts.pop().replace(/\.dds$/i, '.png');
  let name = base;
  for (let k = 1; usedOut.has(name.toLowerCase()); k++) name = k <= parts.length ? parts.slice(-k).join('_') + '__' + base : base.replace(/(\.[^.]+)$/, `_${k}$1`);
  usedOut.add(name.toLowerCase());
  return name;
}
// alpha channel class: opaque | cut (some pixels <128, some >=128) | hi (all >=128, not all 255) | lo (all <128)
// mid = share of in-between alpha values: low for a drawn cut-out mask, high for a gradient (soft effect or shading mask)
function alphaClass(rgba) {
  let lo = 0, hi = 0, part = 0, mid = 0;
  for (let k = 3; k < rgba.length; k += 4) { const a = rgba[k]; if (a < 128) lo++; else hi++; if (a !== 255) part++; if (a > 16 && a < 239) mid++; }
  return { cls: !part ? 'opaque' : lo && hi ? 'cut' : hi ? 'hi' : 'lo', mid: mid / (rgba.length / 4) };
}
// tint: bake the team colour into a main character's body/costume texture (see the header); the original goes to _tex/원본/
const origDir = path.join(texDir, '원본');
let tintedTex = 0;
function ensureTexture(meshName, ref, tint) {
  const hit = findTexture(meshName, ref);
  if (!hit) return null;
  const key = hit.name.toLowerCase() + (tint ? '|tint' : '');
  if (texDone.has(key)) return texDone.get(key);
  try {
    const data = decodeEntry(hit.pk, hit.e), x = ext(hit.name);
    let outBuf = data, ac = { cls: 'opaque', mid: 0 }, img = null;   // png/tga/jpg/bmp copied as-is
    if (x === 'dds') { const d = decodeDDS(data); img = { w: d.width, h: d.height, rgba: d.rgba }; outBuf = png(d.width, d.height, d.rgba); ac = alphaClass(d.rgba); }
    else {
      try {                                          // classification only: a file we cannot decode is still copied
        let d = null;
        if (x === 'png' && data.readUInt32BE(0) === 0x89504e47) d = decodePng(data);
        else if (x === 'tga') d = decodeTGA(data);
        if (d) { img = { w: d.w, h: d.h, rgba: d.rgba }; ac = alphaClass(d.rgba); }
      } catch (e) { clsFail.push(`${hit.name}: ${e.message}`); }
    }
    const outName = outNameFor(hit.name);
    if (tint && img && ac.cls !== 'opaque') {
      fs.mkdirSync(origDir, { recursive: true });
      fs.writeFileSync(path.join(origDir, outName), x === 'png' ? data : encodePng(img.w, img.h, img.rgba));
      const c = Buffer.from(img.rgba);
      for (let k = 0; k < c.length; k += 4) { const a = c[k + 3] / 255, b = 1 - a; c[k] = Math.round(c[k] * a + TINT[0] * b); c[k + 1] = Math.round(c[k + 1] * a + TINT[1] * b); c[k + 2] = Math.round(c[k + 2] * a + TINT[2] * b); c[k + 3] = 255; }
      fs.writeFileSync(path.join(texDir, outName), encodePng(img.w, img.h, c));
      tintedTex++;
      const r = { outName, cls: 'opaque', mid: 0, tinted: true }; texDone.set(key, r); return r;
    }
    fs.writeFileSync(path.join(texDir, outName), outBuf);
    const r = { outName, cls: ac.cls, mid: ac.mid }; texDone.set(key, r); return r;
  } catch (e) { texDone.set(key, null); texFail.push(`${hit.name}: ${e.message}`); return null; }
}
const isDecal = (part) => /^k?(face|eye|eyes|eyebrow|mouth)\d*$/i.test(part);
const isMainCharMesh = (name) => { const s = name.split('/'); return /^Models$/i.test(s[0]) && /^Characters$/i.test(s[1]) && MAIN.has((s[2] || '').toLowerCase()); };
// How the game shows a material's texture alpha. v4 meshes say it explicitly (alpha test ref/func, blend on).
// v3 meshes carry no flags, so the texture and the part decide:
//  - character bodies keep a shading/colour mask in alpha (smooth gradients over the whole head/body): opaque;
//    their face, eye and eyebrow sheets are real cut-outs: alpha test
//  - elsewhere a drawn (mostly 0/255) mask is a cut-out: alpha test; a gradient is a soft effect (Effects, etc):
//    blended, or a mask on items/weapons: opaque
//  - all-transparent textures (shadows, glass, fog, water): blended, except on characters
function alphaMode(mt, t, meshName) {
  if (mt.alphaRef != null) return { mode: 'test', thr: +(((mt.alphaFunc === 5 ? mt.alphaRef + 1 : mt.alphaRef)) / 255).toFixed(3) };   // D3DCMP_GREATER : GREATEREQUAL
  if (mt.blend) return { mode: 'blend' };
  const isChar = /^(Models\/Characters|NpcMode\/Models)\//i.test(meshName), part = meshName.split('/').pop().replace(/\.msh$/i, '');
  const decal = isDecal(part);
  if (t.cls === 'cut') {
    if (decal) return { mode: 'test', thr: 0.5 };
    if (isChar) return null;
    if (t.mid >= 0.3) return /^(Effects|Models\/etc)\//i.test(meshName) ? { mode: 'blend' } : null;
    return { mode: 'test', thr: 0.5 };
  }
  if (t.cls === 'lo' && !isChar) return { mode: 'blend' };
  return null;
}
const texFail = [], clsFail = [];

let done = 0, meshFail = 0, withTex = 0, noTex = 0, placed = 0, multiMat = 0, matParseFail = 0;
const alphaCount = { opaque: 0, test: 0, blend: 0 };
const t0 = Date.now();
for (const m of sel) {
  if (done + meshFail >= limit) break;
  let mesh;
  try { const buf = decodeEntry(m.pk, m.e); mesh = parseMsh(buf); }
  catch (e) { meshFail++; continue; }
  if (!raw && !/^Models\/Weapon\//i.test(m.name)) { applyMatrix(mesh); if (mesh.applied) placed++; }
  const rel = m.name.replace(/\.msh$/i, '.obj');
  const objPath = path.join(outRoot, rel);
  const objDir = path.dirname(objPath);
  fs.mkdirSync(objDir, { recursive: true });
  const matName = path.basename(rel, '.obj');
  // one material per subset; each texture resolved next to the mesh when possible
  if (mesh.matError) matParseFail++;
  const tintPart = !!TINT && isMainCharMesh(m.name) && !isDecal(matName);
  const mats = mesh.materials.map((mt, i) => {
    const t = mt.tex ? ensureTexture(m.name, mt.tex, tintPart) : null;
    const alpha = t ? alphaMode(mt, t, m.name) : null;
    if (t) alphaCount[alpha ? alpha.mode : 'opaque']++;
    const note = t && t.tinted ? `bf_tint #${tintArg.toUpperCase()}: team colour baked in where the texture alpha is low; original with its alpha mask: _tex/원본/${t.outName}` : null;
    return { name: mesh.materials.length > 1 ? `${matName}_${i}` : matName, tex: t ? norm(path.relative(objDir, path.join(texDir, t.outName))) : null, diffuse: mt.diffuse, alpha, note };
  });
  if (mats.length > 1) multiMat++;
  let mtlFile = null;
  if (mats.some(x => x.tex)) {
    mtlFile = matName + '.mtl';
    fs.writeFileSync(path.join(objDir, mtlFile), toMtlMulti(mats));
    withTex++;
  } else noTex++;
  fs.writeFileSync(objPath, toObj(mesh, m.name, mtlFile, mats.map(x => x.name)));
  done++;
  if (done % 500 === 0) { const r = done / ((Date.now() - t0) / 1000); console.log(`  ${done}/${sel.length}  (${r.toFixed(0)}/s, tex ${texDone.size})`); }
}
for (const pk of openPacks) closePack(pk);
console.log(`\nDONE obj=${done} meshFail=${meshFail} withTex=${withTex} noTex=${noTex} uniqueTex=${[...texDone.values()].filter(Boolean).length} multiMaterial=${multiMat} matrixApplied=${placed}`);
console.log(`team colour baked into ${tintedTex} textures (${TINT ? '#' + tintArg.toUpperCase() : 'off'}); texture name fallbacks used ${texFallback}`);
const clsCount = {}; for (const v of texDone.values()) if (v) clsCount[v.cls] = (clsCount[v.cls] || 0) + 1;
console.log(`texture alpha classes: ${JSON.stringify(clsCount)}  (not classifiable: ${clsFail.length})`); clsFail.slice(0, 10).forEach(s => console.log('  CLSFAIL ' + s));
console.log(`textures failed to decode: ${texFail.length}`); texFail.slice(0, 20).forEach(s => console.log('  TEXFAIL ' + s));
console.log(`material table unreadable (single-material fallback): ${matParseFail}   textured materials by alpha: ${JSON.stringify(alphaCount)}`);
console.log(`time ${((Date.now() - t0) / 1000).toFixed(0)}s  out=${outRoot}`);
