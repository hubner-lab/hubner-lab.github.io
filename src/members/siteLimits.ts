// The limits of the answers about publications that the Site tab saves. The limits of the shared
// facts and of the page texts are in src/lib/sitecontent.ts.
// Pure functions. The imports carry their extension so that plain Node can load this file.
import { isDay } from '../lib/feed.ts';
import { count, hasControl, tidy } from '../lib/plaintext.ts';

export { tidy };

// ---------------------------------------------------------------- answers about publications
//
// An answer is one document of `pub_decisions`: "ours" or "not ours" for a paper that waits, a
// DOI added by hand, or a listed paper that is not shown. Checked in three places as well: here,
// in firebase/firestore.rules (validDecision) and in scripts/sync_pubs.py, which has the last
// word; tests/shared/decision-documents.json is the list the form and the job must agree on.

export const DECISION_KINDS = ['accept', 'reject', 'add', 'hide'] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

/** The letter an id starts with. "Ours" and "not ours" share it, so a paper has one answer at a time. */
const DECISION_LETTER: Record<DecisionKind, string> = { accept: 'p', reject: 'p', add: 'a', hide: 'h' };
const ANSWER_REF = '^(doi:10[.][0-9]{4,9}/[^ "<>]{1,200}|oa:W[0-9]{1,15})$';
const ADD_REF = '^doi:10[.][0-9]{4,9}/[^ "<>]{1,200}$';
const HIDE_REF = '^t:[a-z0-9]{1,300}$';
/** What an answer of each kind may point at, as the rules and the sync job write it. */
const DECISION_REF: Record<DecisionKind, RegExp> = {
  accept: new RegExp(ANSWER_REF, 'u'), reject: new RegExp(ANSWER_REF, 'u'), add: new RegExp(ADD_REF, 'u'), hide: new RegExp(HIDE_REF, 'u'),
};
export const DECISION_REF_MAX = 320;
export const DECISION_TITLE_MAX = 300;
const DECISION_ID_RE = /^[pah]-[0-9a-f]{20}$/;

const isKind = (v: unknown): v is DecisionKind => typeof v === 'string' && (DECISION_KINDS as readonly string[]).includes(v);

/** A reference an answer of this kind may carry: its pattern, no white space, no capital in a DOI. */
export function isDecisionRef(kind: DecisionKind, ref: unknown): ref is string {
  if (typeof ref !== 'string' || count(ref) > DECISION_REF_MAX || !DECISION_REF[kind].test(ref)) return false;
  if (/\s/u.test(ref) || hasControl(ref)) return false;
  return ref.startsWith('oa:') || ref === ref.toLowerCase();
}

/** The id of the document that holds an answer: the letter of its kind, then 20 hex of the SHA-256 of its reference. */
export async function decisionId(kind: DecisionKind, ref: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ref));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${DECISION_LETTER[kind]}-${hex.slice(0, 20)}`;
}

/** The label an answer carries for the people who read the list of answers: one line, cut to its limit. */
export const decisionLabel = (title: string) => [...tidy(title)].slice(0, DECISION_TITLE_MAX).join('');

/** The reference that hides a paper, or null when the key of its title is not one an answer may carry. */
export function hideRef(key: string): string | null {
  const ref = `t:${key}`;
  return isDecisionRef('hide', ref) ? ref : null;
}

/**
 * The DOI in what a person typed or pasted: "10.1111/eva.12367", "doi:10.1111/EVA.12367" or
 * the link "https://doi.org/10.1111/eva.12367" all give "10.1111/eva.12367". Null when it is none.
 */
export function parseDoi(input: string): string | null {
  let text = input.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '');
  if (/%[0-9a-f]{2}/i.test(text)) {
    try {
      text = decodeURIComponent(text);
    } catch {
      // A stray "%": read it as it is.
    }
  }
  const doi = text.toLowerCase();
  return isDecisionRef('add', `doi:${doi}`) ? doi : null;
}

/**
 * Why the sync job would leave this answer out, or null when it would take it: the verdict of
 * validate_decision in scripts/sync_pubs.py, on a document as the database holds it.
 */
export async function refusedDecision(id: unknown, doc: Record<string, unknown>): Promise<string | null> {
  if (doc.v !== 1) return 'unsupported schema version v';
  if (!isKind(doc.kind)) return 'unknown kind';
  if (!isDecisionRef(doc.kind, doc.ref)) return 'ref is not what an answer of this kind points at';
  const title = doc.title;
  if (typeof title !== 'string' || count(title) > DECISION_TITLE_MAX || /[\n\r\t]/.test(title)) return 'title is not one line within its limit';
  if (hasControl(title)) return 'title contains a control character';
  if (typeof id !== 'string' || !DECISION_ID_RE.test(id) || id !== (await decisionId(doc.kind, doc.ref))) return 'the id does not belong to this kind and reference';
  return null;
}

/**
 * The words of what was typed into the search box of the list, folded as the Publications page
 * folds a query (`searchTerms` of src/lib/publications.ts): accents off, lower case, every dash
 * a hyphen, every apostrophe a straight one. Written out here because the script of /members
 * does not load that library (src/pages/members/papers.json.ts says why); a test holds the two
 * together.
 */
export function findTerms(query: string): string[] {
  return query.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

// ---------------------------------------------------------------- the Gallery
//
// A photo is three documents under one id: `gallery` (the working copy), `gallery_images` (the
// picture) and, while it is published, `gallery_published`. Checked in three places as well:
// here, in firebase/firestore.rules (validGallery, validGalleryImage) and in
// scripts/sync_gallery.py, which has the last word.

export const GALLERY_MAX = { caption: 140, alt: 200 } as const;
/** The picture: a JPEG of at most `bytes`, its longest side between the two sides, no side more than `ratio` times the other. */
export const GALLERY_IMAGE = { bytes: 307200, minSide: 400, maxSide: 1600, ratio: 2 } as const;

export interface GalleryValues {
  caption: string;
  alt: string;
  /** The day of the photo, "2026-12-01". */
  date: string;
}

export const galleryContent = (v: GalleryValues): GalleryValues => ({ caption: tidy(v.caption), alt: tidy(v.alt), date: v.date.trim() });

export type GalleryErrors = Partial<Record<keyof GalleryValues, string>>;

/** What is wrong with the stored form of a photo's text (`galleryContent`). */
export function validateGallery(v: GalleryValues): GalleryErrors {
  const e: GalleryErrors = {};
  if (count(v.caption) > GALLERY_MAX.caption) e.caption = `At most ${GALLERY_MAX.caption} characters.`;
  if (v.alt === '') e.alt = 'Say in a few words what the photo shows.';
  else if (count(v.alt) > GALLERY_MAX.alt) e.alt = `At most ${GALLERY_MAX.alt} characters.`;
  if (!isDay(v.date)) e.date = 'Choose the day of the photo.';
  for (const k of ['caption', 'alt'] as const) {
    if (!e[k] && hasControl(v[k])) e[k] = 'This holds a character that cannot be shown. Delete it and type the text again.';
  }
  return e;
}

/** The size a picture is stored at: the longest side brought down to the limit, never up. Null when its shape is refused. */
export function gallerySize(width: number, height: number): { w: number; h: number } | null {
  const long = Math.max(width, height);
  if (long < GALLERY_IMAGE.minSide || long > GALLERY_IMAGE.ratio * Math.min(width, height)) return null;
  const target = Math.min(long, GALLERY_IMAGE.maxSide);
  // Multiplied before it is divided, so a whole result stays whole; the short side is rounded
  // up, so that rounding never tips a 2:1 picture over the limit.
  const short = Math.ceil((Math.min(width, height) * target) / long);
  return width >= height ? { w: target, h: short } : { w: short, h: target };
}
