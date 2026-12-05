// Bubble Fighter .pkn extractor — fully decodes every entry (all flags 0-4,
// including the per-file encryption). Reconstructs the internal folder tree.
//   flag 0 plain | 1 zlib | 2 whole-encrypted | 3 zlib+encrypted | 4 first-1KiB encrypted
//
// Usage:
//   node unpack.js <pack.pkn | packsDir> <outDir> [--match substr]
'use strict';
const fs = require('fs');
const path = require('path');
const { openPack, closePack } = require('./pkn.js');
const { decodeEntry } = require('./codec.js');

const args = process.argv.slice(2);
const mi = args.indexOf('--match');
const match = mi >= 0 ? args[mi + 1] : null;
const positional = args.filter((a, i) => !a.startsWith('--') && (mi < 0 || i !== mi + 1));
const [input, outDir] = positional;

const packs = fs.statSync(input).isDirectory()
  ? fs.readdirSync(input).filter(n => n.toLowerCase().endsWith('.pkn')).sort().map(n => path.join(input, n))
  : [input];

const stat = { files: 0, bytes: 0, fail: 0 };
for (const pf of packs) {
  const pk = openPack(pf);
  for (const e of pk.entries) {
    if (match && !e.name.toLowerCase().includes(match.toLowerCase())) continue;
    const dest = path.join(outDir, e.name.replace(/\\/g, '/'));
    try {
      const out = decodeEntry(pk, e);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, out);
      stat.files++; stat.bytes += out.length;
    } catch (err) { stat.fail++; console.error('FAIL', e.name, err.message); }
  }
  closePack(pk);
}
console.log(`packs=${packs.length} extracted=${stat.files} fail=${stat.fail} bytesOut=${stat.bytes}`);
