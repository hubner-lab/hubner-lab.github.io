import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { readGenerated } from '../../lib/generated';
import { factsOf } from '../../lib/sitecontent';
import { site } from '../../site.config';
import { texts as pageTexts } from '../../site.texts';

// What the built site says about itself, for the Site tab of /members:
//   news.slugs        every address under /news/ that a file holds, so a new post takes a free one;
//   news.handwritten  the posts still written by hand (no `post` key), with their text, which the
//                     tab offers to move into the portal;
//   news.synced       { "<id>": "<rev>" } of the posts the sync job wrote: the tab compares the
//                     `rev` of a published post with it to tell "published" from "on the site".
//   facts.live        the shared facts the pages show now (the repository's values with the saved
//                     ones laid over them), in the shape of the document the form saves;
//   facts.rev         the `rev` of the facts file the sync job wrote, or "" when there is none:
//                     equal to the `rev` of the saved document once the site shows it.
//   texts.live, texts.rev   the same for the texts of the home and Research pages.
// Nothing here is new information: the same posts, facts and texts are on the public pages and
// in the public repo. Later forms of the tab add their own keys beside these.
export const GET: APIRoute = async () => {
  const posts = await getCollection('news');
  const day = (date: Date) => date.toISOString().slice(0, 10);
  const news = {
    slugs: posts.map((post) => post.id).sort(),
    handwritten: posts
      .filter((post) => post.data.post === undefined)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((post) => ({
        slug: post.id,
        title: post.data.title,
        date: day(post.data.date),
        summary: post.data.summary ?? '',
        tags: (post.data.tags ?? []).join(', '),
        text: (post.body ?? '').trim(),
      })),
    synced: Object.fromEntries(
      posts.filter((post) => post.data.post !== undefined).map((post) => [post.data.post, post.data.rev ?? '']),
    ),
  };
  const file = readGenerated('facts') as { rev?: unknown } | null;
  const facts = { live: factsOf(site), rev: typeof file?.rev === 'string' ? file.rev : '' };
  const textsFile = readGenerated('texts') as { rev?: unknown } | null;
  const texts = { live: pageTexts, rev: typeof textsFile?.rev === 'string' ? textsFile.rev : '' };
  return new Response(JSON.stringify({ v: 1, news, facts, texts }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
