// Firestore operations of the Site tab, and the reading of /members/site.json. The rules decide
// who may call them (config/access); the page offers them only to an admin.
//
// A news post is two documents under one id. `news/<id>` is the working copy: admins only, drafts
// included. `news_published/<id>` is the public copy the sync job reads; it exists only while the
// post is published and always carries the slug of its working copy.
import {
  Timestamp, collection, doc, getDoc, getDocs, runTransaction, serverTimestamp, setDoc, writeBatch, type Firestore, type Transaction,
} from 'firebase/firestore/lite';
import { checkFacts, checkTexts, FACTS_KEYS, normalizeFacts, normalizeTexts, TEXTS_KEYS, type Facts, type Texts } from '../lib/sitecontent';
import { contentRev, type Doc } from './adminCards';
import { isNewsSlug, NEWS_KEYS, type NewsValues } from './siteLimits';

export interface NewsRow {
  id: string;
  /** The working copy. */
  post: Doc;
  /** The public copy, while the post is published. */
  published: Doc | null;
  /** The hash of the working copy's five fields: equal to `published.rev` when nothing waits. */
  rev: string;
}

/** A hand-written post of the repository, as /members/site.json lists it. */
export interface HandwrittenPost extends NewsValues {
  slug: string;
}

/** What the built site says about itself, for the Site tab. */
export interface SiteInfo {
  news: {
    /** Every address under /news/ that a file of the repository holds. */
    slugs: string[];
    handwritten: HandwrittenPost[];
    /** `{ id: rev }` of the posts the sync job wrote: what the site shows now. */
    synced: Record<string, string>;
  };
  /** The shared facts the site shows now, and the `rev` of the file they came from ("" for none). */
  facts: { live: Facts; rev: string } | null;
  /** The texts of the home and Research pages the site shows now, and the `rev` of their file. */
  texts: { live: Texts; rev: string } | null;
}

/** The post was changed or deleted by somebody else after this page read it. */
export class StalePostError extends Error {
  constructor() {
    super('post-changed');
    this.name = 'StalePostError';
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The five fields of a stored post, as strings. */
export function valuesOf(post: Doc): NewsValues {
  return Object.fromEntries(NEWS_KEYS.map((k) => [k, str(post[k])])) as NewsValues;
}

/** Every post with its public copy: the newest day first, then the latest change. */
export async function loadNews(db: Firestore): Promise<NewsRow[]> {
  const [posts, pubs] = await Promise.all([getDocs(collection(db, 'news')), getDocs(collection(db, 'news_published'))]);
  const published = new Map(pubs.docs.map((d) => [d.id, d.data() as Doc]));
  const ms = (p: Doc) => (p.updatedAt instanceof Timestamp ? p.updatedAt.toMillis() : 0);
  const rows = await Promise.all(posts.docs.map(async (d) => {
    const post = d.data() as Doc;
    return { id: d.id, post, published: published.get(d.id) ?? null, rev: await contentRev(valuesOf(post)) };
  }));
  return rows.sort((a, b) => str(b.post.date).localeCompare(str(a.post.date)) || ms(b.post) - ms(a.post));
}

/** /members/site.json of the built site. Null when it cannot be read or is not what the tab expects. */
export async function loadSiteInfo(url: string): Promise<SiteInfo | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return null;
    const data = (await r.json()) as {
      news?: { slugs?: unknown; handwritten?: unknown; synced?: unknown };
      facts?: { live?: unknown; rev?: unknown };
      texts?: { live?: unknown; rev?: unknown };
    };
    const liveTexts = data?.texts?.live;
    const texts = typeof liveTexts === 'object' && liveTexts !== null && Object.keys(checkTexts(liveTexts as Record<string, unknown>)).length === 0
      ? { live: normalizeTexts(liveTexts as Texts), rev: typeof data.texts?.rev === 'string' ? data.texts.rev : '' }
      : null;
    // The live facts are the site's own: taken only when they are a document the form could save.
    const live = data?.facts?.live;
    const facts = typeof live === 'object' && live !== null && Object.keys(checkFacts(live as Record<string, unknown>)).length === 0
      ? { live: normalizeFacts(live as Facts), rev: typeof data.facts?.rev === 'string' ? data.facts.rev : '' }
      : null;
    const news = data?.news;
    if (!news || !Array.isArray(news.slugs) || !Array.isArray(news.handwritten) || typeof news.synced !== 'object' || news.synced === null) return null;
    return {
      news: {
        slugs: news.slugs.filter((s): s is string => typeof s === 'string'),
        handwritten: news.handwritten
          .filter((p): p is Record<string, unknown> => typeof p === 'object' && p !== null && typeof (p as { slug?: unknown }).slug === 'string')
          .map((p) => ({ slug: p.slug as string, ...valuesOf({ ...p, body: p.text }) })),
        synced: Object.fromEntries(Object.entries(news.synced as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>,
      },
      facts,
      texts,
    };
  } catch {
    return null;
  }
}

/**
 * The working copy inside a transaction, when it is still what this page read: `seen` is its
 * `updatedAt` at that moment. Throws StalePostError otherwise.
 */
async function current(tx: Transaction, db: Firestore, id: string, seen: Timestamp | null): Promise<Doc> {
  const snap = await tx.get(doc(db, `news/${id}`));
  if (!snap.exists()) throw new StalePostError();
  const post = snap.data() as Doc;
  if (seen === null || !(post.updatedAt instanceof Timestamp) || !post.updatedAt.isEqual(seen)) throw new StalePostError();
  return post;
}

/** The working copy as it is written: the five fields, its state, and its slug once it has one. */
const working = (content: NewsValues, status: string, slug: string) => ({
  ...content,
  status,
  ...(slug ? { slug } : {}),
  updatedAt: serverTimestamp(),
});

/** The public copy as it is written. */
async function publicCopy(content: NewsValues, slug: string) {
  return { ...content, v: 1, slug, rev: await contentRev(content), publishedAt: serverTimestamp() };
}

/**
 * Save the working copy and leave the public one as it is. A new post starts as a draft; a post
 * that exists keeps its state and its slug. Returns the id.
 */
export async function saveNews(db: Firestore, id: string | null, seen: Timestamp | null, content: NewsValues): Promise<string> {
  if (id === null) {
    const ref = doc(collection(db, 'news'));
    const batch = writeBatch(db);
    batch.set(ref, working(content, 'draft', ''));
    await batch.commit();
    return ref.id;
  }
  await runTransaction(db, async (tx) => {
    const post = await current(tx, db, id, seen);
    tx.set(doc(db, `news/${id}`), working(content, str(post.status) || 'draft', str(post.slug)));
  });
  return id;
}

/**
 * Save and publish in one step: the working copy and its public copy are written together, so
 * the post is never public with another text than the one just saved. `slugFor` gives the
 * address for a post that has none yet; a post that was published before keeps its own.
 */
export async function publishNews(
  db: Firestore, id: string | null, seen: Timestamp | null, content: NewsValues, slugFor: () => string,
): Promise<string> {
  const ref = id === null ? doc(collection(db, 'news')) : doc(db, `news/${id}`);
  await runTransaction(db, async (tx) => {
    const slug = (id === null ? '' : str((await current(tx, db, id, seen)).slug)) || slugFor();
    if (!isNewsSlug(slug)) throw new Error('bad-slug');
    tx.set(ref, working(content, 'published', slug));
    tx.set(doc(db, `news_published/${ref.id}`), await publicCopy(content, slug));
  });
  return ref.id;
}

/** Take a post off the site: the public copy goes, the working copy stays as it is. */
export async function unpublishNews(db: Firestore, id: string, seen: Timestamp | null) {
  await runTransaction(db, async (tx) => {
    const post = await current(tx, db, id, seen);
    tx.delete(doc(db, `news_published/${id}`));
    tx.set(doc(db, `news/${id}`), working(valuesOf(post), 'unpublished', str(post.slug)));
  });
}

/** Delete a post for good: both copies in one step, so no public copy is left without its working copy. */
export async function deleteNews(db: Firestore, id: string) {
  const batch = writeBatch(db);
  batch.delete(doc(db, `news_published/${id}`));
  batch.delete(doc(db, `news/${id}`));
  await batch.commit();
}

/**
 * Move a hand-written post into the portal: a published post under the file's own slug, so the
 * sync job takes the file over and the address of the post stays what it is.
 */
export async function adoptNews(db: Firestore, slug: string, content: NewsValues): Promise<string> {
  if (!isNewsSlug(slug)) throw new Error('bad-slug');
  const ref = doc(collection(db, 'news'));
  const batch = writeBatch(db);
  batch.set(ref, working(content, 'published', slug));
  batch.set(doc(db, `news_published/${ref.id}`), await publicCopy(content, slug));
  await batch.commit();
  return ref.id;
}

// ---------------------------------------------------------------- the shared facts

/** The saved facts with their `rev`, or null when nothing was saved yet or it is no document the form knows. */
export async function loadFacts(db: Firestore): Promise<{ facts: Facts; rev: string } | null> {
  const snap = await getDoc(doc(db, 'site/facts'));
  if (!snap.exists()) return null;
  const data = snap.data() as Doc;
  if (data.v !== 1 || Object.keys(checkFacts(data)).length > 0) return null;
  return { facts: normalizeFacts(data as unknown as Facts), rev: typeof data.rev === 'string' ? data.rev : '' };
}

/**
 * Save the shared facts. There is no draft: the document is public at once, and the site shows
 * it after the next run of the update job. Returns the `rev` that was written.
 */
export async function saveFacts(db: Firestore, facts: Facts): Promise<string> {
  const content = Object.fromEntries(FACTS_KEYS.map((k) => [k, facts[k]])) as Doc;
  const rev = await contentRev(content);
  await setDoc(doc(db, 'site/facts'), { ...content, v: 1, rev, updatedAt: serverTimestamp() });
  return rev;
}

// ---------------------------------------------------------------- the page texts

/** The saved page texts with their `rev`, or null when nothing was saved yet or it is no document the form knows. */
export async function loadTexts(db: Firestore): Promise<{ texts: Texts; rev: string } | null> {
  const snap = await getDoc(doc(db, 'site/texts'));
  if (!snap.exists()) return null;
  const data = snap.data() as Doc;
  if (data.v !== 1 || Object.keys(checkTexts(data)).length > 0) return null;
  return { texts: normalizeTexts(data as unknown as Texts), rev: typeof data.rev === 'string' ? data.rev : '' };
}

/** Save the page texts: public at once, on the site after the next run of the update job. */
export async function saveTexts(db: Firestore, texts: Texts): Promise<string> {
  const content = Object.fromEntries(TEXTS_KEYS.map((k) => [k, texts[k]])) as Doc;
  const rev = await contentRev(content);
  await setDoc(doc(db, 'site/texts'), { ...content, v: 1, rev, updatedAt: serverTimestamp() });
  return rev;
}
