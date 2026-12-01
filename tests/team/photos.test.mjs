// node --test tests/team/photos.test.mjs
// The photos of the Team page, checked on the source files, before any build.
// A photo in src/assets/team/ has the format the members portal stores (firebase/firestore.rules,
// validPhoto; scripts/members_sync.py): a JPEG, square, 256 to 1024 px, 2 000 to 262 144 bytes,
// and no Exif block, which is where a camera writes the place a picture was taken. The portal
// tells a member that "location data is removed", and the import of the hand-written entries
// hands these bytes to the database unchanged, so a file that breaks the format here would be
// refused there, or would publish what the portal promises to drop.
// A team file names the photo that carries its own name, so a photo cannot end up on another
// person's card through a mistyped line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const PHOTOS = here('../../src/assets/team/');
const TEAM = here('../../src/content/team/');

const MIN_BYTES = 2000;
const MAX_BYTES = 262144;
const MIN_SIDE = 256;
const MAX_SIDE = 1024;

/**
 * Reads the segments of a JPEG up to the first scan: the size of the picture from its frame
 * header, and whether an APP1 segment holds Exif data. Throws on anything that is not a JPEG.
 */
export function readJpeg(bytes) {
  assert.ok(bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8, 'does not start as a JPEG');
  let width, height, exif = false;
  let at = 2;
  while (at + 4 <= bytes.length) {
    assert.equal(bytes[at], 0xff, `no segment marker at byte ${at}`);
    const marker = bytes[at + 1];
    if (marker === 0xff) { at += 1; continue; }                          // fill byte before a marker
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { at += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) break;                       // end of image, start of scan
    const length = bytes.readUInt16BE(at + 2);
    assert.ok(length >= 2 && at + 2 + length <= bytes.length, `a segment at byte ${at} runs past the file`);
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame) {
      height = bytes.readUInt16BE(at + 5);
      width = bytes.readUInt16BE(at + 7);
    }
    if (marker === 0xe1 && bytes.subarray(at + 4, at + 10).toString('latin1') === 'Exif\0\0') exif = true;
    at += 2 + length;
  }
  assert.ok(width > 0 && height > 0, 'no frame header: the size cannot be read');
  return { width, height, exif };
}

const photos = existsSync(PHOTOS) ? readdirSync(PHOTOS).sort() : [];
const team = readdirSync(TEAM).filter((f) => f.endsWith('.md')).sort();

test('the reader tells a JPEG, its size and an Exif block', () => {
  const segment = (marker, body) => {
    const head = Buffer.alloc(4);
    head[0] = 0xff; head[1] = marker; head.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([head, body]);
  };
  const frame = (w, h) => {
    const body = Buffer.alloc(6);
    body[0] = 8; body.writeUInt16BE(h, 1); body.writeUInt16BE(w, 3); body[5] = 3;
    return segment(0xc2, body);
  };
  const soi = Buffer.from([0xff, 0xd8]);
  const scan = Buffer.from([0xff, 0xda, 0x00, 0x02]);
  const plain = Buffer.concat([soi, segment(0xe0, Buffer.from('JFIF\0')), frame(640, 480), scan]);
  assert.deepEqual(readJpeg(plain), { width: 640, height: 480, exif: false });
  const tagged = Buffer.concat([soi, segment(0xe1, Buffer.from('Exif\0\0MM')), frame(300, 300), scan]);
  assert.deepEqual(readJpeg(tagged), { width: 300, height: 300, exif: true });
  // An XMP packet is an APP1 segment too, and it is not Exif.
  const xmp = Buffer.concat([soi, segment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0')), frame(300, 300), scan]);
  assert.equal(readJpeg(xmp).exif, false);
  assert.throws(() => readJpeg(Buffer.from('\x89PNG\r\n\x1a\n0000', 'latin1')), /does not start as a JPEG/);
  assert.throws(() => readJpeg(Buffer.concat([soi, scan])), /no frame header/);
});

test('src/assets/team/ holds .jpg files only', () => {
  const others = photos.filter((f) => !/^[a-z0-9]+(-[a-z0-9]+)*\.jpg$/.test(f));
  assert.deepEqual(others, [], 'a photo is <slug>.jpg, in the letters a team file name may have');
});

for (const file of photos.filter((f) => f.endsWith('.jpg'))) {
  test(`${file}: a square JPEG in the portal's format, without Exif data`, () => {
    const bytes = readFileSync(path.join(PHOTOS, file));
    assert.ok(bytes.length >= MIN_BYTES && bytes.length <= MAX_BYTES,
      `${bytes.length} bytes, allowed are ${MIN_BYTES} to ${MAX_BYTES}`);
    const { width, height, exif } = readJpeg(bytes);
    assert.equal(width, height, `${width}x${height}: not a square`);
    assert.ok(width >= MIN_SIDE && width <= MAX_SIDE, `${width} px wide, allowed are ${MIN_SIDE} to ${MAX_SIDE}`);
    assert.equal(exif, false, 'the file carries an Exif block (it can hold where the picture was taken)');
  });
}

test('a team file names the photo that carries its own name, and that photo exists', () => {
  let named = 0;
  for (const file of team) {
    const source = readFileSync(path.join(TEAM, file), 'utf8');
    const front = /^---\n([\s\S]*?)\n---/.exec(source);
    assert.ok(front, `${file}: no front matter`);
    const lines = front[1].split('\n').filter((line) => /^photo\s*:/.test(line));
    assert.ok(lines.length <= 1, `${file}: more than one photo line`);
    if (lines.length === 0) continue;
    // Written by hand it is a bare scalar, the sync writes a JSON string.
    const value = lines[0].replace(/^photo\s*:\s*/, '').trim().replace(/^(["'])(.*)\1$/, '$2');
    const slug = file.replace(/\.md$/, '');
    assert.equal(value, `../../assets/team/${slug}.jpg`, `${file}: the photo line`);
    assert.ok(photos.includes(`${slug}.jpg`), `${file}: names a photo that is not in src/assets/team/`);
    named += 1;
  }
  assert.ok(named > 0, 'no team file names a photo: the check would test nothing');
});
