// node --test tests/portal/gallery.test.mjs   (needs no build)
// The pictures of the Gallery in the repository are what the portal and the sync job make:
// a JPEG within the sizes of GALLERY_IMAGE, without camera data, beside the file that names it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GALLERY_IMAGE } from '../../src/members/siteLimits.ts';

const dir = (p) => fileURLToPath(new URL(`../../src/${p}/`, import.meta.url));
const names = (p, ext) => (existsSync(dir(p)) ? readdirSync(dir(p)).filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length)).sort() : []);

/** Width and height from the first frame header. */
function size(b) {
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + b.readUInt16BE(i + 2);
  }
  assert.fail('no frame header');
}

test('every photo of the Gallery has its picture, and every picture its photo', (t) => {
  assert.deepEqual(names('assets/gallery', '.jpg'), names('content/gallery', '.md'));
  t.diagnostic(`${names('content/gallery', '.md').length} photos`);
});

test('every picture keeps the limits', () => {
  for (const name of names('assets/gallery', '.jpg')) {
    const bytes = readFileSync(`${dir('assets/gallery')}${name}.jpg`);
    assert.ok(bytes[0] === 0xff && bytes[1] === 0xd8, `${name} is not a JPEG`);
    assert.ok(bytes.length <= GALLERY_IMAGE.bytes, `${name}: ${bytes.length} bytes`);
    const [w, h] = size(bytes);
    assert.ok(Math.max(w, h) <= GALLERY_IMAGE.maxSide && w <= GALLERY_IMAGE.ratio * h && h <= GALLERY_IMAGE.ratio * w, `${name}: ${w} x ${h}`);
    assert.ok(!bytes.includes('Exif\0\0'), `${name} carries camera data`);
  }
});
