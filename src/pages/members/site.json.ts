import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { readGenerated } from '../../lib/generated';
import { factsOf } from '../../lib/sitecontent';
import { site } from '../../site.config';
import { texts as pageTexts } from '../../site.texts';

// What the built site says about itself, for the Site tab of /members:
//   gallery.synced      { "<id>": "<rev>" } of the photos the sync job wrote: the tab compares
//                       the `rev` of a published photo with it to tell "published" from "on the site".
//   facts.live        the shared facts the pages show now (the repository's values with the saved
//                     ones laid over them), in the shape of the document the form saves;
//   facts.rev         the `rev` of the facts file the sync job wrote, or "" when there is none:
//                     equal to the `rev` of the saved document once the site shows it.
//   texts.live, texts.rev   the same for the texts of the home and Research pages.
// Nothing here is new information: the same facts and texts are on the public pages and in the
// public repo. Later forms of the tab add their own keys beside these.
export const GET: APIRoute = async () => {
  const photos = await getCollection('gallery');
  const gallery = {
    synced: Object.fromEntries(photos.filter((p) => p.data.item !== undefined).map((p) => [p.data.item, p.data.rev ?? ''])),
  };
  const file = readGenerated('facts') as { rev?: unknown } | null;
  const facts = { live: factsOf(site), rev: typeof file?.rev === 'string' ? file.rev : '' };
  const textsFile = readGenerated('texts') as { rev?: unknown } | null;
  const texts = { live: pageTexts, rev: typeof textsFile?.rev === 'string' ? textsFile.rev : '' };
  return new Response(JSON.stringify({ v: 1, gallery, facts, texts }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
