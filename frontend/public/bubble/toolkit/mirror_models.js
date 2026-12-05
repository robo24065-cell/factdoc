// Bring <dest> up to date with <newRoot>, touching as little as possible (dest may be a synced cloud folder).
//  1. copy files that are missing in dest or whose bytes differ
//  2. files in dest that newRoot no longer has are deleted ONLY when they are byte-identical to the same path in
//     one of the --old roots (i.e. provably an earlier generated output); anything else is left alone and listed
// Usage: node mirror_models.js <newRoot> <dest> [--old <root>]... [--dry]
'use strict';
const fs = require('fs'), path = require('path');
const argv = process.argv.slice(2), dry = argv.includes('--dry');
const olds = []; for (let i = 0; i < argv.length; i++) if (argv[i] === '--old') olds.push(argv[++i]);
const [newRoot, dest] = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--old');
if (!newRoot || !dest) { console.log('usage: node mirror_models.js <newRoot> <dest> [--old <root>]... [--dry]'); process.exit(1); }

function walk(root, rel = '', out = []) {
  if (!fs.existsSync(path.join(root, rel))) return out;
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) walk(root, r, out); else out.push(r);
  }
  return out;
}
const same = (a, b) => { try { const sa = fs.statSync(a), sb = fs.statSync(b); return sa.size === sb.size && fs.readFileSync(a).equals(fs.readFileSync(b)); } catch (e) { return false; } };

const newFiles = walk(newRoot), newSet = new Set(newFiles.map(f => f.toLowerCase()));
let unchanged = 0, changed = 0, added = 0, bytes = 0;
for (const r of newFiles) {
  const nf = path.join(newRoot, r), df = path.join(dest, r);
  const exists = fs.existsSync(df);
  if (exists && same(nf, df)) { unchanged++; continue; }
  exists ? changed++ : added++;
  bytes += fs.statSync(nf).size;
  if (!dry) { fs.mkdirSync(path.dirname(df), { recursive: true }); fs.copyFileSync(nf, df); }
}
const stale = walk(dest).filter(r => !newSet.has(r.toLowerCase()));
let removed = 0; const kept = []; const dirs = new Set();
for (const r of stale) {
  const df = path.join(dest, r);
  if (olds.some(o => same(df, path.join(o, r)))) { removed++; dirs.add(path.dirname(df)); if (!dry) fs.unlinkSync(df); }
  else kept.push(r);
}
if (!dry) for (const d of [...dirs].sort((a, b) => b.length - a.length)) { try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch (e) { /* ignore */ } }
console.log(`${dry ? '[dry run] ' : ''}unchanged=${unchanged} changed=${changed} added=${added} copied=${(bytes / 1048576).toFixed(1)}MB  stale removed=${removed} kept(unknown)=${kept.length}`);
kept.slice(0, 20).forEach(r => console.log('  kept: ' + r));
