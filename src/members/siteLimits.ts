// The limits of the Site tab, as the form holds them. A news post is checked in three places:
// here, in firebase/firestore.rules (validNews) and in scripts/sync_news.py, which has the last
// word before a post becomes a file. tests/portal/sitelimits.test.mjs holds the three together,
// and runs the list of documents the sync accepts and refuses (tests/shared/news-documents.json)
// through refusedNews() below.
// Pure functions. The imports carry their extension so that plain Node can load this file.
import { isDay } from '../lib/feed.ts';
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

// A control character (other than a new line and a tab), half of a surrogate pair, or one of
// the three characters no text holds. Built from numbers, so this file holds none of them.
const range = (from: number, to: number) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`;
const CONTROL = new RegExp(`[${range(0, 8)}${range(11, 31)}${range(127, 159)}${range(0xfeff, 0xfeff)}${range(0xfffe, 0xffff)}]|\\p{Cs}`, 'u');

/** Characters as the sync job counts them: a letter outside the basic plane is one, not two. */
const count = (s: string) => [...s].length;

/** One line as it is stored: composed characters, every run of white space one space, none at the ends. */
export const tidy = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();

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
    if (!e[k] && CONTROL.test(v[k])) e[k] = 'This holds a character that cannot be shown. Delete it and type the text again.';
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
    if (CONTROL.test(val)) return `${key} contains a control character`;
  }
  if (tidy(doc.title as string) === '') return 'title is empty';
  if (!isNewsDay(doc.date)) return 'date is not a day of the calendar the site accepts';
  const body = doc.body;
  if (typeof body !== 'string') return 'body is not a string';
  if (count(body) < 1 || count(body) > NEWS_MAX.body) return 'body length outside its limits';
  const text = normalizeBody(body);
  if (CONTROL.test(text)) return 'body contains a control character';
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
