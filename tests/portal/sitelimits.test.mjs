// node --test tests/portal/sitelimits.test.mjs   (needs no build)
// What the Site tab saves is checked in three places: the form (src/members/siteLimits.ts and
// src/lib/sitecontent.ts), the security rules (firebase/firestore.rules) and the sync job (the
// scripts/sync_*.py), which has the last word. This file holds the three together:
//   1. the shared facts and the page texts: the same numbers and patterns in the three files;
//   2. the answers about publications: the same three copies, and the list
//      tests/shared/decision-documents.json that the form and the job must agree on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DECISION_KINDS, DECISION_REF_MAX, DECISION_TITLE_MAX, decisionId, decisionLabel, findTerms, hideRef, isDecisionRef, parseDoi, refusedDecision,
  GALLERY_IMAGE, GALLERY_MAX, galleryContent, gallerySize, tidy, validateGallery,
} from '../../src/members/siteLimits.ts';

import { searchTerms } from '../../src/lib/publications.ts';
import { FACTS_KEYS, FACTS_MAX, NAV_COUNT, TEXTS_KEYS, TEXTS_MAX } from '../../src/lib/sitecontent.ts';

const source = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const ch = (code) => String.fromCharCode(code);

// ------------------------------------------------------------------------------ 1. three copies

test('the limits of the shared facts are the same in the form, the rules and the sync job', () => {
  const rules = source('firebase/firestore.rules');
  const sync = source('scripts/sync_site.py');
  const form = source('src/lib/sitecontent.ts');

  // The sync job holds the numbers under the same names.
  const block = /^FACTS_MAX = \{([^}]+)\}$/m.exec(sync);
  assert.ok(block, 'sync_site.py has no FACTS_MAX');
  const inSync = Object.fromEntries([...block[1].matchAll(/"(\w+)": (\d+)/g)].map((m) => [m[1], Number(m[2])]));
  assert.deepEqual(inSync, { ...FACTS_MAX });
  assert.ok(sync.includes(`NAV_COUNT = ${NAV_COUNT}`), 'sync_site.py: NAV_COUNT differs');
  const keysInSync = /^FACTS_KEYS = \(([^)]+)\)$/m.exec(sync);
  assert.deepEqual([...keysInSync[1].matchAll(/"(\w+)"/g)].map((m) => m[1]), [...FACTS_KEYS]);

  // The rules hold a line by a pattern that carries its length.
  const start = rules.indexOf('function validFacts(d)');
  const body = rules.slice(start, rules.indexOf('function textsKeys()'));
  const lineOf = (key) => new RegExp(`one\\(d\\.${key}, '\\[\\^\\\\\\\\n\\\\\\\\r\\\\\\\\t\\]\\{1,(\\d+)\\}'\\)`).exec(body);
  for (const key of ['name', 'title', 'description', 'piName', 'piTitle', 'city', 'joinTitle', 'joinText']) {
    const found = lineOf(key);
    assert.ok(found, `firestore.rules: validFacts does not hold ${key} as this test expects`);
    assert.equal(Number(found[1]), FACTS_MAX[key], key);
  }
  assert.ok(body.includes(`d.nav.size() == ${NAV_COUNT}`), 'firestore.rules: the number of menu labels differs');
  assert.equal((body.match(new RegExp(`oneAt\\(d\\.nav, \\d, '\\[\\^\\\\\\\\n\\\\\\\\r\\\\\\\\t\\]\\{1,${FACTS_MAX.navLabel}\\}'\\)`, 'g')) ?? []).length, NAV_COUNT, 'firestore.rules: the menu labels');
  assert.ok(body.includes(`d.address.size() >= 1 && d.address.size() <= ${FACTS_MAX.addressLines}`), 'firestore.rules: the number of address lines differs');
  assert.equal((body.match(new RegExp(`oneAt\\(d\\.address, \\d, '\\[\\^\\\\\\\\n\\\\\\\\r\\\\\\\\t\\]\\{1,${FACTS_MAX.addressLine}\\}'\\)`, 'g')) ?? []).length, FACTS_MAX.addressLines, 'firestore.rules: the address lines');
  assert.ok(body.includes(`d.affiliations.size() >= 1 && d.affiliations.size() <= ${FACTS_MAX.affiliations}`), 'firestore.rules: the number of institutes differs');
  assert.ok(body.includes(`d.funders.size() <= ${FACTS_MAX.funders}`), 'firestore.rules: the number of funders differs');
  assert.ok(body.includes(`d.labAuthors.size() <= ${FACTS_MAX.labAuthorsLine}`), 'firestore.rules: the length of the lab authors line differs');
  const keysInRules = /function factsKeys\(\) \{\s*return \[([^\]]+)\];/.exec(rules);
  assert.deepEqual(keysInRules[1].split(',').map((k) => k.trim().replace(/'/g, '')), [...FACTS_KEYS, 'v', 'rev', 'updatedAt']);

  // The email and the link of an institute: one pattern each, in the form and in the job.
  const email = '[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,50}[.][A-Za-z]{2,10}';
  assert.ok(form.includes(`const EMAIL_RE = /^${email}$/;`), 'sitecontent.ts: EMAIL_RE differs');
  assert.ok(sync.includes(`EMAIL_RE = re.compile(r"^${email}$")`), 'sync_site.py: EMAIL_RE differs');
  assert.ok(body.includes(`one(d.piEmail, '${email}')`), 'firestore.rules: the email pattern differs');
  const inForm = /^const ORG_URL_RE = \/(.+)\/;$/m.exec(form);
  const inJob = /^ORG_URL_RE = re\.compile\(r\"\"\"(.+)\"\"\"\)$/m.exec(sync);
  assert.ok(inForm && inJob, 'ORG_URL_RE is not written as this test expects');
  assert.equal(inForm[1], inJob[1], 'the pattern of a link differs between sitecontent.ts and sync_site.py');
});

test('the limits of the page texts are the same in the form, the rules and the sync job', () => {
  const rules = source('firebase/firestore.rules');
  const sync = source('scripts/sync_site.py');
  const form = source('src/lib/sitecontent.ts');

  const block = /^TEXTS_MAX = \{([^}]+)\}$/m.exec(sync);
  assert.ok(block, 'sync_site.py has no TEXTS_MAX');
  assert.deepEqual(Object.fromEntries([...block[1].matchAll(/"(\w+)": (\d+)/g)].map((m) => [m[1], Number(m[2])])), { ...TEXTS_MAX });
  const keysInSync = /^TEXTS_KEYS = \(([^)]+)\)$/m.exec(sync);
  assert.deepEqual([...keysInSync[1].matchAll(/"(\w+)"/g)].map((m) => m[1]), [...TEXTS_KEYS]);

  const start = rules.indexOf('function validTexts(d)');
  const body = rules.slice(start, rules.indexOf('}', rules.indexOf('d.systems.size() <=', start)));
  for (const key of ['heroTitle', 'heroTag', 'missionTitle', 'missionText', 'researchTitle', 'researchLead']) {
    const found = new RegExp(`one\\(d\\.${key}, '\\[\\^\\\\\\\\n\\\\\\\\r\\\\\\\\t\\]\\{1,(\\d+)\\}'\\)`).exec(body);
    assert.ok(found, `firestore.rules: validTexts does not hold ${key} as this test expects`);
    assert.equal(Number(found[1]), TEXTS_MAX[key], key);
  }
  assert.ok(body.includes(`d.questions.size() == ${TEXTS_MAX.questions}`), 'firestore.rules: the number of questions differs');
  assert.ok(body.includes(`d.systems.size() >= ${TEXTS_MAX.systemsMin} && d.systems.size() <= ${TEXTS_MAX.systems}`), 'firestore.rules: the number of study systems differs');
  const keysInRules = /function textsKeys\(\) \{\s*return \[([^\]]+)\];/.exec(rules);
  assert.deepEqual(keysInRules[1].split(',').map((k) => k.trim().replace(/'/g, '')), [...TEXTS_KEYS, 'v', 'rev', 'updatedAt']);

  // A Latin name and its mark: one pattern in the form, the job, and the test of the built page.
  const latin = '[A-Z][a-z]+ [a-z]+';
  assert.ok(form.includes(`const LATIN_RE = /^${latin}$/;`), 'sitecontent.ts: LATIN_RE differs');
  assert.ok(sync.includes(`LATIN_RE = re.compile(r"^${latin}$")`), 'sync_site.py: LATIN_RE differs');
  assert.ok(form.includes(`const MARK_RE = /\\*(${latin})\\*/g;`), 'sitecontent.ts: MARK_RE differs');
  assert.ok(sync.includes(`MARK_RE = re.compile(r"\\*(${latin})\\*")`), 'sync_site.py: MARK_RE differs');
  assert.ok(source('tests/site/research.test.mjs').includes(`const BINOMIAL = /^${latin}$/;`), 'research.test.mjs: BINOMIAL differs');
});

test('the limits of a Gallery photo are the same in the form, the rules and the sync job', () => {
  const rules = source('firebase/firestore.rules');
  const sync = source('scripts/sync_gallery.py');
  assert.ok(rules.includes(`return line(d.caption, 0, ${GALLERY_MAX.caption}) && line(d.alt, 1, ${GALLERY_MAX.alt}) && isDay(d.date)`), 'firestore.rules: validGallery differs');
  assert.ok(sync.includes(`LINE_LIMITS = {"caption": (0, ${GALLERY_MAX.caption}), "alt": (1, ${GALLERY_MAX.alt})}`), 'sync_gallery.py: LINE_LIMITS differ');
  const { bytes, minSide, maxSide, ratio } = GALLERY_IMAGE;
  for (const part of [`d.data.size() <= ${bytes}`, `d.w <= ${maxSide} && d.h <= ${maxSide}`, `(d.w >= ${minSide} || d.h >= ${minSide})`, `d.w <= ${ratio} * d.h && d.h <= ${ratio} * d.w`]) {
    assert.ok(rules.includes(part), `firestore.rules: validGalleryImage lacks "${part}"`);
  }
  for (const part of [`IMAGE_MAX_BYTES = ${bytes}`, `IMAGE_MAX_SIDE = ${maxSide}`, `IMAGE_MIN_LONG_SIDE = ${minSide}`, `IMAGE_MAX_RATIO = ${ratio}`]) {
    assert.ok(sync.includes(part), `sync_gallery.py lacks "${part}"`);
  }
});

test('the size a Gallery picture is stored at, and the shapes that are refused', () => {
  assert.deepEqual(gallerySize(4000, 3000), { w: 1600, h: 1200 });
  assert.deepEqual(gallerySize(3000, 4000), { w: 1200, h: 1600 });
  assert.deepEqual(gallerySize(800, 600), { w: 800, h: 600 }, 'a small picture is not made larger');
  assert.deepEqual(gallerySize(400, 200), { w: 400, h: 200 });
  for (const [w, h] of [[399, 399], [4001, 2000], [1000, 2001]]) assert.equal(gallerySize(w, h), null, `${w} x ${h}`);
  // whatever is accepted stays within the limits after the scaling
  for (let w = 400; w <= 6000; w += 37) {
    for (const h of [Math.ceil(w / 2), w, Math.floor(w * 1.999)]) {
      const size = gallerySize(w, h);
      assert.ok(size, `${w} x ${h} is refused`);
      assert.ok(Math.max(size.w, size.h) <= GALLERY_IMAGE.maxSide && size.w <= 2 * size.h && size.h <= 2 * size.w, `${w} x ${h} gave ${size.w} x ${size.h}`);
    }
  }
});

test('what a Gallery photo must say', () => {
  const ok = { caption: '', alt: 'Barley in a field', date: '2026-12-01' };
  assert.deepEqual(validateGallery(galleryContent(ok)), {});
  assert.deepEqual(Object.keys(validateGallery(galleryContent({ caption: 'x'.repeat(141), alt: '  ', date: '2026-02-30' }))), ['caption', 'alt', 'date']);
});

test('the Site tab writes what it reads from the database or a file as text', () => {
  for (const file of ['src/members/site.ts', 'src/members/siteFacts.ts', 'src/members/siteGallery.ts', 'src/members/siteTexts.ts', 'src/members/sitePapers.ts', 'src/members/siteStore.ts', 'src/members/dom.ts']) {
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(source(file)), `${file} writes a string as markup`);
  }
});

// ------------------------------------------------------------------------------ 2. answers about publications

const DECISIONS = JSON.parse(source('tests/shared/decision-documents.json'));
/** A value of that list: {"repeat": [unit, n]} is the unit written n times, and a list of parts is joined. */
const part = (v) => (Array.isArray(v) ? v.map(part).join('') : v && typeof v === 'object' && Object.keys(v).join() === 'repeat' ? v.repeat[0].repeat(v.repeat[1]) : v);
const LETTER = { accept: 'p', reject: 'p', add: 'a', hide: 'h' };
async function decisionCase(c) {
  const fields = { ...DECISIONS.base, ...Object.fromEntries(Object.entries(c.set).map(([k, v]) => [k, part(v)])) };
  for (const key of c.drop ?? []) delete fields[key];
  // The id as the job's own test makes it: from the kind and the reference, whatever they are.
  const { createHash } = await import('node:crypto');
  let id = c.id ?? `${LETTER[fields.kind] ?? 'p'}-${createHash('sha256').update(String(fields.ref)).digest('hex').slice(0, 20)}`;
  if (c.letter) id = c.letter + id.slice(1);
  return [id, fields];
}

test('an answer about a publication has one shape in the form, the rules and the sync job', () => {
  const rules = source('firebase/firestore.rules');
  const sync = source('scripts/sync_pubs.py');
  const form = source('src/members/siteLimits.ts');
  const answer = '^(doi:10[.][0-9]{4,9}/[^ "<>]{1,200}|oa:W[0-9]{1,15})$';
  const added = '^doi:10[.][0-9]{4,9}/[^ "<>]{1,200}$';
  const hidden = '^t:[a-z0-9]{1,300}$';
  // The rules: validDecision(id, d).
  assert.ok(rules.includes(`d.kind in ['accept','reject'] && id.matches('^p-[0-9a-f]{20}$')\n               && d.ref.matches('${answer}')`), 'firestore.rules: an answer to a waiting paper differs');
  assert.ok(rules.includes(`d.kind == 'add' && id.matches('^a-[0-9a-f]{20}$')\n               && d.ref.matches('${added}')`), 'firestore.rules: an added DOI differs');
  assert.ok(rules.includes(`d.kind == 'hide' && id.matches('^h-[0-9a-f]{20}$')\n               && d.ref.matches('${hidden}')`), 'firestore.rules: a hidden paper differs');
  assert.ok(rules.includes(`line(d.title, 0, ${DECISION_TITLE_MAX})`) && rules.includes(`d.ref.size() <= ${DECISION_REF_MAX}`), 'firestore.rules: the limits of an answer differ');
  // The sync job.
  for (const [kind, pattern] of [['accept', answer], ['reject', answer], ['add', added]]) {
    assert.ok(sync.includes(`"${kind}": re.compile(r'${pattern}'),`), `sync_pubs.py: REF_RE of ${kind} differs`);
  }
  assert.ok(sync.includes(`"hide": re.compile(r"${hidden}"),`), 'sync_pubs.py: REF_RE of hide differs');
  assert.ok(sync.includes(`REF_MAX = ${DECISION_REF_MAX}\n`) && sync.includes(`TITLE_MAX = ${DECISION_TITLE_MAX}\n`), 'sync_pubs.py: the limits of an answer differ');
  assert.ok(sync.includes('KINDS = ("accept", "reject", "add", "hide")'), 'sync_pubs.py: KINDS differs');
  assert.ok(sync.includes('PREFIX = {"accept": "p", "reject": "p", "add": "a", "hide": "h"}'), 'sync_pubs.py: PREFIX differs');
  assert.ok(sync.includes('ID_RE = re.compile(r"^[pah]-[0-9a-f]{20}$")'), 'sync_pubs.py: ID_RE differs');
  // The form.
  assert.deepEqual([...DECISION_KINDS], ['accept', 'reject', 'add', 'hide']);
  assert.ok(form.includes(`const ANSWER_REF = '${answer}';`) && form.includes(`const ADD_REF = '${added}';`) && form.includes(`const HIDE_REF = '${hidden}';`), 'siteLimits.ts: a pattern differs');
  assert.ok(form.includes("{ accept: 'p', reject: 'p', add: 'a', hide: 'h' }"), 'siteLimits.ts: the letters differ');
});

test('the id of an answer is the letter of its kind and twenty hex of its reference, as the job makes it', async () => {
  assert.ok(DECISIONS.ids.length >= 5);
  for (const [kind, ref, id] of DECISIONS.ids) assert.equal(await decisionId(kind, ref), id, ref);
  assert.equal(await decisionId('accept', 'oa:W1'), await decisionId('reject', 'oa:W1'), 'ours and not ours are one document');
  assert.notEqual(await decisionId('accept', 'doi:10.1/x'), await decisionId('add', 'doi:10.1/x'));
});

test('the form accepts every answer the sync job accepts, and refuses every one it refuses', async () => {
  assert.ok(DECISIONS.accepted.length >= 15);
  assert.ok(DECISIONS.refused.length >= 45);
  for (const c of DECISIONS.accepted) assert.equal(await refusedDecision(...(await decisionCase(c))), null, c.name);
  for (const c of DECISIONS.refused) assert.equal(typeof (await refusedDecision(...(await decisionCase(c)))), 'string', c.name);
});

test('parseDoi: the DOI in what was typed or pasted, in one spelling', () => {
  const doi = '10.1111/eva.12367';
  for (const typed of [doi, ` ${doi} `, 'doi:10.1111/eva.12367', 'DOI: 10.1111/EVA.12367', 'https://doi.org/10.1111/eva.12367', 'http://dx.doi.org/10.1111/Eva.12367', 'HTTPS://DOI.ORG/10.1111/eva.12367']) {
    assert.equal(parseDoi(typed), doi, typed);
  }
  assert.equal(parseDoi('https://doi.org/10.1002/%28SICI%291097-0010%28199608%2971:4;2-4'), '10.1002/(sici)1097-0010(199608)71:4;2-4');
  assert.equal(parseDoi('10.1234/100%'), '10.1234/100%', 'a stray percent sign is read as it is');
  for (const bad of ['', ' ', 'eva.12367', '10.1111', '10.1111/', '11.1111/x', '10.12/x', '10.1111/a b', '10.1111/<x>', '10.1111/a"b', `10.1111/${'a'.repeat(201)}`,
    'https://onlinelibrary.wiley.com/doi/10.1111/eva.12367', 'https://example.org/', 'W2287803853', `10.1111/a${ch(7)}b`]) {
    assert.equal(parseDoi(bad), null, JSON.stringify(bad));
  }
  // what it gives is a reference the rules and the job take
  assert.ok(isDecisionRef('add', `doi:${parseDoi('doi:10.1111/EVA.12367')}`));
});

test('hideRef and decisionLabel: what the tab writes for a paper of the list', () => {
  assert.equal(hideRef('hybridizationandextinction'), 't:hybridizationandextinction');
  assert.equal(hideRef(''), null, 'a title without a letter or a digit has no key');
  assert.equal(hideRef('a'.repeat(300)), `t:${'a'.repeat(300)}`);
  assert.equal(hideRef('a'.repeat(301)), null);
  assert.equal(hideRef('Upper'), null);
  assert.equal(decisionLabel('  A  title\nover two lines\t '), 'A title over two lines');
  assert.equal([...decisionLabel('\u{1F33E}'.repeat(400))].length, DECISION_TITLE_MAX, 'cut by characters, not by half characters');
  assert.equal(decisionLabel('x'.repeat(300)), 'x'.repeat(300));
});

test('findTerms: the words of a query, folded as the Publications page folds them', () => {
  const queries = [
    '', '   ', 'Wild  Barley', ' H' + ch(0xfc) + 'bner 2016 ', 'Hu' + ch(0x308) + 'bner', 'C' + ch(0xe9) + 'line', 'morpho' + ch(0x2010) + 'physiological', 'a' + ch(0x2013) + 'b ' + ch(0x2014) + ' c' + ch(0x2212) + 'd',
    'Rieseberg' + ch(0x2019) + 's', ch(0x2018) + 'quoted' + ch(0x2019), 'd' + ch(0x2bc) + 'Arc', 'GENOME\tWIDE\nscan', 'x' + ch(0xa0) + 'y', ch(0x3b1) + '/' + ch(0x3b2) + ' & ' + ch(0x393),
  ];
  for (const query of queries) assert.deepEqual(findTerms(query), searchTerms(query), JSON.stringify(query));
  assert.deepEqual(findTerms(' H' + ch(0xfc) + 'bner  2016 '), ['hubner', '2016']);
});
