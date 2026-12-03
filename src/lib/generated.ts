// Reads a file the members sync wrote into src/data/site/ (facts.json, texts.json): what an admin
// saved in the Site tab of /members, checked by the sync job and committed by it.
// The file may be missing (nothing was saved yet), and the code that asks must never fail over
// it: every problem gives null, and the caller keeps what the repository holds.
//
// Two ways to the same file. In a build, Vite hands the folder over through import.meta.glob. In
// plain Node (the tests, scripts/contact-map.mjs, scripts/social-image.mjs) there is no Vite, and
// the file is read from the disk. `import.meta.env` tells the two apart: Vite defines it, Node
// does not, so Node never reaches the glob call it would not understand.
import { readFileSync } from 'node:fs';

const bundled: Record<string, string> | null = import.meta.env
  ? import.meta.glob<string>('../data/site/*.json', { eager: true, query: '?raw', import: 'default' })
  : null;

/**
 * The parsed JSON of src/data/site/<name>.json, or null when the file is missing, unreadable or
 * not JSON. `dir` replaces the folder (Node only; the tests use a temporary one).
 */
export function readGenerated(name: string, dir?: URL): unknown {
  try {
    let text: string | undefined;
    if (bundled !== null && dir === undefined) text = bundled[`../data/site/${name}.json`];
    else text = readFileSync(new URL(`${name}.json`, dir ?? new URL('../data/site/', import.meta.url)), 'utf8');
    return typeof text === 'string' ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
