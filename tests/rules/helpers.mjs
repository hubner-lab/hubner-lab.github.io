import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, serverTimestamp, Bytes } from 'firebase/firestore';

const RULES = process.env.RULES_PATH ?? fileURLToPath(new URL('../../firebase/firestore.rules', import.meta.url));

export const ADMIN_EMAIL = 'boss@example.org';

export async function makeEnv(projectId = 'demo-members') {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
  return initializeTestEnvironment({
    projectId,
    firestore: { rules: readFileSync(RULES, 'utf8'), host, port: Number(port) },
  });
}

export const memberCtx = (env, uid = 'alice', email = 'alice@example.org', extra = {}) =>
  env.authenticatedContext(uid, {
    email,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' },
    ...extra,
  }).firestore();

export const adminCtx = (env, extra = {}) =>
  memberCtx(env, 'admin1', ADMIN_EMAIL, extra);

export const anonCtx = (env) => env.unauthenticatedContext().firestore();

export async function seedAccess(env, admins = [ADMIN_EMAIL]) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'config/access'), { admins });
  });
}

export async function seed(env, path, data) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path), data);
  });
}

// The eleven content fields of a card. `role` is a job title of the person's own, empty for most.
export const content = (over = {}) => ({
  name: 'Alice Example',
  role: '',
  group: 'phd',
  bio: 'Studies wild barley.',
  interests: 'wild barley, local adaptation',
  email: 'alice@example.org',
  orcid: '0000-0001-2345-6789',
  scholar: 'AbCdEfGhIjKl',
  github: 'alice',
  yearJoined: 2023,
  photoRev: '',
  ...over,
});

// The five fields a card held before the trim of 2026-12, as the old form stored them.
export const LEGACY_KEYS = ['alumni', 'website', 'linkedin', 'yearLeft', 'currentPosition'];
export const legacyFields = (over = {}) => ({
  alumni: false,
  website: 'https://example.org/alice',
  linkedin: 'alice-example',
  yearLeft: null,
  currentPosition: 'Postdoc',
  ...over,
});
// The content of a card the old form wrote: sixteen fields, the role typed by hand.
export const oldContent = (over = {}) => ({ ...content({ role: 'PhD Student' }), ...legacyFields(), ...over });

// What a member writes. serverTimestamp() satisfies `updatedAt == request.time`.
export const memberCard = (over = {}, email = 'alice@example.org') => ({
  ...content(),
  status: 'draft',
  updatedAt: serverTimestamp(),
  accountEmail: email,
  emailVerified: true,
  provider: 'google.com',
  ...over,
});

export const pendingCard = (over = {}) =>
  memberCard({ status: 'pending', submittedAt: serverTimestamp(), ...over });

// What an admin writes to a card.
export const adminCard = (over = {}) => ({
  ...memberCard(),
  order: 3,
  slug: 'alice-example',
  adminNote: '',
  reviewedAt: serverTimestamp(),
  ...over,
});

export const publishedDoc = (over = {}) => ({
  ...content(),
  v: 1,
  slug: 'alice-example',
  rev: '9f2c4a1b7d3e5f60',
  order: 3,
  publishedAt: serverTimestamp(),
  ...over,
});

export const photoDoc = (over = {}) => ({
  data: Bytes.fromUint8Array(new Uint8Array(5000).fill(7)),
  rev: '0123456789abcdef',
  w: 640,
  h: 640,
  updatedAt: serverTimestamp(),
  ...over,
});

export const bigBytes = (n) => Bytes.fromUint8Array(new Uint8Array(n).fill(7));

// ---------------------------------------------------------------- the Site tab

// The five content fields of a news post.
export const newsContent = (over = {}) => ({
  title: 'A new paper on wild barley',
  date: '2026-12-03',
  summary: 'Our study of local adaptation is out.',
  tags: 'paper, barley',
  body: 'First paragraph.\n\nSecond paragraph with a [link](https://example.org).',
  ...over,
});
// The working copy an admin keeps. A draft has no slug.
export const newsDraft = (over = {}) => ({ ...newsContent(), status: 'draft', updatedAt: serverTimestamp(), ...over });
export const NEWS_SLUG = '2026-12-03-a-new-paper-on-wild-barley';
export const newsLive = (over = {}) => newsDraft({ status: 'published', slug: NEWS_SLUG, ...over });
export const newsPublished = (over = {}) => ({
  ...newsContent(), v: 1, slug: NEWS_SLUG, rev: '9f2c4a1b7d3e5f60', publishedAt: serverTimestamp(), ...over,
});

export const org = (over = {}) => ({ name: 'Tel-Hai College', short: '', url: 'https://www.telhai.ac.il/', ...over });
export const factsDoc = (over = {}) => ({
  name: 'Hübner Lab',
  title: 'Hübner Lab | Evolutionary and landscape genomics',
  description: 'Hübner Lab: evolutionary and landscape genomics at Tel-Hai College and Migal.',
  nav: ['Research', 'Team', 'Publications', 'News', 'Contact'],
  piName: 'Sariel Hübner',
  piTitle: 'Associate Professor',
  piEmail: 'pi@example.org',
  address: ['Migal – Galilee Research Institute', '2 Hamaarag St.', 'Kiryat Shmona 1101600', 'Israel'],
  city: 'Kiryat Shmona, Israel',
  affiliations: [org(), org({ name: 'Migal – Galilee Research Institute', short: 'Migal', url: 'https://www.migal.org.il/' })],
  funders: [],
  joinEnabled: false,
  joinTitle: 'Join the lab',
  joinText: 'We welcome enquiries from students and postdocs.',
  labAuthors: '',
  v: 1,
  rev: '0123456789abcdef',
  updatedAt: serverTimestamp(),
  ...over,
});

const LONG = 'How do populations diverge into distinct species? We investigate the genomic architecture of reproductive isolation, admixture barriers and chromosomal rearrangements in *Hordeum spontaneum*.';
export const question = (over = {}) => ({
  title: 'Speciation', text: LONG, species: ['Hordeum spontaneum', 'Helianthus annuus'], ...over,
});
export const textsDoc = (over = {}) => ({
  heroTitle: 'Evolutionary and landscape genomics',
  heroTag: 'Decoding the genomic basis of plant adaptation, speciation, and domestication.',
  missionTitle: 'Understanding how plants adapt and diversify across landscapes',
  missionText: 'Our research integrates population genomics, landscape ecology, and quantitative genetics.',
  researchTitle: 'The genomics of plant evolution',
  researchLead: 'We study how selection, drift, gene flow, and the environment shape genetic variation.',
  questions: [question(), question({ title: 'Adaptation' }), question({ title: 'Domestication' })],
  systems: [
    { name: 'Wild barley', latin: 'Hordeum spontaneum' },
    { name: 'Wild emmer wheat', latin: '' },
    { name: 'Sunflower', latin: 'Helianthus annuus' },
  ],
  v: 1,
  rev: 'fedcba9876543210',
  updatedAt: serverTimestamp(),
  ...over,
});

// An answer about a publication. The id is a letter for the kind and 20 hex.
export const HEX20 = '0123456789abcdef0123';
export const decision = (kind = 'accept', ref = 'doi:10.1186/s13059-026-04315-4', over = {}) => ({
  v: 1, kind, ref, title: 'A paper', decidedAt: serverTimestamp(), ...over,
});
