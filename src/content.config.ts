import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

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

// A photo of the Gallery. The sync job writes one file per photo published in the members portal
// (scripts/sync_gallery.py): `item` is the id of its document, `rev` the hash of what it says,
// and `photo` the picture beside it in src/assets/gallery/.
const gallery = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/gallery' }),
  // `photo` stays a path, not an image(): the page names its own copies of it
  // (src/pages/gallery/[name].webp.ts), and the master is not published.
  schema: z.strictObject({
    date: z.coerce.date(),
    caption: z.string().optional(),
    alt: z.string(),
    photo: z.string().regex(/^\.\.\/\.\.\/assets\/gallery\/[A-Za-z0-9_-]+\.jpg$/),
    item: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
    rev: z.string().optional(),
  }),
});

export const collections = { gallery, team };
