import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';

// What the built site says about itself, for the Site tab of /members:
//   news.slugs        every address under /news/ that a file holds, so a new post takes a free one;
//   news.handwritten  the posts still written by hand (no `post` key), with their text, which the
//                     tab offers to move into the portal;
//   news.synced       { "<id>": "<rev>" } of the posts the sync job wrote: the tab compares the
//                     `rev` of a published post with it to tell "published" from "on the site".
// Nothing here is new information: the same posts are on the News page and in the public repo.
// Later forms of the tab add their own keys beside `news`.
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
  return new Response(JSON.stringify({ v: 1, news }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
