// Reader for Excel 2003 XML spreadsheets (the game's Config/*.xml), plus a CLI that shows each sheet's header rows
// and the rows that contain given values.
// Usage: node xls_xml.js <packsDir> <Config/File.xml> [value ...]
'use strict';
const fs = require('fs'), path = require('path');

const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');
// -> [{ name, rows: [[cell values]] }]; empty cells are '' and ss:Index gaps are honoured
function parseWorkbook(text) {
  const sheets = [];
  const wsRe = /<Worksheet\b[^>]*?ss:Name="([^"]*)"[^>]*>([\s\S]*?)<\/Worksheet>/g;
  let w;
  while ((w = wsRe.exec(text))) {
    const rows = [];
    const rowRe = /<Row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Row>)/g;
    let r;
    while ((r = rowRe.exec(w[2]))) {
      const ri = /ss:Index="(\d+)"/.exec(r[1]);
      if (ri) while (rows.length < +ri[1] - 1) rows.push([]);
      const cells = [];
      const cellRe = /<Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Cell>)/g;
      let c;
      while ((c = cellRe.exec(r[2] || ''))) {
        const ci = /ss:Index="(\d+)"/.exec(c[1]);
        if (ci) while (cells.length < +ci[1] - 1) cells.push('');
        const d = /<(?:ss:)?Data\b[^>]*>([\s\S]*?)<\/(?:ss:)?Data>/.exec(c[2] || '');
        cells.push(d ? unesc(d[1].replace(/<[^>]+>/g, '')) : '');
      }
      rows.push(cells);
    }
    sheets.push({ name: unesc(w[1]), rows });
  }
  return sheets;
}
module.exports = { parseWorkbook };

if (require.main === module) {
  const { openPack, closePack } = require('./pkn.js');
  const { decodeEntry } = require('./codec.js');
  const [packDir, want, ...vals] = process.argv.slice(2);
  let buf = null;
  for (const f of fs.readdirSync(packDir).filter(f => /\.pkn$/i.test(f)).sort()) {
    const pk = openPack(path.join(packDir, f));
    const e = pk.entries.find(e => e.name.replace(/\\/g, '/').toLowerCase() === want.toLowerCase());
    if (e) buf = decodeEntry(pk, e);
    closePack(pk);
    if (buf) break;
  }
  if (!buf) { console.log('not found: ' + want); process.exit(1); }
  const sheets = parseWorkbook(buf.toString(buf[0] === 0xff && buf[1] === 0xfe ? 'utf16le' : 'utf8'));
  for (const s of sheets) {
    console.log(`\n== sheet "${s.name}": ${s.rows.length} rows, max cols ${Math.max(0, ...s.rows.map(r => r.length))}`);
    s.rows.slice(0, 4).forEach((r, i) => console.log(`  [${i + 1}] ${JSON.stringify(r).slice(0, 700)}`));
    let shown = 0;
    s.rows.forEach((r, i) => { if (shown < 6 && vals.some(v => r.includes(v))) { console.log(`  match row ${i + 1}: ${JSON.stringify(r).slice(0, 700)}`); shown++; } });
  }
}
