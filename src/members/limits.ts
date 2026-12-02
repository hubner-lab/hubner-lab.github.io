// Card contract limits, mirrored from firebase/firestore.rules so the form refuses what the
// rules would refuse. Keep the two in step: tests/rules covers the rules side, and
// tests/portal/limits.test.mjs compares the list of positions in every place that holds it.
//
// The import carries its extension so that plain Node can load this file in the tests.
import { GROUP_LABEL } from '../lib/team.ts';

/** The positions a member may choose, in the order the form lists them. */
export const MEMBER_GROUPS = ['postdoc', 'phd', 'msc', 'undergrad', 'staff', 'visitor', 'alumni'] as const;

type Option = readonly [string, string];
/** A position and what it is called: the names of the Team page (GROUP_LABEL). */
export const GROUPS: ReadonlyArray<Option> = MEMBER_GROUPS.map((g) => [g, GROUP_LABEL[g]] as const);
const PI_GROUP: Option = ['pi', GROUP_LABEL.pi];

/** Positions offered in the editor. `pi` appears only when the card already is one. */
export function groupOptions(current: string): ReadonlyArray<Option> {
  return current === 'pi' ? [PI_GROUP, ...GROUPS] : GROUPS;
}

/** What a form holds: every field as the text of its control. */
export interface CardValues {
  name: string;
  /** A job title of the person's own. Empty for most: the card then prints the name of the position. */
  role: string;
  /** The position. */
  group: string;
  bio: string;
  interests: string;
  email: string;
  orcid: string;
  scholar: string;
  github: string;
  yearJoined: string;
}

/** The fields of a form, one control each, in the order of the card contract. */
export const FIELD_KEYS = [
  'name', 'role', 'group', 'bio', 'interests', 'email', 'orcid', 'scholar', 'github', 'yearJoined',
] as const;

/** The eleven content keys of the card contract, in contract order. */
export const CONTENT_KEYS = [
  'name', 'role', 'group', 'bio', 'interests', 'email', 'orcid', 'scholar', 'github', 'yearJoined', 'photoRev',
] as const;

/**
 * Fields a card held before it was trimmed (2026-12). A card written with the old form still
 * carries them, and the rules refuse an admin's write to a card with a field they do not know:
 * every admin write that merges into a card deletes these five (adminCards.ts).
 */
export const LEGACY_KEYS = ['alumni', 'website', 'linkedin', 'yearLeft', 'currentPosition'] as const;

export const MAX = {
  name: 80,
  role: 80,
  bio: 600,
  interests: 200,
  email: 120,
  orcid: 19,
  scholar: 20,
  github: 39,
} as const;

const RE = {
  email: /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}$/,
  orcid: /^[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{3}[0-9X]$/,
  scholar: /^[A-Za-z0-9_-]{8,20}$/,
  github: /^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/,
};

/** The four links of a card. Each is stored as an address or an id, never as a whole link. */
export const LINK_KEYS = ['email', 'scholar', 'orcid', 'github'] as const;
export type LinkField = (typeof LINK_KEYS)[number];
/** A link field accepts a pasted whole link, which is longer than the id it is cut down to. */
export const LINK_INPUT_MAX = 300;

/**
 * What a link field stores for what was typed or pasted into it: `mailto:` is dropped, a Scholar
 * address gives the value of `user=`, an ORCID address gives the id, a GitHub address or `@name`
 * gives the user name. Anything else comes back trimmed, for validate() to judge.
 */
export function cleanLink(key: LinkField, text: string): string {
  const t = text.trim();
  switch (key) {
    case 'email':
      return t.replace(/^mailto:/i, '').replace(/\?.*$/, '').trim();
    case 'scholar': {
      const m = /[?&#]user=([^&#\s]*)/.exec(t);
      return m ? m[1] : t;
    }
    case 'orcid': {
      const m = /(?:^|[/\s:])(\d{4}-\d{4}-\d{4}-\d{3}[\dXx])(?:$|[/?#\s])/.exec(t);
      return m ? m[1].toUpperCase() : t;
    }
    case 'github': {
      const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#\s]+)/i.exec(t);
      return m ? m[1] : t.replace(/^@/, '');
    }
  }
}

/** The positions whose members carry a job title of their own more often than not. */
const TITLED_GROUPS: readonly string[] = ['staff', 'visitor'];

/**
 * Whether the member's form asks for a job title: for Staff and Visitor, and for a card that has
 * one stored. Everybody else is called by their position.
 */
export const asksJobTitle = (group: string, storedRole: string) =>
  TITLED_GROUPS.includes(group) || storedRole.trim() !== '';

/**
 * The job title of a stored card, or nothing when it only repeats the name of the position: the
 * old form made everybody type one, and "Postdoc" under the position Postdoc says nothing.
 */
export function ownTitle(role: string, group: string): string {
  const r = role.trim();
  const label = Object.hasOwn(GROUP_LABEL, group) ? GROUP_LABEL[group as keyof typeof GROUP_LABEL] : '';
  return r.toLowerCase() === label.toLowerCase() ? '' : r;
}

/**
 * What a form stores. A field the position does not use is stored empty: the year joined of a
 * former member, and the job title when the form does not ask for one.
 */
export function forPosition(v: CardValues, jobTitle = true): CardValues {
  return { ...v, role: jobTitle ? v.role : '', yearJoined: v.group === 'alumni' ? '' : v.yearJoined };
}

/** "a,  b ,,c" -> "a, b, c"; the rules count the stored string, so the form stores this form. */
export function normalizeInterests(text: string): string {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ');
}

export function parseYear(text: string): number | null {
  const t = text.trim();
  return t === '' ? null : /^-?\d+$/.test(t) ? Number(t) : Number.NaN;
}

/** The first year a card may name. */
export const MIN_YEAR = 1950;
/** The last one: next year, for somebody who joins soon. */
export const maxYear = (thisYear = new Date().getFullYear()) => thisYear + 1;

/** The year typed into a field, when it is one a card may name; undefined for anything else. */
export function cardYear(text: string, thisYear?: number): number | undefined {
  const y = parseYear(text);
  return y !== null && Number.isInteger(y) && y >= MIN_YEAR && y <= maxYear(thisYear) ? y : undefined;
}

export type Errors = Partial<Record<keyof CardValues, string>>;

export function validate(v: CardValues, opts: { piAllowed: boolean; year?: number }): Errors {
  const e: Errors = {};
  const lastYear = maxYear(opts.year);

  const name = v.name.trim();
  if (name.length < 1) e.name = 'Name is required.';
  else if (name.length > MAX.name) e.name = `At most ${MAX.name} characters.`;
  if (v.role.trim().length > MAX.role) e.role = `At most ${MAX.role} characters.`;

  const allowed: string[] = [...MEMBER_GROUPS, ...(opts.piAllowed ? ['pi'] : [])];
  if (!allowed.includes(v.group)) e.group = 'Choose a position.';

  if (v.bio.length > MAX.bio) e.bio = `At most ${MAX.bio} characters.`;
  if (normalizeInterests(v.interests).length > MAX.interests) {
    e.interests = `At most ${MAX.interests} characters in total.`;
  }

  const pattern = (k: LinkField, msg: string) => {
    const s = v[k];
    if (s === '') return;
    if (s.length > MAX[k]) e[k] = `At most ${MAX[k]} characters.`;
    else if (!RE[k].test(s)) e[k] = msg;
  };
  pattern('email', 'Enter a valid address, or leave empty to show none.');
  pattern('orcid', 'An ORCID iD looks like 0000-0001-2345-6789. Paste it, or the link of your ORCID page.');
  pattern('scholar', 'Paste the link of your Google Scholar profile, or the id after "user=" in it.');
  pattern('github', 'Paste the link of your GitHub page, or type your user name.');

  if (parseYear(v.yearJoined) !== null && cardYear(v.yearJoined, opts.year) === undefined) {
    e.yearJoined = `A year from ${MIN_YEAR} to ${lastYear}, or empty.`;
  }
  return e;
}

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const isSlug = (s: string) => s.length <= 48 && SLUG_RE.test(s);

const FOLD: Record<string, string> = { 'ß': 'ss', 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'þ': 'th' };

/** ASCII-fold, lowercase, hyphens: "Sariel Hübner" -> "sariel-hubner". Empty when nothing Latin is left. */
export function slugify(name: string): string {
  const folded = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[ßøæœłđðþ]/g, (c) => FOLD[c]);
  return folded.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
}

/** A slug not in `taken`: base, then base-2, base-3, ... all within 48 characters. */
export function uniqueSlug(name: string, taken: ReadonlySet<string>): string {
  const base = slugify(name) || 'member';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const cand = base.slice(0, 48 - suffix.length).replace(/-+$/, '') + suffix;
    if (!taken.has(cand)) return cand;
  }
}
