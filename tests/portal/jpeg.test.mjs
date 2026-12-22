// node --test tests/portal/jpeg.test.mjs   (needs no build)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripMetadata } from '../../src/members/jpeg.ts';

const segment = (marker, body) => {
  const b = Buffer.from(body, 'latin1');
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(b.length + 2, 2);
  return Buffer.concat([head, b]);
};
const soi = Buffer.from([0xff, 0xd8]);
// The picture data holds bytes that look like a header: they must come through untouched.
const scan = Buffer.concat([segment(0xda, '\x01\x01\x00\x00\x3f\x00'), Buffer.from([0x12, 0xff, 0x00, 0xff, 0xe1, 0x34, 0xff, 0xd9])]);
const jfif = segment(0xe0, 'JFIF\0\x01\x01');
const profile = segment(0xe2, 'ICC_PROFILE\0\x01\x01data');
const adobe = segment(0xee, 'Adobe\0d\0\0\0\0\x01');
const frame = segment(0xc0, '\x08\x02\x80\x02\x80\x01\x01\x11\x00');
const strip = (...parts) => Buffer.from(stripMetadata(Buffer.concat(parts)));

test('Exif, XMP, Photoshop and comments go; JFIF, the profile, APP14 and the picture stay', () => {
  const out = strip(soi, jfif, segment(0xe1, 'Exif\0\0MM'), segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0x'),
    profile, segment(0xed, 'Photoshop 3.0\0'), segment(0xfe, 'taken at home'), adobe, frame, scan);
  assert.deepEqual(out, Buffer.concat([soi, jfif, profile, adobe, frame, scan]));
});

test('a fill byte before a marker is no obstacle', () => {
  const out = strip(soi, Buffer.from([0xff]), segment(0xe1, 'Exif\0\0MM'), frame, scan);
  assert.deepEqual(out, Buffer.concat([soi, frame, scan]));
});

test('a clean file comes back as the same bytes', () => {
  const clean = Buffer.concat([soi, jfif, profile, frame, scan]);
  assert.equal(stripMetadata(clean), clean);
});

test('what is not a JPEG, or is cut short, comes back unchanged', () => {
  for (const bytes of [Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.concat([soi, Buffer.from([0xff, 0xe1, 0xff, 0xff, 0x45])]), soi]) {
    assert.equal(stripMetadata(bytes), bytes);
  }
});
