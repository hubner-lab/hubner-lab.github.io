// The metadata of a JPEG, taken out without touching the picture. No imports: Node tests this file
// as it is (tests/portal/jpeg.test.mjs). scripts/portal_rest.py applies the same rule again.

// APP1 (Exif, with the camera and the place; XMP), APP13 (Photoshop, IPTC) and comments. JFIF,
// the colour profile (APP2) and APP14 stay: they say how to show the pixels.
const DROPPED = new Set([0xe1, 0xed, 0xfe]);

/**
 * The same JPEG without its metadata segments. Only the headers before the picture data are read;
 * the picture data is copied as it is. A file with nothing to drop, and anything that does not
 * read as a JPEG, comes back unchanged.
 */
export function stripMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const kept = [bytes.subarray(0, 2)];
  let at = 2;
  let dropped = false;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (marker === 0xda || marker === 0xd9) break; // the picture data starts: no more headers
    if (marker === 0xff) { at += 1; continue; }    // fill byte before a marker
    const alone = marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);
    const end = alone ? at + 2 : at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
    if (end > bytes.length || (!alone && end < at + 4)) return bytes;
    if (DROPPED.has(marker)) dropped = true;
    else kept.push(bytes.subarray(at, end));
    at = end;
  }
  if (!dropped) return bytes;
  kept.push(bytes.subarray(at));
  const out = new Uint8Array(kept.reduce((n, part) => n + part.length, 0));
  let to = 0;
  for (const part of kept) {
    out.set(part, to);
    to += part.length;
  }
  return out;
}
