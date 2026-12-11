// The new papers of the lab: the "Latest" list of the home page. The publications job writes the
// day it first listed each paper (src/data/publications-seen.json), and the list starts with
// those that arrived last.
// Pure functions. The only import is a type, which is gone before the code runs, so the tests
// load this file in plain Node (tests/site/feed.test.mjs).
import type { Paper } from './publications';

// ---------------------------------------------------------------------------------- the dates file

/**
 * The key of a paper in the dates file: its title in lower case with everything but a-z and
 * 0-9 dropped. It must give what `_key` in scripts/publications.py gives, because that script writes
 * the file; both are held to one list of examples (tests/publications/fixtures/keys.json).
 */
export function seenKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The dates file: a day for a paper that arrived as new, null for one that was always there. */
export type SeenDates = Readonly<Record<string, string | null>>;

/** A day as the dates file writes it, "2026-10-25", and a real day of the calendar. */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * The day a paper arrived: the day the bot first listed it. Null when the paper never was new:
 * its entry is null, it has no entry, or the entry is not a day.
 */
export function seenDay(seen: SeenDates, title: string): string | null {
  // A name that every object has ("constructor") is never a day, so it needs no check of its own.
  const day: unknown = seen[seenKey(title)];
  return isDay(day) ? day : null;
}

const DAY_FORMAT = {
  short: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
  long: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
};

/** A day for a reader: "25 Oct 2026", or "25 October 2026" with `long`. */
export function formatDay(day: string, style: 'short' | 'long' = 'short'): string {
  return DAY_FORMAT[style].format(new Date(`${day}T00:00:00Z`));
}

// ---------------------------------------------------------------------------------- the list

export interface PaperItem {
  /** The day the bot first listed the paper. Null for a paper that never was new. */
  day: string | null;
  /** The year of the paper, which can be the year before the one it was first listed in. */
  year: number;
  title: string;
  /** The key of the paper in the dates file: a name for it that outlives a change of its link. */
  key: string;
  paper: Paper;
}

function paperItem(paper: Paper, seen: SeenDates): PaperItem {
  return { day: seenDay(seen, paper.title), year: paper.year, title: paper.title, key: seenKey(paper.title), paper };
}

/** Every paper once, with its day: a title that the list holds twice counts the first time. */
function paperItems(papers: Paper[], seen: SeenDates): PaperItem[] {
  const met = new Set<string>();
  return papers.map((paper) => paperItem(paper, seen)).filter(({ key, title }) => {
    const name = key || title;
    if (met.has(name)) return false;
    met.add(name);
    return true;
  });
}

/**
 * The rows of the "Latest" list on the home page: the `count` papers that arrived last. When
 * fewer have arrived, the papers that never were new fill the list up, the newest year first,
 * in the order of the list.
 *
 * The home page prints the year of the paper beside each row, not the day it arrived. So the
 * rows are put in the order of that year, and inside one year the papers that arrived come
 * first, then those that fill. A paper of December that the bot lists in January stands at the
 * top of its own year.
 */
export function latest(papers: Paper[], seen: SeenDates, count = 6): PaperItem[] {
  if (count <= 0) return [];
  const items = paperItems(papers, seen);
  // The sorts keep the order of the list for items of one day, and of one year.
  const rows = items
    .filter((item) => item.day !== null)
    .sort((a, b) => (a.day! < b.day! ? 1 : a.day! > b.day! ? -1 : 0))
    .slice(0, count);
  if (rows.length < count) {
    const fill = items.filter((item) => item.day === null).sort((a, b) => b.year - a.year);
    rows.push(...fill.slice(0, count - rows.length));
  }
  return rows.sort((a, b) => b.year - a.year);
}
