// Full Bubble Fighter pkn entry decoder (handles all flags, including the per-file
// encryption). Key derivation ported from BubbleFighter_PKNPacker (Apache-2.0),
// DeriveResourceKey in Source/PKNPacker.Core/ArchiveCodec.cpp.
'use strict';
const zlib = require('zlib');
const snow = require('./snow2.js');
const { readStored } = require('./pkn.js');

// key[i] = (i + (uri[i % uriLen] & 255) * ((i % 5) + idxKey[i % 16] + 2)) & 0xff ; first 16 used as SNOW key
function deriveResourceKey(uri, key16) {
  const out = Buffer.alloc(16);
  for (let i = 0; i < 16; i++)
    out[i] = (i + (uri.charCodeAt(i % uri.length) & 255) * ((i % 5) + key16[i % 16] + 2)) & 0xff;
  return out;
}

// flags: 0 plain | 1 zlib | 2 whole-encrypted | 3 zlib+whole-encrypted | 4 first-1024 encrypted
function decodeEntry(pack, e) {
  const stored = readStored(pack, e);
  const key = deriveResourceKey(e.name, e.key);
  let buf;
  if (e.flags & 2) {
    buf = snow.decrypt(stored, key);                              // whole stream
  } else if (e.flags & 4) {
    const encLen = Math.min(1024, stored.length) & ~3;            // encrypted prefix (4-aligned)
    const dec = snow.decrypt(stored.subarray(0, encLen), key);
    buf = Buffer.concat([dec, stored.subarray(encLen)]);
  } else {
    buf = Buffer.from(stored);
  }
  if (e.flags & 1) buf = zlib.inflateSync(buf);
  return buf.subarray(0, e.size);
}

module.exports = { deriveResourceKey, decodeEntry };

if (require.main === module) {
  const { openPack, closePack } = require('./pkn.js');
  const dir = 'G:\\내 드라이브\\BubbleFighter\\BubbleFighter\\Packs';
  const tests = [
    ['ModelsWeapon_00011.pkn', 1],   // Gun.msh (flag2)
    ['ModelsWeapon_00011.pkn', 2],   // Gun.mtn (flag1)
    ['ConfigSh_00000.pkn', 0],       // ShopItem2.xml (flag3)
    ['Scenes_00000.pkn', 14],        // SceneEffectMgr.lua (flag3)
  ];
  for (const [pf, idx] of tests) {
    const pk = openPack(dir + '\\' + pf);
    const e = pk.entries[idx];
    const out = decodeEntry(pk, e);
    const head = out.subarray(0, 32);
    const asc = head.toString('latin1').replace(/[^\x20-\x7e]/g, '.');
    console.log(`${pf} #${idx} ${e.name} fl=${e.flags} size=${e.size} -> decoded ${out.length} bytes`);
    console.log(`   hex: ${head.toString('hex')}`);
    console.log(`   txt: |${asc}|`);
    closePack(pk);
  }
}
