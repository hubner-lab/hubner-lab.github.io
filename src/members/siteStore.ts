// Firestore operations of the Site tab, and the reading of /members/site.json. The rules decide
// who may call them (config/access); the page offers them only to an admin.
import {
  Bytes, Timestamp, collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, writeBatch, type Firestore,
} from 'firebase/firestore/lite';
// Types only: the publications library itself stays out of the script of /members (see papers.json.ts).
import type { Decisions, UnresolvedDoi } from '../lib/publications';
import { checkFacts, checkTexts, FACTS_KEYS, normalizeFacts, normalizeTexts, TEXTS_KEYS, type Facts, type Texts } from '../lib/sitecontent';
import { contentRev, type Doc } from './adminCards';
import { DECISION_KINDS, decisionId, decisionLabel, isDecisionRef, type DecisionKind, type GalleryValues } from './siteLimits';

/** What the built site says about itself, for the Site tab. */
export interface SiteInfo {
  /** `{ id: rev }` of the photos the sync job wrote: what the site shows now. */
  gallery: { synced: Record<string, string> };
  /** The shared facts the site shows now, and the `rev` of the file they came from ("" for none). */
  facts: { live: Facts; rev: string } | null;
  /** The texts of the home and Research pages the site shows now, and the `rev` of their file. */
  texts: { live: Texts; rev: string } | null;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** /members/site.json of the built site. Null when it cannot be read or is not what the tab expects. */
export async function loadSiteInfo(url: string): Promise<SiteInfo | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return null;
    const data = (await r.json()) as {
      gallery?: { synced?: unknown };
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
    const synced = data?.gallery?.synced;
    const gallery = {
      synced: Object.fromEntries(Object.entries(typeof synced === 'object' && synced !== null ? synced : {})
        .filter((e): e is [string, string] => typeof e[1] === 'string')),
    };
    return { gallery, facts, texts };
  } catch {
    return null;
  }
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

// ---------------------------------------------------------------- answers about publications

/** One answer of an admin, as the database holds it. */
export interface DecisionRow {
  id: string;
  kind: DecisionKind;
  /** "doi:<doi>", "oa:<OpenAlex id>" or "t:<title key>". */
  ref: string;
  /** A label for the people who read the list: the title of the paper, or the DOI that was added. */
  title: string;
  decidedAt: Timestamp | null;
}

/** Every answer in the database, the latest first. A document the tab does not understand is left out. */
export async function loadDecisions(db: Firestore): Promise<DecisionRow[]> {
  const snap = await getDocs(collection(db, 'pub_decisions'));
  const rows: DecisionRow[] = [];
  for (const d of snap.docs) {
    const data = d.data() as Doc;
    const kind = DECISION_KINDS.find((k) => k === data.kind);
    if (data.v !== 1 || kind === undefined || !isDecisionRef(kind, data.ref)) continue;
    rows.push({ id: d.id, kind, ref: data.ref, title: str(data.title), decidedAt: data.decidedAt instanceof Timestamp ? data.decidedAt : null });
  }
  const ms = (r: DecisionRow) => r.decidedAt?.toMillis() ?? 0;
  return rows.sort((a, b) => ms(b) - ms(a) || a.ref.localeCompare(b.ref));
}

/**
 * Save an answer. It is public at once, and the update job carries it out at its next run.
 * "Ours" and "not ours" for one paper are one document, so the later answer replaces the earlier.
 */
export async function saveDecision(db: Firestore, kind: DecisionKind, ref: string, title: string): Promise<string> {
  if (!isDecisionRef(kind, ref)) throw new Error('bad-ref');
  const id = await decisionId(kind, ref);
  await setDoc(doc(db, `pub_decisions/${id}`), { v: 1, kind, ref, title: decisionLabel(title), decidedAt: serverTimestamp() });
  return id;
}

/** Take an answer back. */
export async function deleteDecision(db: Firestore, id: string) {
  await deleteDoc(doc(db, `pub_decisions/${id}`));
}

/** A paper that waits for an answer, as /members/papers.json lists it. */
export interface WaitingPaper {
  ref: string;
  year: number;
  title: string;
  authors: Array<{ name: string; lab: boolean }>;
  venue: string;
  /** A web address, or "". */
  url: string;
  reason: string;
}

/** A record of the list, as /members/papers.json lists it. */
export interface ListedPaper {
  key: string;
  year: number;
  title: string;
  /** The first author, with "et al." when there are more. */
  who: string;
  /** Title, authors and year as the search compares them. */
  find: string;
  doi: string;
  openalex: string;
}

/** What the built site knows about its publications. */
export interface PapersInfo {
  waiting: WaitingPaper[];
  unresolved: UnresolvedDoi[];
  listed: ListedPaper[];
  /** The answers the site was built with. */
  decisions: Decisions;
}

/** /members/papers.json of the built site. Null when it cannot be read or is not what the tab expects. */
export async function loadPapersInfo(url: string): Promise<PapersInfo | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return null;
    const data = (await r.json()) as { waiting?: unknown; unresolved?: unknown; listed?: unknown; decisions?: unknown };
    if (!Array.isArray(data?.waiting) || !Array.isArray(data.unresolved) || !Array.isArray(data.listed)) return null;
    const entries = (list: unknown[]) => list.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null);
    const refs = (list: unknown) => (Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : []);
    const answered = (typeof data.decisions === 'object' && data.decisions !== null ? data.decisions : {}) as Record<string, unknown>;
    return {
      waiting: entries(data.waiting)
        .filter((p) => typeof p.ref === 'string' && typeof p.title === 'string' && typeof p.year === 'number')
        .map((p) => ({
          ref: p.ref as string, year: p.year as number, title: p.title as string, venue: str(p.venue), reason: str(p.reason),
          url: /^https?:\/\//.test(str(p.url)) ? str(p.url) : '',
          authors: entries(Array.isArray(p.authors) ? p.authors : []).map((a) => ({ name: str(a.name), lab: a.lab === true })).filter((a) => a.name !== ''),
        })),
      unresolved: entries(data.unresolved).filter((u) => typeof u.doi === 'string').map((u) => ({ doi: u.doi as string, reason: str(u.reason) })),
      listed: entries(data.listed)
        .filter((p) => typeof p.key === 'string' && typeof p.title === 'string' && typeof p.year === 'number')
        .map((p) => ({ key: p.key as string, year: p.year as number, title: p.title as string, who: str(p.who), find: str(p.find), doi: str(p.doi), openalex: str(p.openalex) })),
      decisions: { accept: refs(answered.accept), reject: refs(answered.reject), add: refs(answered.add), hide: refs(answered.hide) },
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the Gallery

export interface GalleryRow extends GalleryValues {
  id: string;
  status: string;
  /** The hash of the picture. */
  photoRev: string;
  /** The `rev` of the public copy, or null while the photo is not published. */
  publishedRev: string | null;
  publishedAt: Timestamp | null;
  /** The hash of what the working copy says: equal to `publishedRev` when nothing waits. */
  rev: string;
}

/** What a copy of a photo says, in the order its hash is taken over. */
const galleryFields = (v: GalleryValues, photoRev: string) => ({ caption: v.caption, alt: v.alt, date: v.date, photoRev });

/** Every photo with its public copy, the newest day first. The pictures are not read here. */
export async function loadGallery(db: Firestore): Promise<GalleryRow[]> {
  const [items, pubs] = await Promise.all([getDocs(collection(db, 'gallery')), getDocs(collection(db, 'gallery_published'))]);
  const published = new Map(pubs.docs.map((d) => [d.id, d.data() as Doc]));
  const rows = await Promise.all(items.docs.map(async (d) => {
    const item = d.data() as Doc;
    const values = { caption: str(item.caption), alt: str(item.alt), date: str(item.date) };
    const pub = published.get(d.id);
    return {
      id: d.id,
      ...values,
      status: str(item.status),
      photoRev: str(item.photoRev),
      publishedRev: pub ? str(pub.rev) : null,
      publishedAt: pub?.publishedAt instanceof Timestamp ? pub.publishedAt : null,
      rev: await contentRev(galleryFields(values, str(item.photoRev))),
    };
  }));
  return rows.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/** The stored picture of a photo, or null when it has none. */
export async function loadGalleryImage(db: Firestore, id: string): Promise<Uint8Array | null> {
  const snap = await getDoc(doc(db, `gallery_images/${id}`));
  const data = snap.exists() ? (snap.data() as Doc).data : null;
  return data instanceof Bytes ? data.toUint8Array() : null;
}

/**
 * Write the two copies of a photo in one step, and its picture with them when it is new. With
 * `publish` the public copy is written; without it, it is removed.
 */
export async function saveGalleryPhoto(
  db: Firestore, id: string | null, values: GalleryValues, photoRev: string, status: 'draft' | 'published' | 'unpublished',
  picture: { bytes: Uint8Array; w: number; h: number } | null,
): Promise<string> {
  const ref = id === null ? doc(collection(db, 'gallery')) : doc(db, `gallery/${id}`);
  const fields = galleryFields(values, photoRev);
  const batch = writeBatch(db);
  if (picture) {
    batch.set(doc(db, `gallery_images/${ref.id}`), {
      data: Bytes.fromUint8Array(picture.bytes), rev: photoRev, w: picture.w, h: picture.h, updatedAt: serverTimestamp(),
    });
  }
  batch.set(ref, { ...fields, status, updatedAt: serverTimestamp() });
  const pub = doc(db, `gallery_published/${ref.id}`);
  if (status === 'published') batch.set(pub, { ...fields, v: 1, rev: await contentRev(fields), publishedAt: serverTimestamp() });
  else batch.delete(pub);
  await batch.commit();
  return ref.id;
}

/** Delete a photo for good: the three documents in one step. */
export async function deleteGalleryPhoto(db: Firestore, id: string) {
  const batch = writeBatch(db);
  for (const c of ['gallery_published', 'gallery', 'gallery_images']) batch.delete(doc(db, `${c}/${id}`));
  await batch.commit();
}
