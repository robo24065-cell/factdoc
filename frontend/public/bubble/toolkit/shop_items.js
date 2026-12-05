// Read Config/ShopItem2.xml, save the item table as JSON, and compare it with the costume model folders.
// Usage: node shop_items.js <packsDir> <outJson>
'use strict';
const fs = require('fs'), path = require('path');
const { openPack, closePack } = require('./pkn.js');
const { decodeEntry } = require('./codec.js');
const { parseWorkbook } = require('./xls_xml.js');
const [packDir, outJson] = process.argv.slice(2);
const MAIN = 'LXBazzi Kephi Dao Leo Uni Lili Lucy LXLavi Su Twotop LXUni Bazzi Ethi Mos Rhea Dizni LXMarid Marid Lavi'.split(' ');
const MAINSET = new Set(MAIN.map(s => s.toLowerCase()));
const cnt = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const top = (o, k = 12) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, k).map(([a, b]) => `${a} ${b}`).join(' | ');

let xmlBuf = null;
const folders = {};    // char -> Map(itemId -> { series, parts:Set })
for (const f of fs.readdirSync(packDir).filter(f => /\.pkn$/i.test(f)).sort()) {
  const pk = openPack(path.join(packDir, f));
  for (const e of pk.entries) {
    const n = e.name.replace(/\\/g, '/'), p = n.split('/');
    if (n.toLowerCase() === 'config/shopitem2.xml') xmlBuf = decodeEntry(pk, e);
    if (/\.msh$/i.test(n) && /^models\/characters\//i.test(n) && MAINSET.has(p[2].toLowerCase()) && p.length === 6 && /^\d+$/.test(p[3]) && /^\d+$/.test(p[4])) {
      const m = folders[p[2]] || (folders[p[2]] = new Map());
      if (!m.has(p[4])) m.set(p[4], { series: p[3], parts: new Set() });
      m.get(p[4]).parts.add(p[5].replace(/\.msh$/i, ''));
    }
  }
  closePack(pk);
}
const sheets = parseWorkbook(xmlBuf.toString('utf8'));
const S = Object.fromEntries(sheets.map(s => [s.name, s.rows]));
for (const n of ['PartLocation', 'SlotLocation', 'Socket', 'MainCategory', 'SubCategory', 'icons']) {
  console.log(`\n== ${n} ==`);
  S[n].forEach(r => console.log('  ' + JSON.stringify(r).slice(0, 260)));
}
const head = S.ShopItem[0];
const col = (k) => head.indexOf(k);
const items = S.ShopItem.slice(1).filter(r => r[0]).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
console.log(`\nShopItem rows ${items.length}; columns: ${head.join(', ')}`);
const clothes = items.filter(it => it.mainCategory === 'Clothes');
const cats = {}; items.forEach(it => cnt(cats, it.mainCategory + '/' + it.subCategory));
console.log('categories: ' + top(cats, 60));
const pl = {}, opt = {}, fn = {}, sec = {}, dispOpt = {}, base = {};
clothes.forEach(it => { cnt(pl, it.partLocation.trim()); cnt(opt, it.options); cnt(fn, it.function + '/' + it.parameter); cnt(sec, it.secPartLocation); cnt(dispOpt, it.displayOption); cnt(base, it.baseLocation); });
console.log('clothes partLocation: ' + top(pl, 40));
console.log('clothes secPartLocation: ' + top(sec, 20));
console.log('clothes options: ' + top(opt, 30));
console.log('clothes function/parameter: ' + top(fn, 20));
console.log('clothes displayOption: ' + top(dispOpt, 20));
console.log('clothes baseLocation: ' + top(base, 20));

// folders vs table
const byId = new Map(items.map(it => [it.itemId, it]));
const usedAsModel = {}; items.forEach(it => { const m = it.modelFrom || it.itemId; (usedAsModel[m] = usedAsModel[m] || []).push(it.itemId); });
let noRow = 0, rowNoFolder = 0; const noRowSample = [];
const bz = folders.Bazzi;
for (const [id, f] of bz) if (!byId.has(id) && !usedAsModel[id]) { noRow++; if (noRowSample.length < 15) noRowSample.push(id + ':' + [...f.parts].join('+')); }
for (const it of clothes) { const m = it.modelFrom || it.itemId; if (/\bBazzi\b/.test(it.allowChr) || it.allowChr === 'all') if (!bz.has(m)) rowNoFolder++; }
console.log(`\nBazzi folders ${bz.size}; folders without any ShopItem row (by id or modelFrom) ${noRow}: ${noRowSample.join(', ')}`);
console.log(`clothes rows allowed for Bazzi whose model folder is missing: ${rowNoFolder}`);
// partLocation vs folder parts (Bazzi)
let agree = 0, differ = 0; const diffs = {};
for (const [id, f] of bz) {
  const it = byId.get(id); if (!it) continue;
  const a = [...f.parts].map(s => s.toLowerCase()).sort().join('+'), b = it.partLocation.trim().split(/\s+/).filter(Boolean).map(s => s.toLowerCase()).sort().join('+');
  if (a === b) agree++; else { differ++; cnt(diffs, `folder ${a} / table ${b}`); }
}
console.log(`Bazzi: folder parts == partLocation for ${agree}, differ ${differ}: ${top(diffs, 25)}`);
// how many items per char have names (own row or a row that uses them as model)
for (const ch of MAIN) {
  const m = folders[ch]; let named = 0;
  for (const id of m.keys()) if (byId.has(id) || usedAsModel[id]) named++;
  process.stdout.write(`${ch} ${named}/${m.size}  `);
}
console.log();
fs.writeFileSync(outJson, JSON.stringify({ head, items, sets: S.SetItem, subCategory: S.SubCategory, partLocation: S.PartLocation, socket: S.Socket, slotLocation: S.SlotLocation }));
console.log('saved ' + outJson);
