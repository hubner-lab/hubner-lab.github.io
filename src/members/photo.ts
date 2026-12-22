// Square photo: pan + zoom crop, stepped downscale to 640 x 640, JPEG quality lowered until the
// result fits. Re-encoding through a canvas drops what the chosen file held, but a browser may write
// an Exif block of its own (the update job refuses the site build over one, 2026-12), so every
// encoded picture goes through stripMetadata() before it is hashed, shown or stored.

import { stripMetadata } from './jpeg';
import { GALLERY_IMAGE, gallerySize } from './siteLimits';

export const PHOTO_SIZE = 640;
export const PHOTO_MAX_BYTES = 200 * 1024;

export interface PhotoResult {
  bytes: Uint8Array;
  rev: string;
  url: string; // object URL for the preview
  /** Width and height in pixels; a photo cropped here is always PHOTO_SIZE. */
  side?: number;
}

// The photo contract of firebase/firestore.rules and scripts/members_sync.py.
const FILE_MIN_BYTES = 2000;
const FILE_MAX_BYTES = 262144;
const FILE_MIN_SIDE = 256;
const FILE_MAX_SIDE = 1024;

/** True when a JPEG carries an Exif block (camera data, possibly a location). */
function hasExif(b: Uint8Array): boolean {
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    if (marker === 0xda || marker === 0xd9) return false; // the picture data starts: no more headers
    const size = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe1 && String.fromCharCode(...b.subarray(i + 4, i + 8)) === 'Exif') return true;
    i += 2 + size;
  }
  return false;
}

/**
 * A photo file taken as it is, without the crop: the bytes that are stored are the bytes of the
 * file. It must already be in the portal's format: a square JPEG of 256 to 1024 px and 2 000 to
 * 262 144 bytes without camera data. Throws with a sentence that says what is wrong.
 */
export async function photoFromBytes(bytes: Uint8Array): Promise<PhotoResult & { side: number }> {
  if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Error('it is not a JPEG file');
  if (bytes.length < FILE_MIN_BYTES || bytes.length > FILE_MAX_BYTES) {
    throw new Error(`it is ${bytes.length} bytes, outside ${FILE_MIN_BYTES} to ${FILE_MAX_BYTES}`);
  }
  if (hasExif(bytes)) throw new Error('it carries camera data (Exif)');
  const blob = new Blob([bytes as BlobPart], { type: 'image/jpeg' });
  let width: number;
  let height: number;
  try {
    const bitmap = await createImageBitmap(blob);
    ({ width, height } = bitmap);
    bitmap.close();
  } catch {
    throw new Error('it cannot be read as a picture');
  }
  if (width !== height || width < FILE_MIN_SIDE || width > FILE_MAX_SIDE) {
    throw new Error(`it is ${width} x ${height} px, not a square of ${FILE_MIN_SIDE} to ${FILE_MAX_SIDE} px`);
  }
  return { bytes, rev: await revOf(bytes), url: URL.createObjectURL(blob), side: width };
}

/** The photo file at an address of this site, fetched fresh and checked by photoFromBytes(). */
export async function fetchPhoto(url: string): Promise<PhotoResult & { side: number }> {
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store' });
  } catch {
    throw new Error('it could not be fetched');
  }
  if (!response.ok) throw new Error(`the site answered ${response.status} for it`);
  return photoFromBytes(new Uint8Array(await response.arrayBuffer()));
}

/** First 16 hex of the SHA-256, the same rule as the card's `rev`. */
export async function revOf(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Halve repeatedly until the next halving would go below the target, then draw the final step. */
function downscale(src: HTMLCanvasElement, target: number): HTMLCanvasElement {
  let cur = src;
  while (cur.width >= target * 2) {
    const next = document.createElement('canvas');
    next.width = next.height = Math.max(target, Math.floor(cur.width / 2));
    const ctx = next.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, next.width, next.height);
    cur = next;
  }
  if (cur.width !== target) {
    const last = document.createElement('canvas');
    last.width = last.height = target;
    const ctx = last.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, target, target);
    cur = last;
  }
  return cur;
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode the photo.'))), 'image/jpeg', quality),
  );
}

/** JPEG quality from about 0.85 downwards until the file is at most 200 KB. */
export async function encodeJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  for (let q = 0.85; q >= 0.3; q -= 0.05) {
    const blob = await toBlob(canvas, q);
    if (blob.size <= PHOTO_MAX_BYTES) return stripMetadata(new Uint8Array(await blob.arrayBuffer()));
  }
  throw new Error('The photo is too detailed to fit in 200 KB. Try a smaller or simpler picture.');
}

export interface Cropper {
  load(file: File): Promise<void>;
  reset(): void;
  /** Crop what the viewport shows into the final 640 x 640 JPEG. */
  commit(): Promise<PhotoResult>;
}

export function createCropper(view: HTMLCanvasElement, zoomInput: HTMLInputElement): Cropper {
  const ctx = view.getContext('2d')!;
  let img: ImageBitmap | null = null;
  let zoom = 1;
  // Centre of the visible square, in source pixels.
  let cx = 0;
  let cy = 0;

  const side = () => (img ? Math.min(img.width, img.height) / zoom : 1);

  function limit() {
    if (!img) return;
    const half = side() / 2;
    cx = clamp(cx, half, img.width - half);
    cy = clamp(cy, half, img.height - half);
  }

  function draw() {
    if (!img) return;
    limit();
    const s = side();
    ctx.clearRect(0, 0, view.width, view.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, view.width, view.height);
  }

  let drag: { x: number; y: number } | null = null;
  view.addEventListener('pointerdown', (e) => {
    if (!img) return;
    drag = { x: e.clientX, y: e.clientY };
    view.setPointerCapture(e.pointerId);
  });
  view.addEventListener('pointermove', (e) => {
    if (!drag || !img) return;
    const k = side() / view.getBoundingClientRect().width; // source px per screen px
    cx -= (e.clientX - drag.x) * k;
    cy -= (e.clientY - drag.y) * k;
    drag = { x: e.clientX, y: e.clientY };
    draw();
  });
  const end = () => (drag = null);
  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);

  zoomInput.addEventListener('input', () => {
    zoom = Number(zoomInput.value);
    draw();
  });

  return {
    async load(file) {
      img?.close();
      img = await createImageBitmap(file); // honours EXIF orientation by default
      zoom = 1;
      zoomInput.value = '1';
      cx = img.width / 2;
      cy = img.height / 2;
      draw();
    },
    reset() {
      img?.close();
      img = null;
      ctx.clearRect(0, 0, view.width, view.height);
    },
    async commit() {
      if (!img) throw new Error('Choose a photo first.');
      limit();
      const s = side();
      const crop = document.createElement('canvas');
      crop.width = crop.height = Math.max(PHOTO_SIZE, Math.round(s));
      const c = crop.getContext('2d')!;
      c.imageSmoothingQuality = 'high';
      c.drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, crop.width, crop.height);
      const out = downscale(crop, PHOTO_SIZE);
      const bytes = await encodeJpeg(out);
      const rev = await revOf(bytes);
      return { bytes, rev, url: URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' })) };
    },
  };
}

/** A photo of the Gallery, ready to store: its own shape, within the limits of GALLERY_IMAGE. */
export interface GalleryPicture {
  bytes: Uint8Array;
  rev: string;
  url: string; // object URL for the preview
  w: number;
  h: number;
}

/**
 * A picture file made into a Gallery photo: turned as the camera says, brought down to 1600 px
 * and 300 KB, and drawn anew, which strips the camera data. Throws with a sentence that says
 * what is wrong.
 */
export async function galleryPicture(file: Blob): Promise<GalleryPicture> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('This file cannot be read as a picture. Use a JPEG or a PNG.');
  }
  try {
    const size = gallerySize(bitmap.width, bitmap.height);
    if (size === null) {
      throw new Error(`The picture is ${bitmap.width} x ${bitmap.height} px. It needs at least ${GALLERY_IMAGE.minSide} px on its long side and no side more than twice the other: crop it first.`);
    }
    // Quality first, then the size: a very detailed picture is stored a little smaller.
    for (let scale = 1; scale >= 0.5; scale *= 0.85) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(size.w * scale);
      canvas.height = Math.round(size.h * scale);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';   // a transparent PNG gets white, not black
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (let q = 0.85; q >= 0.5; q -= 0.07) {
        const blob = await toBlob(canvas, q);
        if (blob.size <= GALLERY_IMAGE.bytes) {
          const bytes = stripMetadata(new Uint8Array(await blob.arrayBuffer()));
          const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
          return { bytes, rev: await revOf(bytes), url, w: canvas.width, h: canvas.height };
        }
      }
    }
    throw new Error('The picture is too detailed to fit in 300 KB. Try another one.');
  } finally {
    bitmap.close();
  }
}
