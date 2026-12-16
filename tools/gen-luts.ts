// Write assets/luts/*.lut (binary, see encodeLutBinary) from the .cube files, for the app.
// Run: npx tsx tools/gen-luts.ts
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { encodeLutBinary, parseCube } from '../src/color/lut';

const dir = new URL('../assets/luts/', import.meta.url);
for (const f of readdirSync(dir).filter((n) => n.endsWith('.cube'))) {
  const bin = encodeLutBinary(parseCube(readFileSync(new URL(f, dir), 'utf8')));
  writeFileSync(new URL(f.replace(/\.cube$/, '.lut'), dir), bin);
  console.log(f, '->', bin.length, 'bytes');
}
