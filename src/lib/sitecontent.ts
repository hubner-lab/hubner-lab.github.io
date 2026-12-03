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

// ---------------------------------------------------------------------------------- the page texts
//
// The texts of the home page and of the Research page, as an admin saves them in the Site tab
// ("Page texts"): the document `site/texts`, the file src/data/site/texts.json, and
// src/site.texts.ts, which lays the file over the repository's texts.
//
// Italics. On these pages italics mean one thing: the Latin name of a species. A name is in
// italics because it is a species chip of a question, the Latin name of a study system, or
// marked in a text as *Genus species*. Every such name is then set in italics wherever it
// stands in a text (src/lib/richtext.ts, pieces()), so a name is never in italics in one place
// and upright in another. A star may only mark a Latin name, and a heading or a common name,
// which the pages write without italics, may not hold one of these names.

/** One of the three research questions: a card of the Research page. */
export interface Question {
  title: string;
  /** The text of the card. A Latin name in it is marked as *Genus species*. */
  text: string;
  /** The Latin names of the species: the chips of the card. */
  species: string[];
}

/** A species the lab works with: a pill of the Research page. `latin` is empty when the lab gives none. */
export interface StudySystem {
  name: string;
  latin: string;
}

/** The page texts as a document holds them (firebase/firestore.rules, validTexts). */
export interface Texts {
  heroTitle: string;
  heroTag: string;
  missionTitle: string;
  missionText: string;
  researchTitle: string;
  researchLead: string;
  questions: Question[];
  systems: StudySystem[];
}

export const TEXTS_KEYS = [
  'heroTitle', 'heroTag', 'missionTitle', 'missionText', 'researchTitle', 'researchLead', 'questions', 'systems',
] as const;
export type TextsKey = (typeof TEXTS_KEYS)[number];

/** The most characters a text may hold, and how many entries the two lists hold. */
export const TEXTS_MAX = {
  heroTitle: 60, heroTag: 200, missionTitle: 110, missionText: 700, researchTitle: 60, researchLead: 500,
  questions: 3, questionTitle: 40, questionTextMin: 125, questionText: 600, speciesMin: 2, species: 5,
  systemsMin: 3, systems: 12, systemName: 40, latin: 60,
} as const;

/** The fields that may hold a marked Latin name, and those the pages write as they are. */
const MARKED_KEYS = ['heroTag', 'missionText', 'researchLead'] as const;
const PLAIN_KEYS = ['heroTitle', 'missionTitle', 'researchTitle'] as const;

const LATIN_RE = /^[A-Z][a-z]+ [a-z]+$/;
/** A Latin name as the pages know one: a genus and a species, "Hordeum spontaneum". */
export const isLatin = (v: unknown): v is string => typeof v === 'string' && LATIN_RE.test(v);

const MARK_RE = /\*([A-Z][a-z]+ [a-z]+)\*/g;
/** The Latin names a text marks with stars. */
export const markedNames = (text: string) => [...text.matchAll(MARK_RE)].map((m) => m[1]);
/** A text as a reader sees it: without the stars of its marks. */
export const withoutMarks = (text: string) => text.replace(MARK_RE, '$1');
/** Every star of the text marks a Latin name. */
const marksOnly = (text: string) => !withoutMarks(text).includes('*');

/** Every name the pages set in italics: the chips, the Latin names of the systems, and the marked names. */
export function italicNames(t: Texts): string[] {
  const names = new Set<string>();
  for (const key of MARKED_KEYS) for (const name of markedNames(t[key])) names.add(name);
  for (const q of t.questions) {
    for (const name of markedNames(q.text)) names.add(name);
    for (const name of q.species) names.add(name);
  }
  for (const s of t.systems) if (s.latin) names.add(s.latin);
  return [...names];
}

export type TextsErrors = Partial<Record<TextsKey, string>>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const STAR_HINT = 'A star marks a Latin name, as *Hordeum spontaneum*; any other star has to go.';

function questionProblem(v: unknown): string | null {
  if (!isObject(v)) return 'is not an entry';
  if (!isLine(v.title, 1, TEXTS_MAX.questionTitle) || v.title.includes('*')) return `needs a title of at most ${TEXTS_MAX.questionTitle} characters, without a star`;
  if (!isLine(v.text, 1, TEXTS_MAX.questionText)) return `needs a text of one paragraph, at most ${TEXTS_MAX.questionText} characters`;
  if (!marksOnly(v.text)) return `has a star that marks no Latin name. ${STAR_HINT}`;
  if (count(tidy(withoutMarks(v.text))) < TEXTS_MAX.questionTextMin) return `needs a text of at least ${TEXTS_MAX.questionTextMin} characters`;
  const species = v.species;
  if (!Array.isArray(species) || species.length < TEXTS_MAX.speciesMin || species.length > TEXTS_MAX.species) return `needs ${TEXTS_MAX.speciesMin} to ${TEXTS_MAX.species} species`;
  if (!species.every((name) => isLatin(name) && count(name) <= TEXTS_MAX.latin)) return 'has a species that is not a Latin name of two words (Genus species)';
  if (new Set(species).size !== species.length) return 'names a species twice';
  return null;
}

function systemProblem(v: unknown): string | null {
  if (!isObject(v)) return 'is not an entry';
  if (!isLine(v.name, 1, TEXTS_MAX.systemName) || /[*()<>]/.test(v.name)) return `needs a common name of at most ${TEXTS_MAX.systemName} characters, without brackets or a star`;
  const latin = v.latin ?? '';
  if (latin !== '' && !(isLatin(latin) && count(latin) <= TEXTS_MAX.latin)) return 'has a Latin name that is not two words (Genus species)';
  return null;
}

/**
 * What is wrong with a texts document, field by field: an empty object means the sync job writes
 * it. `data` is anything: a document of the database, the parsed file, or what the form holds.
 */
export function checkTexts(data: Record<string, unknown>): TextsErrors {
  const e: TextsErrors = {};
  for (const key of [...PLAIN_KEYS, ...MARKED_KEYS]) {
    const v = data[key];
    if (!isLine(v, 1, TEXTS_MAX[key])) e[key] = `One paragraph of 1 to ${TEXTS_MAX[key]} characters.`;
    else if ((PLAIN_KEYS as readonly string[]).includes(key) ? v.includes('*') : !marksOnly(v)) {
      e[key] = (PLAIN_KEYS as readonly string[]).includes(key) ? 'A heading holds no star: it is written without italics.' : STAR_HINT;
    }
  }

  const questions = data.questions;
  if (!Array.isArray(questions) || questions.length !== TEXTS_MAX.questions) e.questions = `The page has ${TEXTS_MAX.questions} questions.`;
  else {
    for (const [i, q] of questions.entries()) {
      const problem = questionProblem(q);
      if (problem) {
        e.questions = `Question ${i + 1} ${problem.replace(/\.$/, '')}.`;
        break;
      }
    }
  }

  const systems = data.systems;
  if (!Array.isArray(systems) || systems.length < TEXTS_MAX.systemsMin || systems.length > TEXTS_MAX.systems) {
    e.systems = `Between ${TEXTS_MAX.systemsMin} and ${TEXTS_MAX.systems} study systems.`;
  } else {
    for (const [i, s] of systems.entries()) {
      const problem = systemProblem(s);
      if (problem) {
        e.systems = `Study system ${i + 1} ${problem.replace(/\.$/, '')}.`;
        break;
      }
    }
    if (!e.systems && new Set(systems.map((s) => tidy((s as StudySystem).name))).size !== systems.length) e.systems = 'A study system is listed twice.';
  }

  // Every field holds by itself: now the fields against each other. What the pages write
  // without italics may not hold a name that is in italics elsewhere.
  if (Object.keys(e).length === 0) {
    const t = data as unknown as Texts;
    const names = italicNames(t);
    const holds = (text: string) => names.find((name) => text.includes(name));
    const upright = (what: string, name: string) => `${what} holds "${name}", which is in italics elsewhere on the pages, and a heading or a common name is written without italics. Reword it, or take the name out of the species and the marks.`;
    for (const key of PLAIN_KEYS) {
      const name = holds(t[key]);
      if (name) e[key] = upright('This heading', name);
    }
    for (const [i, q] of t.questions.entries()) {
      const name = holds(q.title);
      if (name && !e.questions) e.questions = upright(`The title of question ${i + 1}`, name);
    }
    for (const [i, s] of t.systems.entries()) {
      const name = holds(s.name);
      if (name && !e.systems) e.systems = upright(`The common name of study system ${i + 1}`, name);
    }
  }
  return e;
}

/** The texts as they are stored: every line tidied, empty species and empty systems dropped. */
export function normalizeTexts(v: Texts): Texts {
  return {
    heroTitle: tidy(v.heroTitle),
    heroTag: tidy(v.heroTag),
    missionTitle: tidy(v.missionTitle),
    missionText: tidy(v.missionText),
    researchTitle: tidy(v.researchTitle),
    researchLead: tidy(v.researchLead),
    questions: v.questions.map((q) => ({ title: tidy(q.title), text: tidy(q.text), species: q.species.map(tidy).filter(Boolean) })),
    systems: v.systems.map((s) => ({ name: tidy(s.name), latin: tidy(s.latin ?? '') })).filter((s) => s.name !== '' || s.latin !== ''),
  };
}

/**
 * The repository's texts with the saved ones laid over them. `data` is the parsed
 * src/data/site/texts.json, or null when there is none. A field that does not pass its own check
 * keeps the text of `defaults`; when the fields then do not fit together (a heading holds a
 * name that another field sets in italics), nothing of the file is used. A file of another
 * version changes nothing.
 */
export function withTexts(defaults: Texts, data: unknown): Texts {
  if (!isObject(data) || data.v !== 1) return defaults;
  const bad = checkTexts(data);
  if (Object.keys(bad).length === 0) return normalizeTexts(data as unknown as Texts);
  // Field by field, each judged alone: put the repository's value in the place of every field
  // that fails, and look at the whole again.
  const patched = { ...data } as Record<string, unknown>;
  for (const key of TEXTS_KEYS) if (key in bad) patched[key] = defaults[key];
  return Object.keys(checkTexts(patched)).length === 0 ? normalizeTexts(patched as unknown as Texts) : defaults;
}
