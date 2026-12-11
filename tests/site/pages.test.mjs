// node --test tests/site/pages.test.mjs   (needs `pnpm build` first)
// The picture pages: the heads of the inner pages, the tiles of the home page, the IBCC part of
// Contact, the logos of the footer and the Gallery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const dist = here('../../dist/');
const page = (file) => readFileSync(path.join(dist, file), 'utf8');
const count = (html, re) => [...html.matchAll(re)].length;

test('Team, Publications and Gallery carry their title over a picture', () => {
  for (const file of ['team/index.html', 'publications/index.html', 'gallery/index.html']) {
    const html = page(file);
    assert.equal(count(html, /<h1\b/g), 1, `${file}: one h1`);
    const head = /<div\b[^>]*class="pagehead[^"]*"[^>]*>[\s\S]*?<h1\b/.exec(html)?.[0] ?? '';
    assert.match(head, /<img\b[^>]*\salt(="")?[\s>]/, `${file}: the head has no decorative picture`);
  }
});

test('the words on a picture keep a contrast of 4.5:1, whatever the picture holds', () => {
  const lin = (c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  for (const f of ['src/components/PageHead.astro', 'src/components/HomeTiles.astro']) {
    const m = /linear-gradient\(rgb\(34 18 8 \/ 0\), rgb\(34 18 8 \/ ([0-9.]+)\)/.exec(readFileSync(here(`../../${f}`), 'utf8'));
    assert.ok(m, `${f}: the scrim is not written as this test reads it`);
    const a = Number(m[1]);
    // the worst case is a white picture under the scrim; the words are --color-on-media, #F6F1E6
    const ground = [34, 18, 8].map((c) => a * c + (1 - a) * 255);
    const ratio = (lum([246, 241, 230]) + 0.05) / (lum(ground) + 0.05);
    assert.ok(ratio >= 4.5, `${f}: ${ratio.toFixed(2)}:1 over white`);
  }
});

test('the title on a picture takes the colour for words on media, not the ink of the theme', () => {
  assert.match(readFileSync(here('../../src/components/PageHead.astro'), 'utf8'), /\.title \{\s*color: var\(--color-on-media\);/);
});

test('home: four picture doors into the site', () => {
  const nav = /<nav\b[^>]*\sdata-tiles[^>]*>([\s\S]*?)<\/nav>/.exec(page('index.html'))?.[1] ?? '';
  assert.deepEqual([...nav.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((m) => m[1]), ['/research/', '/team/', '/publications/', '/gallery/']);
});

test('contact: IBCC with its link', () => {
  const part = /<section\b[^>]*\sdata-ibcc[^>]*>([\s\S]*?)<\/section>/.exec(page('contact/index.html'))?.[1] ?? '';
  assert.match(part, /href="https:\/\/ibcc\.co\.il\/"/);
});

test('footer: the two logos, linked, with no heading of affiliations', () => {
  const footer = /<footer\b[\s\S]*<\/footer>/.exec(page('index.html'))?.[0] ?? '';
  const logos = /<ul\b[^>]*\sdata-logos[^>]*>([\s\S]*?)<\/ul>/.exec(footer)?.[1] ?? '';
  assert.deepEqual([...new Set([...logos.matchAll(/<img\b[^>]*\salt="([^"]+)"/g)].map((m) => m[1]))], ['IBCC', 'Tel-Hai University']);
  assert.doesNotMatch(footer, /Affiliations|We are part of/);
});

test('gallery: every photo is a link to its large picture, each picture at most 80 KB', (t) => {
  const html = page('gallery/index.html');
  const dir = here('../../src/content/gallery/');
  const photos = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')).length : 0;
  const shots = [...html.matchAll(/<a\b[^>]*href="(\/gallery\/[^"]+-l\.webp)"[^>]*\sdata-shot[^>]*>\s*<img\b[^>]*src="(\/gallery\/[^"]+-s\.webp)"/g)];
  assert.equal(shots.length, photos, 'one link per photo of the repository');
  for (const [, large, small] of shots) {
    for (const file of [large, small]) assert.ok(statSync(path.join(dist, file)).size <= 80 * 1024, `${file} is over 80 KB`);
  }
  if (photos === 0) assert.ok(html.includes('Photos are coming soon.'), 'an empty Gallery says so');
  t.diagnostic(`gallery: ${photos} photos`);
});
