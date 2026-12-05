// Print render_png.js specs for dressed characters built from a converted OBJ tree.
// Usage: node outfit_specs.js <modelsRoot> <char> "<id,id>" ["<id,id>" ...]
'use strict';
const fs = require('fs'), path = require('path');
const shop = require('./shopitems.json'), byId = new Map(shop.items.map(it => [it.itemId, it]));
const [root, ch, ...outfits] = process.argv.slice(2);
const cdir = path.join(root, 'Models/Characters', ch);
const itemDir = {};
for (const s of fs.readdirSync(cdir)) if (/^\d+$/.test(s)) for (const id of fs.readdirSync(path.join(cdir, s))) itemDir[id] = path.join(cdir, s, id);
const DEF = ['Head', 'Face', 'Eyebrow', 'BodyU', 'BodyD', 'ArmL', 'ArmR', 'HandL', 'HandR', 'Legs', 'Feet'];
for (const o of outfits) {
  const ids = o ? o.split(',') : [], off = new Set(), files = [];
  for (const id of ids) {
    const it = byId.get(id), d = itemDir[id];
    if (!d) { console.error('no folder for ' + id); continue; }
    const objs = fs.readdirSync(d).filter(f => f.endsWith('.obj'));
    (it ? (it.partLocation + ' ' + it.secPartLocation).trim().split(/\s+/) : []).concat(objs.map(f => f.replace('.obj', ''))).forEach(p => off.add(p.toLowerCase()));
    if (it && /NoEyebrows/.test(it.options)) off.add('eyebrow');
    files.push(...objs.map(f => path.join(d, f)));
  }
  const base = DEF.filter(p => !off.has(p.toLowerCase())).map(p => path.join(cdir, 'Default', p + '.obj')).filter(f => fs.existsSync(f));
  process.stdout.write([...base, ...files].join('+').split(path.sep).join('/') + '\n');
}
