// Pick sample outfits per character (from the game's set table, plus single hats/shoes) and print outfit_specs arguments.
// Usage: node sample_outfits.js <modelsRoot> <perChar> -> lines "<char>\t<id,id,...>"
'use strict';
const fs = require('fs'), path = require('path');
const shop = require('./shopitems.json');
const [root, perArg] = process.argv.slice(2);
const per = +perArg || 3;
const byId = new Map(shop.items.map(it => [it.itemId, it]));
const model = (id) => { const it = byId.get(id); return it && it.modelFrom ? it.modelFrom : id; };
const sets = shop.sets.slice(1).filter(r => r[0]).map(r => ({ name: r[2], ids: r.slice(7, 17).filter(x => x && x !== '0').map(model) }));
const MAIN = 'LXBazzi Kephi Dao Leo Uni Lili Lucy LXLavi Su Twotop LXUni Bazzi Ethi Mos Rhea Dizni LXMarid Marid Lavi'.split(' ');
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
for (const ch of MAIN) {
  const cdir = path.join(root, 'Models/Characters', ch), have = new Set();
  for (const s of fs.readdirSync(cdir)) if (/^\d+$/.test(s)) for (const id of fs.readdirSync(path.join(cdir, s))) have.add(id);
  const ok = sets.filter(s => s.ids.length >= 3 && s.ids.every(id => have.has(id)));
  const picks = [];
  for (let k = 0; k < per && ok.length; k++) picks.push(ok.splice(Math.floor(rnd() * ok.length), 1)[0]);
  console.log(ch + '\t' + ['', ...picks.map(p => p.ids.join(','))].map(s => JSON.stringify(s)).join(' ') + '\t' + picks.map(p => p.name).join(' / '));
}
