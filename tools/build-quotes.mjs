// Builds quotes.json from tools/quotes-source.txt
// Line format:  Origin | first half | second half [| note]
// Lines starting with "#" are sayings left out of the deck (with the reason).
import { readFileSync, writeFileSync } from 'node:fs';
const dir = new URL('.', import.meta.url);
const lines = readFileSync(new URL('quotes-source.txt', dir), 'utf8').split('\n').filter(l => l.trim());
const out = [], skipped = [];
for (const [i, line] of lines.entries()) {
  if (line.startsWith('#')) { skipped.push(line.slice(1).trim()); continue; }
  const p = line.split('|').map(s => s.trim());
  if (p.length < 3 || p.length > 4 || p.some(s => !s)) throw new Error(`Bad line ${i + 1}: ${line}`);
  const q = { id: out.length + 1, origin: p[0], first: p[1], second: p[2] };
  if (p[3]) q.note = p[3];
  out.push(q);
}
writeFileSync(new URL('../quotes.json', dir), JSON.stringify(out, null, 0).replace(/\},\{/g, '},\n{') + '\n');
console.log(`total lines ${lines.length}, in deck ${out.length}, left out ${skipped.length}`);
for (const s of skipped) console.log('  - ' + s);
