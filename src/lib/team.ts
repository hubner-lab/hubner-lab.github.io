import type { CollectionEntry } from 'astro:content';

export type TeamEntry = CollectionEntry<'team'>;
export type Person = TeamEntry['data'] & { id: string; bio?: string };
export type Group = TeamEntry['data']['group'];

export interface Team {
  /** Every entry with `group === 'pi'`: zero, one or several. */
  pis: Person[];
  /** Everyone else whose position is not Alumni, in display order. */
  current: Person[];
  /** Everyone whose position is Alumni. */
  alumni: Person[];
}

/**
 * What each position is called: the title of a card, and the list the members portal offers.
 * One map for the Team page and the portal, so a position has one name everywhere.
 */
export const GROUP_LABEL: Record<Group, string> = {
  pi: 'Principal Investigator',
  postdoc: 'Postdoc',
  phd: 'PhD Student',
  grad: 'Graduate Student',
  msc: 'MSc Student',
  undergrad: 'Undergraduate Student',
  staff: 'Staff',
  visitor: 'Visitor',
  alumni: 'Alumni',
};

// The order of the positions among the current members. Alumni are a group of their own.
const GROUP_RANK: Record<Group, number> = {
  pi: 0,
  postdoc: 1,
  phd: 2,
  grad: 2,
  msc: 3,
  staff: 4,
  undergrad: 5,
  visitor: 6,
  alumni: 7,
};

const byName = (a: Person, b: Person) => a.name.localeCompare(b.name);

// Smaller first; a missing value sorts after every present one.
const asc = (a?: number, b?: number) =>
  a === undefined ? (b === undefined ? 0 : 1) : b === undefined ? -1 : a - b;

function toPerson(entry: TeamEntry): Person {
  const { bio, ...rest } = entry.data;
  return {
    ...rest,
    id: entry.id,
    bio: bio?.trim() || entry.body?.trim() || undefined,
  };
}

// ---------------------------------------------------------------------------------- the card
// What a card shows, worked out from a person's fields. Pure functions: the Team page calls them
// at build time, and the members portal calls them in the browser to fill its preview card, so
// a member sees the card as the page will draw it.

/**
 * Two letters for a person without a photo: the first letter of the first word of the name and
 * of the last one. One letter for a name of one word, nothing for an empty name.
 */
export function initials(name: string): string {
  const words = name.replace(/[()]/g, ' ').split(/\s+/).filter(Boolean);
  const letter = (word: string | undefined) => [...(word ?? '')][0] ?? '';
  return (letter(words[0]) + (words.length > 1 ? letter(words[words.length - 1]) : '')).toUpperCase();
}

/**
 * The title under a person's name: the job title of their own when one is written, else what
 * their position is called. Empty for a card that has neither yet (the portal's empty preview).
 */
export function titleOf(p: { role?: string; group?: string }): string {
  const label = p.group && Object.hasOwn(GROUP_LABEL, p.group) ? GROUP_LABEL[p.group as Group] : '';
  return p.role?.trim() || label;
}

/**
 * The years line of a card: "Since 2023" for a member of the lab. Empty when the year is not
 * filled, and for a former member: the card asks nothing about leaving, so it says nothing.
 */
export function yearsLabel(p: { group?: string; yearJoined?: number }): string {
  return p.group !== 'alumni' && p.yearJoined !== undefined ? `Since ${p.yearJoined}` : '';
}

/** The links of a card, in the order the card shows them. */
export const LINKS = [
  ['email', 'Email'],
  ['orcid', 'ORCID'],
  ['scholar', 'Scholar'],
  ['github', 'GitHub'],
] as const;

export type LinkKey = (typeof LINKS)[number][0];

/**
 * What a link of a card is called for a screen reader: every card says "Email" and "Scholar",
 * so the name of the person is added, and for a link that leaves the site, the new tab.
 */
export function linkName(key: LinkKey, label: string, name: string): string {
  return `${label}, ${name}${key === 'email' ? '' : ' (opens in a new tab)'}`;
}

/**
 * Where a link of a card leads, made from what the person filled in: an address for "email",
 * an id for the three profiles. Undefined when the field is empty.
 */
export function linkHref(key: LinkKey, value: string | undefined): string | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  switch (key) {
    case 'email': return `mailto:${v}`;
    case 'orcid': return `https://orcid.org/${v}`;
    case 'scholar': return `https://scholar.google.com/citations?user=${v}`;
    case 'github': return `https://github.com/${v}`;
  }
}

/**
 * The people in the two groups of the Team page. Current members: the principal investigator
 * first, then by position; inside a position the pinned people (`order`), then by the year they
 * joined, then by name. Alumni: the pinned people, then by name.
 */
export function buildTeam(entries: TeamEntry[]): Team {
  const people = entries.map(toPerson);

  const pis = people
    .filter((p) => p.group === 'pi')
    .sort((a, b) => asc(a.order, b.order) || byName(a, b));

  const current = people
    .filter((p) => p.group !== 'pi' && p.group !== 'alumni')
    .sort(
      (a, b) =>
        GROUP_RANK[a.group] - GROUP_RANK[b.group] ||
        asc(a.order, b.order) ||
        asc(a.yearJoined, b.yearJoined) ||
        byName(a, b),
    );

  const alumni = people
    .filter((p) => p.group === 'alumni')
    .sort((a, b) => asc(a.order, b.order) || byName(a, b));

  return { pis, current, alumni };
}
