// The two pictures the Gallery page names for a photo: <id>-s.webp for the grid and <id>-l.webp
// for the large view. Each is at most 80 KB whatever the photo holds: the quality is lowered, and
// then the size, until it fits. A photo that could not be made small enough would turn the site's
// budget test red, and with it every run of the hourly update job.
import type { APIRoute, GetStaticPaths } from 'astro';
import sharp from 'sharp';
import { photoFile, photos } from '../../lib/gallery';

const LIMIT = 80 * 1024;
const SIDES = { s: 480, l: 1200 } as const;

export const getStaticPaths: GetStaticPaths = async () =>
  (await photos()).flatMap((photo) =>
    (['s', 'l'] as const).map((size) => ({ params: { name: `${photo.key}-${size}` }, props: { file: photoFile(photo), side: SIDES[size] } })),
  );

async function fit(file: string, side: number): Promise<Buffer> {
  for (let px: number = side; ; px = Math.round(px * 0.85)) {
    for (const quality of [72, 60, 48, 38]) {
      const out = await sharp(file).resize({ width: px, height: px, fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer();
      if (out.length <= LIMIT) return out;
    }
  }
}

export const GET: APIRoute = async ({ props }) =>
  new Response(new Uint8Array(await fit(props.file as string, props.side as number)), { headers: { 'Content-Type': 'image/webp' } });
