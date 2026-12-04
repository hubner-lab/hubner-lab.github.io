// The limits of the Site tab, as the form holds them. A news post is checked in three places:
// here, in firebase/firestore.rules (validNews) and in scripts/sync_news.py, which has the last
// word before a post becomes a file. tests/portal/sitelimits.test.mjs holds the three together,
// and runs the list of documents the sync accepts and refuses (tests/shared/news-documents.json)
// through refusedNews() below.
// Pure functions. The imports carry their extension so that plain Node can load this file.
import { isDay } from '../lib/feed.ts';
import { count, hasControl, tidy } from '../lib/plaintext.ts';
import { slugify } from './limits.ts';

/** The five fields of a news post, in contract order. */
export const NEWS_KEYS = ['title', 'date', 'summary', 'tags', 'body'] as const;
export type NewsKey = (typeof NEWS_KEYS)[number];
/** What the form of a post holds, and what a post stores: five strings. */
export type NewsValues = Record<NewsKey, string>;

/** The most characters a field may hold. */
export const NEWS_MAX = { title: 120, summary: 300, tags: 160, body: 20000 } as const;
/** The first and the last year a post may be dated. */
export const NEWS_YEARS = [2000, 2099] as const;

export const NEWS_SLUG_MAX = 80;
const NEWS_SLUG_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(-[a-z0-9]+)*$/;
/** The address of a post: its day, then words. */
export const isNewsSlug = (s: unknown): s is string =>
  typeof s === 'string' && s.length <= NEWS_SLUG_MAX && NEWS_SLUG_RE.test(s);

const REV_RE = /^[0-9a-f]{16}$/;

export { tidy };

/** "a,  b ,,a" -> "a, b": the tags as one line, each once. */
export const normalizeTags = (text: string) => [...new Set(text.split(',').map(tidy).filter(Boolean))].join(', ');

/** The text of a post as it is stored: one kind of line end, no blanks at the end of a line, no empty lines around it. */
export const normalizeBody = (text: string) =>
  text.normalize('NFC').replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/\s+$/, '')).join('\n').replace(/^\n+|\n+$/g, '');

/** What a post stores for what the form holds. */
export function newsContent(v: NewsValues): NewsValues {
  return { title: tidy(v.title), date: v.date.trim(), summary: tidy(v.summary), tags: normalizeTags(v.tags), body: normalizeBody(v.body) };
}

/** A day a post may carry: a real day of the calendar within NEWS_YEARS. */
export function isNewsDay(value: unknown): value is string {
  if (!isDay(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= NEWS_YEARS[0] && year <= NEWS_YEARS[1];
}

export type NewsErrors = Partial<Record<NewsKey, string>>;

/**
 * What is wrong with the stored form of a post (`newsContent`). A draft may have no text yet; a
 * post that is published needs one.
 */
export function validateNews(v: NewsValues, opts: { publish: boolean }): NewsErrors {
  const e: NewsErrors = {};
  const tooLong = (k: 'title' | 'summary' | 'tags' | 'body') => count(v[k]) > NEWS_MAX[k];
  if (v.title === '') e.title = 'A title is required.';
  else if (tooLong('title')) e.title = `At most ${NEWS_MAX.title} characters.`;
  if (!isNewsDay(v.date)) e.date = `Choose a day between ${NEWS_YEARS[0]} and ${NEWS_YEARS[1]}.`;
  if (tooLong('summary')) e.summary = `At most ${NEWS_MAX.summary} characters.`;
  if (tooLong('tags')) e.tags = `At most ${NEWS_MAX.tags} characters in total.`;
  if (tooLong('body')) e.body = `At most ${NEWS_MAX.body} characters.`;
  else if (opts.publish && v.body.trim() === '') e.body = 'Write the text of the post before publishing it.';
  for (const k of NEWS_KEYS) {
    if (!e[k] && hasControl(v[k])) e[k] = 'This holds a character that cannot be shown. Delete it and type the text again.';
  }
  return e;
}

/**
 * Why the sync job would leave this published document out, or null when it would write it: the
 * verdict of validate_post in scripts/sync_news.py, on a document as the database holds it.
 */
export function refusedNews(doc: Record<string, unknown>): string | null {
  if (doc.v !== 1) return 'unsupported schema version v';
  if (!isNewsSlug(doc.slug)) return 'invalid slug';
  if (typeof doc.rev !== 'string' || !REV_RE.test(doc.rev)) return 'invalid rev';
  for (const key of ['title', 'summary', 'tags'] as const) {
    const val = doc[key];
    if (typeof val !== 'string') return `${key} is not a string`;
    if (count(val) > NEWS_MAX[key] || (key === 'title' && count(val) < 1)) return `${key} length outside its limits`;
    if (/[\n\r\t]/.test(val)) return `${key} is more than one line`;
    if (hasControl(val)) return `${key} contains a control character`;
  }
  if (tidy(doc.title as string) === '') return 'title is empty';
  if (!isNewsDay(doc.date)) return 'date is not a day of the calendar the site accepts';
  const body = doc.body;
  if (typeof body !== 'string') return 'body is not a string';
  if (count(body) < 1 || count(body) > NEWS_MAX.body) return 'body length outside its limits';
  const text = normalizeBody(body);
  if (hasControl(text)) return 'body contains a control character';
  if (text.trim() === '') return 'body is empty';
  return null;
}

/**
 * The address of a post at its first publish: its day, then its title as words, and a number
 * when that address is taken. A title without a Latin letter or a digit gives "news".
 */
export function newsSlug(date: string, title: string, taken: ReadonlySet<string>): string {
  const base = `${date}-${slugify(title) || 'news'}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
}

/** Where a post stands. `changed`: published, and the working copy differs from the public one. */
export type NewsState = 'draft' | 'published' | 'changed' | 'unpublished';

export function newsState(status: unknown, workingRev: string, publishedRev: string | null): NewsState {
  if (status === 'published') return publishedRev !== null && publishedRev === workingRev ? 'published' : 'changed';
  return status === 'unpublished' ? 'unpublished' : 'draft';
}

export const NEWS_STATE_LABEL: Record<NewsState, string> = {
  draft: 'Draft',
  published: 'Published',
  changed: 'Changes not published',
  unpublished: 'Unpublished',
};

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
