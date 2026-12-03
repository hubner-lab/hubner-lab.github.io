import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

// News post contract. A post written by hand is a Markdown file: its text is the body of the file.
// A post published in the members portal is written by the sync job (scripts/sync_news.py) as
// front matter only: `post` is the id of its document, `rev` the hash of its content, and `text`
// its text, which the page sets with src/lib/richtext.ts and never as Markdown. The address of a
// post is the name of its file; a `slug` key would replace it, so the schema refuses one (and
// any other key it does not name).
const news = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/news' }),
  schema: z.strictObject({
    title: z.string(),
    date: z.coerce.date(),
    tags: z.array(z.string()).optional(),
    summary: z.string().optional(),
    text: z.string().optional(),
    post: z.string().optional(),
    rev: z.string().optional(),
  }),
});

// Team card contract. A person has one position, `group`; `role` is a job title of their own and
// is written only when the position's label (GROUP_LABEL in src/lib/team.ts) does not say it.
// `alumni` is a position like the others. `grad` exists only in the repo schema, for a
// hand-written entry whose level is not stated; the portal and the security rules never offer it.
export const TEAM_GROUPS = ['pi', 'postdoc', 'phd', 'grad', 'msc', 'staff', 'undergrad', 'visitor', 'alumni'] as const;

const team = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/team' }),
  schema: ({ image }) =>
    z.strictObject({
      name: z.string(),
      role: z.string().optional(),
      group: z.enum(TEAM_GROUPS),
      bio: z.string().optional(),
      interests: z.array(z.string()).default([]),
      email: z.string().optional(),
      orcid: z.string().optional(),
      scholar: z.string().optional(),
      github: z.string().optional(),
      yearJoined: z.number().int().optional(),
      photo: image().optional(),
      order: z.number().optional(),
      uid: z.string().optional(),
      rev: z.string().optional(),
    }),
});

export const collections = { news, team };
