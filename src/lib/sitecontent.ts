// The facts the pages share, as an admin saves them in the Site tab of /members: their limits,
// the check of a saved document, and how a saved document becomes the site's configuration.
//
// A document is checked in three places with the same limits: the form (this file), the
// security rules (firebase/firestore.rules, validFacts) and the sync job (scripts/sync_site.py),
// which writes src/data/site/facts.json. The site then reads that file through withFacts(),
// which checks every field once more and keeps the repository's own value for any field that
// does not pass: a wrong file can change a text, never break a page or the build.
// tests/portal/sitelimits.test.mjs and tests/shared/facts-documents.json hold the copies together.
//
// Pure functions. The imports carry their extension so that plain Node can load this file.
import { count, hasControl, tidy } from './plaintext.ts';
import type { Organisation, SiteConfig } from '../site.config.ts';

/** An institute or a funder as a document holds it: three strings, the last two may be empty. */
export interface FactsOrg {
  name: string;
  short: string;
  url: string;
}

/** The shared facts as a document holds them (firebase/firestore.rules, validFacts). */
export interface Facts {
  name: string;
  title: string;
  description: string;
  /** The five labels of the menu, in the order of the menu. */
  nav: string[];
  piName: string;
  piTitle: string;
  piEmail: string;
  address: string[];
  city: string;
  affiliations: FactsOrg[];
  funders: FactsOrg[];
  joinEnabled: boolean;
  joinTitle: string;
  joinText: string;
  /** Names, separated by commas, on one line. */
  labAuthors: string;
}

export const FACTS_KEYS = [
  'name', 'title', 'description', 'nav', 'piName', 'piTitle', 'piEmail', 'address', 'city',
  'affiliations', 'funders', 'joinEnabled', 'joinTitle', 'joinText', 'labAuthors',
] as const;
export type FactsKey = (typeof FACTS_KEYS)[number];

/** The most characters a line may hold, and the most entries a list may hold. */
export const FACTS_MAX = {
  name: 40, title: 70, description: 200, navLabel: 20, piName: 60, piTitle: 60,
  addressLine: 80, addressLines: 6, city: 60,
  orgName: 80, orgShort: 40, orgUrl: 200, affiliations: 4, funders: 8,
  joinTitle: 60, joinText: 300, labAuthor: 80, labAuthors: 40, labAuthorsLine: 1500,
} as const;
/** The menu has five pages; their addresses are the site's, only the labels are an admin's. */
export const NAV_COUNT = 5;

const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,50}[.][A-Za-z]{2,10}$/;
// The link of an institute or a funder: http or https, a host name with a top-level domain, an
// optional port and path. The same pattern as ORG_URL_RE in scripts/sync_site.py.
const ORG_URL_RE = /^https?:\/\/([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?[.])+[A-Za-z]{2,24}(:[0-9]{1,5})?(\/[^\s\\<>"'`]*)?$/;

/** One line of text of `min` to `max` characters, with nothing that cannot be shown. */
function isLine(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && !/[\n\r\t]/.test(v) && !hasControl(v) && count(v) <= max && count(tidy(v)) >= min;
}

const isOrgUrl = (v: unknown) => v === '' || (typeof v === 'string' && count(v) <= FACTS_MAX.orgUrl && !hasControl(v) && ORG_URL_RE.test(v));

function orgProblem(v: unknown): string | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'is not an entry';
  const o = v as Record<string, unknown>;
  if (!isLine(o.name, 1, FACTS_MAX.orgName)) return `needs a name of at most ${FACTS_MAX.orgName} characters`;
  if (!isLine(o.short ?? '', 0, FACTS_MAX.orgShort)) return `has a short name of more than ${FACTS_MAX.orgShort} characters`;
  if (!isOrgUrl(o.url ?? '')) return 'has a link that is not a web address (https://…)';
  return null;
}

function orgsProblem(v: unknown, min: number, max: number, what: string): string | null {
  if (!Array.isArray(v) || v.length < min || v.length > max) return min > 0 ? `Between ${min} and ${max} ${what}s.` : `At most ${max} ${what}s.`;
  for (const [i, entry] of v.entries()) {
    const problem = orgProblem(entry);
    if (problem) return `${what[0].toUpperCase()}${what.slice(1)} ${i + 1} ${problem}.`;
  }
  return null;
}

/** The names of the line "a, b ,, c": each tidied, the empty ones dropped. */
export const authorNames = (line: string) => line.split(',').map(tidy).filter(Boolean);

export type FactsErrors = Partial<Record<FactsKey, string>>;

/**
 * What is wrong with a facts document, field by field: an empty object means the sync job writes
 * it. `data` is anything: a document of the database, the parsed file, or what the form holds.
 */
export function checkFacts(data: Record<string, unknown>): FactsErrors {
  const e: FactsErrors = {};
  const line = (k: FactsKey, min: number, max: number, what: string) => {
    if (!isLine(data[k], min, max)) e[k] = `${what}: one line of ${min === 0 ? 'at most' : `${min} to`} ${max} characters.`;
  };
  line('name', 1, FACTS_MAX.name, 'The name of the lab');
  line('title', 1, FACTS_MAX.title, 'The title of the home page');
  line('description', 1, FACTS_MAX.description, 'The description of the site');
  line('piName', 1, FACTS_MAX.piName, 'The name');
  line('piTitle', 1, FACTS_MAX.piTitle, 'The academic title');
  line('city', 1, FACTS_MAX.city, 'Town and country');
  line('joinTitle', 1, FACTS_MAX.joinTitle, 'The heading');
  line('joinText', 1, FACTS_MAX.joinText, 'The text');

  // The title of the home page ends every search result of the site: it names the lab.
  if (!e.name && !e.title && !tidy(data.title as string).includes(tidy(data.name as string))) {
    e.title = 'The title of the home page must contain the name of the lab as it is written above.';
  }

  const nav = data.nav;
  if (!Array.isArray(nav) || nav.length !== NAV_COUNT || !nav.every((label) => isLine(label, 1, FACTS_MAX.navLabel))) {
    e.nav = `The menu has ${NAV_COUNT} labels of 1 to ${FACTS_MAX.navLabel} characters each.`;
  }
  if (typeof data.piEmail !== 'string' || !EMAIL_RE.test(data.piEmail)) e.piEmail = 'Enter a valid email address.';

  const address = data.address;
  if (!Array.isArray(address) || address.length < 1 || address.length > FACTS_MAX.addressLines || !address.every((l) => isLine(l, 1, FACTS_MAX.addressLine))) {
    e.address = `The address has 1 to ${FACTS_MAX.addressLines} lines of at most ${FACTS_MAX.addressLine} characters each.`;
  }

  const affiliations = orgsProblem(data.affiliations, 1, FACTS_MAX.affiliations, 'institute');
  if (affiliations) e.affiliations = affiliations;
  const funders = orgsProblem(data.funders, 0, FACTS_MAX.funders, 'funder');
  if (funders) e.funders = funders;

  if (typeof data.joinEnabled !== 'boolean') e.joinEnabled = 'The switch is on or off.';

  const authors = data.labAuthors;
  if (!isLine(authors, 0, FACTS_MAX.labAuthorsLine)) e.labAuthors = `Names on one line, separated by commas, at most ${FACTS_MAX.labAuthorsLine} characters.`;
  else {
    const names = authorNames(authors);
    if (names.length > FACTS_MAX.labAuthors) e.labAuthors = `At most ${FACTS_MAX.labAuthors} names.`;
    else if (names.some((n) => count(n) > FACTS_MAX.labAuthor)) e.labAuthors = `A name has at most ${FACTS_MAX.labAuthor} characters.`;
  }
  return e;
}

const org = (o: FactsOrg): FactsOrg => ({ name: tidy(o.name), short: tidy(o.short ?? ''), url: (o.url ?? '').trim() });

/** The facts as they are stored: every line tidied, empty lines and empty entries dropped. */
export function normalizeFacts(v: Facts): Facts {
  return {
    name: tidy(v.name),
    title: tidy(v.title),
    description: tidy(v.description),
    nav: v.nav.map(tidy),
    piName: tidy(v.piName),
    piTitle: tidy(v.piTitle),
    piEmail: v.piEmail.trim(),
    address: v.address.map(tidy).filter(Boolean),
    city: tidy(v.city),
    affiliations: v.affiliations.map(org).filter((o) => o.name !== '' || o.short !== '' || o.url !== ''),
    funders: v.funders.map(org).filter((o) => o.name !== '' || o.short !== '' || o.url !== ''),
    joinEnabled: v.joinEnabled === true,
    joinTitle: tidy(v.joinTitle),
    joinText: tidy(v.joinText),
    labAuthors: authorNames(v.labAuthors).join(', '),
  };
}

const toOrg = (o: FactsOrg): Organisation => ({ name: tidy(o.name), ...(tidy(o.short ?? '') ? { short: tidy(o.short) } : {}), ...(o.url ? { url: o.url } : {}) });
const fromOrg = (o: Organisation): FactsOrg => ({ name: o.name, short: o.short ?? '', url: o.url ?? '' });

/** The configuration of the site as a facts document: what the form shows as the live values. */
export function factsOf(site: SiteConfig): Facts {
  return {
    name: site.name,
    title: site.title,
    description: site.description,
    nav: site.nav.map((link) => link.label),
    piName: site.pi.name,
    piTitle: site.pi.title,
    piEmail: site.pi.email,
    address: [...site.address],
    city: site.city,
    affiliations: site.affiliations.map(fromOrg),
    funders: site.funders.map(fromOrg),
    joinEnabled: site.joinUs.enabled,
    joinTitle: site.joinUs.title,
    joinText: site.joinUs.text,
    labAuthors: site.labAuthors.join(', '),
  };
}

/**
 * The configuration with the saved facts laid over it. `data` is the parsed
 * src/data/site/facts.json, or null when there is none. A field that does not pass its check
 * keeps the value of `defaults`, each field by itself; a file of another version changes nothing.
 * The menu keeps its addresses: only the labels are taken.
 */
export function withFacts(defaults: SiteConfig, data: unknown): SiteConfig {
  if (typeof data !== 'object' || data === null || Array.isArray(data) || (data as { v?: unknown }).v !== 1) return defaults;
  const d = data as Record<string, unknown> & Facts;
  const bad = checkFacts(d);
  const ok = (k: FactsKey) => !(k in bad);

  // The title is checked against the name: when the pair does not hold, each falls back alone.
  const pairBroken = !ok('title') && typeof d.title === 'string' && typeof d.name === 'string' && ok('name');
  const name = ok('name') ? tidy(d.name) : defaults.name;
  let title = ok('title') ? tidy(d.title) : defaults.title;
  if (!title.includes(name)) title = pairBroken || !defaults.title.includes(name) ? name : defaults.title;

  const piName = ok('piName') ? tidy(d.piName) : defaults.pi.name;
  return {
    ...defaults,
    name,
    title,
    description: ok('description') ? tidy(d.description) : defaults.description,
    nav: ok('nav') && defaults.nav.length === NAV_COUNT ? defaults.nav.map((link, i) => ({ href: link.href, label: tidy(d.nav[i]) })) : defaults.nav,
    pi: {
      ...defaults.pi,
      name: piName,
      title: ok('piTitle') ? tidy(d.piTitle) : defaults.pi.title,
      email: ok('piEmail') ? d.piEmail : defaults.pi.email,
      // The publications list marks the PI by these spellings: the name of the form joins them.
      spellings: defaults.pi.spellings.includes(piName) ? defaults.pi.spellings : [...defaults.pi.spellings, piName],
    },
    address: ok('address') ? d.address.map(tidy) : defaults.address,
    city: ok('city') ? tidy(d.city) : defaults.city,
    affiliations: ok('affiliations') ? d.affiliations.map(toOrg) : defaults.affiliations,
    funders: ok('funders') ? d.funders.map(toOrg) : defaults.funders,
    joinUs: {
      enabled: ok('joinEnabled') ? d.joinEnabled : defaults.joinUs.enabled,
      title: ok('joinTitle') ? tidy(d.joinTitle) : defaults.joinUs.title,
      text: ok('joinText') ? tidy(d.joinText) : defaults.joinUs.text,
    },
    labAuthors: ok('labAuthors') ? authorNames(d.labAuthors) : defaults.labAuthors,
  };
}
