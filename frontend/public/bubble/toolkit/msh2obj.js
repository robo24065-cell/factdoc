// Bubble Fighter .msh -> Wavefront .obj (+ .mtl) converter.
// .msh layout (reverse-engineered, all meshes tested share it):
//   u32 version(3) | float[16] 4x4 matrix | float[?] bbox/pad  (counts sit at byte 108)
//   u32 vertexCount @108 | u32 indexCount @112
//   vertex[vertexCount] @116, stride 32: float px,py,pz, nx,ny,nz, u,v
//   u16 index[indexCount]  (triangle list)
//   [optional] skin/material/bone data + UTF-16 texture & node names
'use strict';
const fs = require('fs');
const path = require('path');
const { openPack, closePack } = require('./pkn.js');
const { decodeEntry } = require('./codec.js');

const COUNTS_OFF = 108, VERT_OFF = 116, STRIDE = 32;

function parseMsh(buf) {
  const version = buf.readUInt32LE(0);
  if (version !== 3 && version !== 4) throw new Error('unexpected msh version ' + version);   // v4 (BnB map blocks) shares the v3 geometry layout
  let vcount = buf.readUInt32LE(COUNTS_OFF), icount = buf.readUInt32LE(COUNTS_OFF + 4);
  const idxOff = VERT_OFF + vcount * STRIDE;
  if (icount % 3 !== 0 || idxOff + icount * 2 > buf.length)
    throw new Error(`implausible counts v=${vcount} i=${icount} (size ${buf.length})`);
  const verts = [];
  for (let k = 0; k < vcount; k++) {
    const o = VERT_OFF + k * STRIDE;
    verts.push({
      p: [buf.readFloatLE(o), buf.readFloatLE(o + 4), buf.readFloatLE(o + 8)],
      n: [buf.readFloatLE(o + 12), buf.readFloatLE(o + 16), buf.readFloatLE(o + 20)],
      uv: [buf.readFloatLE(o + 24), buf.readFloatLE(o + 28)],
    });
  }
  const idx = [];
  let imax = 0;
  for (let k = 0; k < icount; k++) { const v = buf.readUInt16LE(idxOff + k * 2); if (v > imax) imax = v; idx.push(v); }
  if (vcount > 0 && imax >= vcount) throw new Error(`index ${imax} out of range (v=${vcount})`);
  // embedded texture name (first *.png/.dds/.tga found as UTF-16LE ascii)
  let tex = null;
  const strs = [];
  for (let i = idxOff + icount * 2; i + 1 < buf.length;) {
    if (buf[i] >= 0x20 && buf[i] < 0x7f && buf[i + 1] === 0) {
      let j = i, s = '';
      while (j + 1 < buf.length && buf[j] >= 0x20 && buf[j] < 0x7f && buf[j + 1] === 0) { s += String.fromCharCode(buf[j]); j += 2; }
      if (s.length >= 3) strs.push(s);
      i = j + 2;
    } else i++;
  }
  tex = strs.find(s => /\.(png|dds|tga|jpg)$/i.test(s)) || null;
  const matrix = []; for (let o = 4; o < 68; o += 4) matrix.push(buf.readFloatLE(o));
  // material + subset tables (fall back to one material with the first texture name if they don't validate)
  let materials = null, subsets = null, matError = null;
  try { ({ materials, subsets } = parseMaterials(buf, version, idxOff + icount * 2, vcount, icount)); } catch (e) { matError = e.message; /* keep fallback */ }
  if (!materials) { materials = [{ tex, diffuse: [1, 1, 1, 1], alphaRef: null, alphaFunc: null, blend: null }]; subsets = [{ fStart: 0, fCount: icount / 3 }]; }
  else tex = materials[0].tex;
  return { version, vcount, icount, verts, idx, tex, strings: strs, matrix, materials, subsets, matError };
}

// tail layout (D3DXMATERIAL-like), validated on every core mesh:
//   u32 M; M x { f32[16] D,A,S,E colours, f32 power, [v4: u32 ?, u32 blend, (u32 src, u32 dst), u32 alphaTest, (u32 ref, u32 func), u32[4]],
//               u32 nTex, nTex x { u32 len, utf16[len] } }
//   u32 S (= M); S x { u32 vStart, u32 vCount, u32 fStart, u32 fCount }   (subset i uses material i)
function parseMaterials(buf, version, off, vcount, icount) {
  let o = off;
  const u32 = () => { const v = buf.readUInt32LE(o); o += 4; return v; };
  const M = u32();
  if (M < 1 || M > 64) throw new Error('material count ' + M);
  const materials = [];
  for (let m = 0; m < M; m++) {
    const diffuse = [0, 1, 2, 3].map(k => buf.readFloatLE(o + k * 4));
    o += 68;                                             // 16 colour floats + power
    let alphaRef = null, alphaFunc = null, blend = null;
    if (version >= 4) {
      o += 4;                                            // unknown (0 in every file seen)
      if (u32()) blend = [u32(), u32()];                 // alpha blending on: D3DBLEND src, dst (e.g. 5,6 = SRCALPHA, INVSRCALPHA)
      if (u32()) { alphaRef = u32(); alphaFunc = u32(); }   // alpha test on: reference 0..255, D3DCMP function (5 = GREATER)
      o += 16;                                           // 4 more flags (unknown)
    }
    const nt = u32();
    if (nt > 8) throw new Error('texture count ' + nt);
    const names = [];
    for (let t = 0; t < nt; t++) { const len = u32(); if (len > 260) throw new Error('name length ' + len); names.push(buf.toString('utf16le', o, o + len * 2)); o += len * 2; }
    materials.push({ tex: names.find(s => /\.(png|dds|tga|jpg|bmp)$/i.test(s)) || names[0] || null, diffuse, alphaRef, alphaFunc, blend });
  }
  const S = u32();
  if (S !== M) throw new Error(`subset count ${S} != material count ${M}`);
  const subsets = [];
  let f = 0;
  for (let s = 0; s < S; s++) {
    const vStart = u32(), vCount = u32(), fStart = u32(), fCount = u32();
    if (fStart !== f || vStart + vCount > vcount) throw new Error('subset table');
    subsets.push({ fStart, fCount }); f += fCount;
  }
  if (f !== icount / 3) throw new Error('subset faces ' + f);
  return { materials, subsets };
}

// The header matrix is the mesh's node transform (row-vector convention: p' = [x y z 1] * M).
// Applying it assembles characters (parts are stored bone-local, right limbs as mirrored copies of the left)
// and places slot items / NPC parts where they sit on the model. Weapons keep raw vertices: their matrix
// is the hand-attachment offset, and the raw pose is the clean standalone orientation.
function applyMatrix(mesh) {
  const m = mesh.matrix;
  if (!m || m.length !== 16) return mesh;
  const ident = m.every((v, i) => Math.abs(v - ([0, 5, 10, 15].includes(i) ? 1 : 0)) < 1e-6);
  if (ident) return mesh;
  const a = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]], t = [m[12], m[13], m[14]];
  const det = a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6]);
  if (!isFinite(det) || Math.abs(det) < 1e-12) return mesh;          // degenerate: keep raw
  // normals: n' = n * inverse(A)^T  ==  n * cof(A) / det
  const cof = [
    a[4] * a[8] - a[5] * a[7], -(a[3] * a[8] - a[5] * a[6]), a[3] * a[7] - a[4] * a[6],
    -(a[1] * a[8] - a[2] * a[7]), a[0] * a[8] - a[2] * a[6], -(a[0] * a[7] - a[1] * a[6]),
    a[1] * a[5] - a[2] * a[4], -(a[0] * a[5] - a[2] * a[3]), a[0] * a[4] - a[1] * a[3]];
  for (const v of mesh.verts) {
    const [x, y, z] = v.p, [nx, ny, nz] = v.n;
    v.p = [0, 1, 2].map(j => x * a[j] + y * a[3 + j] + z * a[6 + j] + t[j]);
    const n = [0, 1, 2].map(j => (nx * cof[j] + ny * cof[3 + j] + nz * cof[6 + j]) / det);
    const l = Math.hypot(n[0], n[1], n[2]);
    v.n = l > 1e-12 ? n.map(c => c / l) : [nx, ny, nz];
  }
  if (det < 0) for (let k = 0; k + 2 < mesh.idx.length; k += 3) { const s = mesh.idx[k + 1]; mesh.idx[k + 1] = mesh.idx[k + 2]; mesh.idx[k + 2] = s; }
  mesh.applied = true;
  return mesh;
}

// matNames: one name per material (string allowed for a single material); faces are grouped by subset
function toObj(mesh, name, mtlFile, matNames) {
  const names = Array.isArray(matNames) ? matNames : [matNames];
  const subsets = mesh.subsets && mesh.subsets.length === names.length ? mesh.subsets : [{ fStart: 0, fCount: mesh.idx.length / 3 }];
  const L = [`# Bubble Fighter ${name}  verts=${mesh.vcount} tris=${mesh.icount / 3}${names.length > 1 ? '  materials=' + names.length : ''}`];
  if (mtlFile) L.push(`mtllib ${mtlFile}`);
  const single = subsets.length === 1;                                    // one material: usemtl once, up front
  if (mtlFile && single) L.push(`usemtl ${names[0]}`);
  for (const v of mesh.verts) L.push(`v ${v.p[0]} ${v.p[1]} ${v.p[2]}`);
  for (const v of mesh.verts) L.push(`vt ${v.uv[0]} ${1 - v.uv[1]}`);   // flip V for OBJ convention
  for (const v of mesh.verts) L.push(`vn ${v.n[0]} ${v.n[1]} ${v.n[2]}`);
  subsets.forEach((s, i) => {
    if (mtlFile && !single) L.push(`usemtl ${names[Math.min(i, names.length - 1)]}`);   // several: before each subset's faces
    for (let t = s.fStart * 3; t < (s.fStart + s.fCount) * 3; t += 3) {
      const a = mesh.idx[t] + 1, b = mesh.idx[t + 1] + 1, c = mesh.idx[t + 2] + 1;
      L.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
    }
  });
  return L.join('\n') + '\n';
}
// entries: [{ name, tex (relative path or null), diffuse [r,g,b,a], alpha }]; alpha = null (opaque) | { mode: 'test', thr } | { mode: 'blend' }.
// A see-through material also gets map_d (same image), so Blender uses the texture's alpha;
// the "# bf_alpha" comment carries the exact mode for the viewer builder (other programs ignore comments).
function toMtlMulti(entries) {
  return entries.map(m => {
    const d = (m.diffuse || [1, 1, 1, 1]).slice(0, 3).map(v => +(+v).toFixed(4));
    let s = `newmtl ${m.name}\n${m.note ? '# ' + m.note + '\n' : ''}Ka 1 1 1\nKd ${d.join(' ')}\nd 1\nillum 1\n`;
    if (m.tex) s += `map_Kd ${m.tex}\n`;
    if (m.tex && m.alpha) s += `# bf_alpha ${m.alpha.mode}${m.alpha.mode === 'test' ? ' ' + m.alpha.thr : ''}\nmap_d ${m.tex}\n`;
    return s;
  }).join('\n');
}
function toMtl(matName, texFile) { return toMtlMulti([{ name: matName, tex: texFile }]); }

// decode a texture entry to a viewable file next to the obj
function exportTexture(pk, e, destNoExt) {
  const { decodeEntry } = require('./codec.js');
  const data = decodeEntry(pk, e);
  const ext = (e.name.match(/\.([^.\/]+)$/) || [, 'bin'])[1].toLowerCase();
  if (ext === 'dds') {
    try { const { decodeDDS, png } = require('./dds2png.js'); const d = decodeDDS(data); fs.writeFileSync(destNoExt + '.png', png(d.width, d.height, d.rgba)); return path.basename(destNoExt) + '.png'; }
    catch (err) { fs.writeFileSync(destNoExt + '.dds', data); return path.basename(destNoExt) + '.dds'; }
  }
  fs.writeFileSync(destNoExt + '.' + ext, data);
  return path.basename(destNoExt) + '.' + ext;
}

function run(packFile, matchSub, outDir) {
  const pk = openPack(packFile);
  fs.mkdirSync(outDir, { recursive: true });
  const meshEntries = pk.entries.filter(e => /\.msh$/i.test(e.name) && (!matchSub || e.name.toLowerCase().includes(matchSub.toLowerCase())));
  let done = 0;
  for (const e of meshEntries) {
    const buf = decodeEntry(pk, e);
    let mesh;
    try { mesh = parseMsh(buf); } catch (err) { console.log(`  skip ${e.name}: ${err.message}`); continue; }
    const base = e.name.replace(/\\/g, '/').replace(/\.msh$/i, '').replace(/[\/]/g, '__');
    const matName = base.split('__').pop();
    // texture: look for the referenced texture entry in the same pack (match basename), decode it
    let texFile = null;
    if (mesh.tex) {
      const texBase = mesh.tex.split(/[\/\\]/).pop().toLowerCase();
      const te = pk.entries.find(x => x.name.toLowerCase().endsWith('/' + texBase) || x.name.toLowerCase() === texBase ||
        x.name.toLowerCase().split('/').pop() === texBase);
      if (te) { try { texFile = exportTexture(pk, te, path.join(outDir, base + '_tex')); } catch (err) {} }
    }
    const mtlFile = texFile ? base + '.mtl' : null;
    if (mtlFile) fs.writeFileSync(path.join(outDir, mtlFile), toMtl(matName, texFile));
    fs.writeFileSync(path.join(outDir, base + '.obj'), toObj(mesh, e.name, mtlFile, matName));
    console.log(`  ${e.name} -> ${base}.obj  verts=${mesh.vcount} tris=${mesh.icount / 3} tex=${texFile || '-'}${mesh.tex ? ' (ref ' + mesh.tex + ')' : ''}`);
    done++;
  }
  closePack(pk);
  console.log(`converted ${done} mesh(es) to ${outDir}`);
}

module.exports = { parseMsh, applyMatrix, toObj, toMtl, toMtlMulti };
if (require.main === module) {
  const [packFile, matchSub, outDir] = process.argv.slice(2);
  if (!packFile || !outDir) { console.log('usage: node msh2obj.js <pack.pkn> <matchSubstr|""> <outDir>'); process.exit(1); }
  run(packFile, matchSub || null, outDir);
}
