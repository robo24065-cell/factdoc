// pkn pack reader (Nexon rho5-family container as used by this game's Packs/*.pkn).
// Exports: openPack(file) -> { name, count, version, entries[], dataBase, fd }, readStored(pack, entry)
'use strict';
const fs = require('fs');
const path = require('path');
const snow = require('./snow2.js');

const BS = 1024;

function readAt(fd, off, len) {
  const b = Buffer.alloc(len);
  const r = fs.readSync(fd, b, 0, len, off);
  return b.subarray(0, r);
}

function openPack(file, opts = {}) {
  const prefix = opts.prefix ?? 'packs/';
  const salt = opts.salt ?? '';
  const base = path.basename(file);
  const full = prefix + base;
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  const ho = snow.headerOffset(full);
  const hk = snow.headerKeyArr(full, salt).subarray(0, 16);
  const hdr = snow.decrypt(readAt(fd, ho, 64), hk);
  const crc = hdr.readInt32LE(0), version = hdr[4], count = hdr.readInt32LE(5);
  if (crc !== version + count) { fs.closeSync(fd); throw new Error(`${base}: header check failed`); }
  const fo = ho + snow.filesInfoRelOffset(full);
  const fk = snow.filesInfoKeyArr(full, salt).subarray(0, 16);
  // table size unknown in advance: decrypt generously, grow when needed
  let want = Math.min(size - fo, Math.max(65536, count * 160));
  let dec = snow.decrypt(readAt(fd, fo, want), fk);
  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 4 > dec.length) throw new Error(`${base}: table overrun at entry ${i}`);
    const len = dec.readInt32LE(p);
    if (len < 0 || len > 1024) throw new Error(`${base}: bad path length ${len} at entry ${i} (p=${p})`);
    const need = p + 4 + len * 2 + 36;
    if (need > dec.length) {
      want = Math.min(size - fo, want * 2);
      dec = snow.decrypt(readAt(fd, fo, want), fk);
      if (need > dec.length) throw new Error(`${base}: table overrun (2) at entry ${i}`);
    }
    const name = dec.toString('utf16le', p + 4, p + 4 + len * 2);
    let q = p + 4 + len * 2;
    const checksum = dec.readInt32LE(q); q += 4;
    const flags = dec.readInt32LE(q); q += 4;
    const offset = dec.readInt32LE(q); q += 4;
    const size1 = dec.readInt32LE(q); q += 4;       // decompressed size
    const size2 = dec.readInt32LE(q); q += 4;       // stored (compressed) size
    const key = Buffer.from(dec.subarray(q, q + 16)); q += 16;
    let sum = (flags + offset + size1 + size2) | 0;
    for (const b of key) sum = (sum + b) | 0;
    entries.push({ index: i, name, checksum, flags, offset, size: size1, stored: size2, key, checksumOk: sum === checksum });
    p = q;
  }
  const tableEnd = fo + p;
  const dataBase = (tableEnd + BS - 1) & ~(BS - 1);
  return { file, base, full, fd, size, version, count, entries, headerOffset: ho, tableOffset: fo, tableEnd, dataBase };
}

function readStored(pack, e) {
  return readAt(pack.fd, pack.dataBase + e.offset * BS, e.stored);
}

function closePack(pack) { fs.closeSync(pack.fd); }

module.exports = { openPack, readStored, closePack, readAt, BS };

if (require.main === module) {
  const args = process.argv.slice(2);
  const limit = Number((args.find(a => a.startsWith('--n=')) || '--n=30').slice(4));
  for (const f of args.filter(a => !a.startsWith('--'))) {
    const pk = openPack(f);
    const bad = pk.entries.filter(e => !e.checksumOk).length;
    console.log(`=== ${pk.base}: version=${pk.version} count=${pk.count} headerOff=${pk.headerOffset} tableOff=${pk.tableOffset} tableEnd=${pk.tableEnd} dataBase=${pk.dataBase} size=${pk.size} badChecksums=${bad}`);
    for (const e of pk.entries.slice(0, limit)) {
      const head = readStored(pk, e).subarray(0, 12);
      console.log(`  #${String(e.index).padStart(4)} fl=${e.flags} blk=${String(e.offset).padStart(6)} size=${String(e.size).padStart(9)} stored=${String(e.stored).padStart(9)} key=${e.key.toString('hex')} ${e.checksumOk ? '' : 'CHK! '} ${head.toString('hex')} ${e.name}`);
    }
    closePack(pk);
  }
}
