// node --test tests/site/sitecontent.test.mjs   (needs no build)
// The facts the pages share and the texts of the home and Research pages, as an admin saves them
// in the Site tab (src/lib/sitecontent.ts). Groups 1 to 4 are about the facts, group 5 does the
// same for the texts and adds their own rule: italics mean a Latin name, everywhere or nowhere.
// The facts:
//   1. the site's own check judges every document of tests/shared/facts-documents.json as the
//      sync job does (tests/sync/test_site_sync.py runs the same list through the job);
//   2. a saved document is laid over the repository's values field by field: a field that does
//      not pass keeps the repository's value, and nothing a file holds can break the config;
//   3. the reader of src/data/site/*.json gives null for a missing or a garbled file;
//   4. the config the pages read is the defaults with the file of the repository laid over them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { readGenerated } from '../../src/lib/generated.ts';
import {
  authorNames, checkFacts, checkTexts, FACTS_KEYS, factsOf, isLatin, italicNames, markedNames, NAV_COUNT, normalizeFacts,
  normalizeTexts, TEXTS_KEYS, withFacts, withoutMarks, withTexts,
} from '../../src/lib/sitecontent.ts';
import { pieces } from '../../src/lib/richtext.ts';
import { defaults, site } from '../../src/site.config.ts';
import { italics, textDefaults, texts } from '../../src/site.texts.ts';

const source = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const ch = (code) => String.fromCharCode(code);

// ------------------------------------------------------------------------------ 1. the shared list

const SHARED = JSON.parse(source('tests/shared/facts-documents.json'));
const expand = (v) =>
  Array.isArray(v) ? v.map(expand)
    : v && typeof v === 'object' ? (Object.keys(v).join() === 'repeat' ? v.repeat[0].repeat(v.repeat[1]) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)])))
      : v;
function fieldsOf(c) {
  const fields = { ...SHARED.base, ...Object.fromEntries(Object.entries(c.set).map(([k, v]) => [k, expand(v)])) };
  for (const key of c.drop ?? []) delete fields[key];
  return fields;
}
/** The verdict of the job on a document: its version, its rev, and every field. */
const accepted = (d) => d.v === 1 && typeof d.rev === 'string' && /^[0-9a-f]{16}$/.test(d.rev) && Object.keys(checkFacts(d)).length === 0;

test('the site accepts every facts document the sync job accepts', () => {
  assert.ok(SHARED.accepted.length >= 15);
  for (const c of SHARED.accepted) assert.deepEqual(checkFacts(fieldsOf(c)), {}, c.name);
});

test('the site refuses every facts document the sync job refuses', () => {
  assert.ok(SHARED.refused.length >= 50);
  for (const c of SHARED.refused) assert.equal(accepted(fieldsOf(c)), false, c.name);
});

test('a problem is reported under the field that has it', () => {
  const only = (over) => Object.keys(checkFacts({ ...SHARED.base, ...over }));
  assert.deepEqual(only({}), []);
  assert.deepEqual(only({ name: '' }), ['name']);
  assert.deepEqual(only({ title: 'Genomics' }), ['title']);
  assert.deepEqual(only({ nav: ['a', 'b'] }), ['nav']);
  assert.deepEqual(only({ piEmail: 'nobody' }), ['piEmail']);
  assert.deepEqual(only({ address: [] }), ['address']);
  assert.deepEqual(only({ affiliations: [{ name: 'A', short: '', url: 'ftp://a.example' }] }), ['affiliations']);
  assert.match(checkFacts({ ...SHARED.base, affiliations: [SHARED.base.affiliations[0], { name: '', short: '', url: '' }] }).affiliations, /^Institute 2 /);
  assert.deepEqual(only({ funders: 'none' }), ['funders']);
  assert.deepEqual(only({ joinEnabled: 1 }), ['joinEnabled']);
  assert.deepEqual(only({ labAuthors: 'a\nb' }), ['labAuthors']);
  assert.deepEqual(only({ name: 7, piName: null, city: [`x${ch(0)}`] }).sort(), ['city', 'name', 'piName']);
});

// ------------------------------------------------------------------------------ 2. laid over the defaults

const saved = (over = {}) => ({ ...SHARED.base, ...over });

test('withFacts: no file, a file of another version, or something that is no document changes nothing', () => {
  for (const data of [null, undefined, 'text', 7, [], {}, { v: 2, ...SHARED.base, v: 2 }, { name: 'Other Lab' }]) {
    assert.equal(withFacts(defaults, data), defaults, JSON.stringify(data)?.slice(0, 40));
  }
});

test('withFacts: every fact of a saved document reaches the config, and the rest stays', () => {
  const data = saved({
    name: 'Barley Lab', title: 'Barley Lab | Genomics of wild cereals', description: 'A lab that studies wild cereals.',
    nav: ['Science', 'People', 'Papers', 'Updates', 'Find us'],
    piName: 'Jane Doe', piTitle: 'Professor', piEmail: 'jane@example.org',
    address: ['Example Institute', '1 Example St.', 'Exampletown'], city: 'Exampletown, Israel',
    affiliations: [{ name: 'Example Institute', short: 'EI', url: 'https://example.org/' }, { name: 'Second Institute', short: '', url: '' }],
    funders: [{ name: 'Example Fund', short: '', url: 'https://fund.example.org' }],
    joinEnabled: true, joinTitle: 'Work with us', joinText: 'Write to us.',
    labAuthors: 'Ann Smith, Bo  Lee ,, ',
  });
  const s = withFacts(defaults, data);
  assert.equal(s.name, 'Barley Lab');
  assert.equal(s.title, 'Barley Lab | Genomics of wild cereals');
  assert.equal(s.description, 'A lab that studies wild cereals.');
  // the menu keeps its five addresses: only the labels are an admin's
  assert.deepEqual(s.nav.map((l) => l.href), defaults.nav.map((l) => l.href));
  assert.deepEqual(s.nav.map((l) => l.label), ['Science', 'People', 'Papers', 'Updates', 'Find us']);
  assert.deepEqual([s.pi.name, s.pi.title, s.pi.email], ['Jane Doe', 'Professor', 'jane@example.org']);
  // the publications list marks the PI by spelling: the old ones stay, the name of the form joins them
  assert.deepEqual(s.pi.spellings, [...defaults.pi.spellings, 'Jane Doe']);
  assert.equal(s.pi.scholar, defaults.pi.scholar);
  assert.deepEqual(s.address, ['Example Institute', '1 Example St.', 'Exampletown']);
  assert.equal(s.city, 'Exampletown, Israel');
  // an empty short name or link is no short name and no link
  assert.deepEqual(s.affiliations, [{ name: 'Example Institute', short: 'EI', url: 'https://example.org/' }, { name: 'Second Institute' }]);
  assert.deepEqual(s.funders, [{ name: 'Example Fund', url: 'https://fund.example.org' }]);
  assert.deepEqual(s.joinUs, { enabled: true, title: 'Work with us', text: 'Write to us.' });
  assert.deepEqual(s.labAuthors, ['Ann Smith', 'Bo Lee']);
  // what the form does not hold
  for (const key of ['url', 'timeZone', 'map', 'themeColor', 'socialImage']) assert.deepEqual(s[key], defaults[key], key);
  assert.deepEqual(Object.keys(s).sort(), Object.keys(defaults).sort());
});

test('withFacts: a field that does not pass keeps the value of the repository, each field by itself', () => {
  const garbled = {
    v: 1,
    name: `bell${ch(7)}`, title: 7, description: 'x'.repeat(201), nav: ['only', 'four', 'labels', 'here'],
    piName: '', piTitle: null, piEmail: 'not an address', address: 'one string', city: ['a list'],
    affiliations: [{ name: 'A', url: 'javascript:alert(1)' }], funders: 'none',
    joinEnabled: 'yes', joinTitle: '', joinText: 'two\nlines', labAuthors: ['a list'],
  };
  assert.deepEqual(withFacts(defaults, garbled), defaults);
  assert.deepEqual(Object.keys(checkFacts(garbled)).sort(), [...FACTS_KEYS].sort(), 'the garbled document has a field that passes');

  // one good field among the bad ones is taken, and only that one
  for (const [key, value, read] of [
    ['description', 'A good description.', (s) => s.description],
    ['city', 'Haifa, Israel', (s) => s.city],
    ['piEmail', 'pi@example.org', (s) => s.pi.email],
    ['joinEnabled', true, (s) => s.joinUs.enabled],
    ['joinText', 'Write to us.', (s) => s.joinUs.text],
  ]) {
    const s = withFacts(defaults, { ...garbled, [key]: value });
    assert.deepEqual(read(s), value, key);
    assert.deepEqual({ ...s, description: defaults.description, city: defaults.city, pi: defaults.pi, joinUs: defaults.joinUs }, { ...defaults }, `${key}: something else changed`);
  }
});

test('withFacts: the title of the home page always names the lab', () => {
  const t = (over) => withFacts(defaults, saved(over));
  // a title that does not name the lab is refused: the repository's title stands while it fits
  assert.equal(t({ title: 'Genomics of wild cereals' }).title, defaults.title);
  // a new name with a title that is missing or does not carry it: the name alone
  assert.equal(t({ name: 'Barley Lab', title: 'Genomics of wild cereals' }).title, 'Barley Lab');
  assert.equal(t({ name: 'Barley Lab', title: 7 }).title, 'Barley Lab');
  assert.equal(t({ name: 'Barley Lab', title: 'Barley Lab: cereals' }).title, 'Barley Lab: cereals');
  // a bad name with a good title for another name: both fall back
  assert.equal(t({ name: '', title: 'Barley Lab: cereals' }).title, defaults.title);
  for (const over of [{}, { title: 'x' }, { name: 'B', title: 'A' }, { name: 'B' }, { name: 3, title: 'B' }]) {
    const s = t(over);
    assert.ok(s.title.includes(s.name), JSON.stringify(over));
  }
});

test('factsOf and normalizeFacts: the config as a document, and a document as it is stored', () => {
  const live = factsOf(defaults);
  assert.deepEqual(Object.keys(live).sort(), [...FACTS_KEYS].sort());
  assert.equal(live.nav.length, NAV_COUNT);
  // the repository's own values are a document the job accepts, and laying it over changes nothing
  assert.deepEqual(checkFacts(live), {});
  assert.deepEqual(withFacts(defaults, { ...live, v: 1 }), defaults);
  assert.deepEqual(normalizeFacts(live), live);

  const typed = normalizeFacts({
    ...live, name: '  Barley   Lab ', address: [' Line one ', '', '  ', 'Line  two'],
    affiliations: [{ name: ' A ', short: ' a ', url: ' https://a.example.org ' }, { name: '', short: '', url: '' }],
    funders: [{ name: '', short: '', url: '' }], labAuthors: ' Ann Smith ,, Bo  Lee , ', piEmail: ' pi@example.org ',
  });
  assert.equal(typed.name, 'Barley Lab');
  assert.deepEqual(typed.address, ['Line one', 'Line two']);
  assert.deepEqual(typed.affiliations, [{ name: 'A', short: 'a', url: 'https://a.example.org' }]);
  assert.deepEqual(typed.funders, []);
  assert.equal(typed.labAuthors, 'Ann Smith, Bo Lee');
  assert.equal(typed.piEmail, 'pi@example.org');
  assert.deepEqual(authorNames(' , '), []);
});

// ------------------------------------------------------------------------------ 3. the reader

test('readGenerated: the parsed file, and null for a missing or a garbled one', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'generated-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = pathToFileURL(`${dir}/`);
  assert.equal(readGenerated('facts', folder), null, 'a missing file');
  writeFileSync(path.join(dir, 'facts.json'), JSON.stringify({ v: 1, name: 'Barley Lab' }));
  assert.deepEqual(readGenerated('facts', folder), { v: 1, name: 'Barley Lab' });
  for (const garbled of ['', '{', '{"v": 1,', 'not json at all', ch(0)]) {
    writeFileSync(path.join(dir, 'facts.json'), garbled);
    assert.equal(readGenerated('facts', folder), null, JSON.stringify(garbled));
  }
  // valid JSON that is no document is the caller's to refuse
  writeFileSync(path.join(dir, 'facts.json'), '[1, 2]');
  assert.deepEqual(readGenerated('facts', folder), [1, 2]);
  assert.equal(withFacts(defaults, readGenerated('facts', folder)), defaults);
  assert.equal(readGenerated('../../../etc/passwd', folder), null);
});

// ------------------------------------------------------------------------------ 4. the real state

test('the config the pages read is the defaults with the repository\'s facts file laid over them', () => {
  const file = new URL('../../src/data/site/facts.json', import.meta.url);
  const data = readGenerated('facts');
  assert.deepEqual(site, withFacts(defaults, data));
  if (!existsSync(file)) {
    assert.equal(data, null);
    assert.equal(site, defaults, 'no facts file, and the config is not the defaults');
    return;
  }
  // The sync job wrote it: every field passes, so nothing of it is silently dropped.
  assert.ok(data !== null && data.v === 1, 'src/data/site/facts.json is not a document of version 1');
  assert.deepEqual(checkFacts(data), {}, 'src/data/site/facts.json holds a field the site refuses');
  assert.deepEqual(factsOf(site), normalizeFacts(data), 'the config does not show what the file holds');
});

test('the defaults are a complete configuration by themselves', () => {
  assert.equal(defaults.nav.length, NAV_COUNT);
  assert.ok(defaults.title.includes(defaults.name));
  assert.ok(defaults.pi.spellings.includes(defaults.pi.name));
  assert.deepEqual(checkFacts(factsOf(defaults)), {});
});

// ------------------------------------------------------------------------------ 5. the page texts

const SHARED_TEXTS = JSON.parse(source('tests/shared/texts-documents.json'));
function textsOfCase(c) {
  const fields = { ...SHARED_TEXTS.base, ...Object.fromEntries(Object.entries(c.set).map(([k, v]) => [k, expand(v)])) };
  for (const key of c.drop ?? []) delete fields[key];
  return fields;
}
const textsAccepted = (d) => d.v === 1 && typeof d.rev === 'string' && /^[0-9a-f]{16}$/.test(d.rev) && Object.keys(checkTexts(d)).length === 0;

test('texts: the site judges every document of the shared list as the sync job does', () => {
  assert.ok(SHARED_TEXTS.accepted.length >= 15 && SHARED_TEXTS.refused.length >= 45);
  for (const c of SHARED_TEXTS.accepted) assert.deepEqual(checkTexts(textsOfCase(c)), {}, c.name);
  for (const c of SHARED_TEXTS.refused) assert.equal(textsAccepted(textsOfCase(c)), false, c.name);
});

test('texts: a problem is reported under the field that has it', () => {
  const only = (over) => Object.keys(checkTexts({ ...SHARED_TEXTS.base, ...over }));
  assert.deepEqual(only({}), []);
  assert.deepEqual(only({ heroTitle: '' }), ['heroTitle']);
  assert.deepEqual(only({ heroTag: 'a * b' }), ['heroTag']);
  assert.deepEqual(only({ questions: [] }), ['questions']);
  assert.deepEqual(only({ systems: [] }), ['systems']);
  assert.match(checkTexts({ ...SHARED_TEXTS.base, questions: [SHARED_TEXTS.base.questions[0], { title: 'B', text: 'short', species: [] }, SHARED_TEXTS.base.questions[2]] }).questions, /^Question 2 /);
  // a heading that holds a name which another field sets in italics: the heading is named
  assert.deepEqual(only({ missionTitle: 'On Helianthus annuus' }), ['missionTitle']);
  assert.match(checkTexts({ ...SHARED_TEXTS.base, missionTitle: 'On Helianthus annuus' }).missionTitle, /"Helianthus annuus"/);
});

test('texts: Latin names, marks, and the names the pages set in italics', () => {
  for (const name of ['Hordeum spontaneum', 'Vitis vinifera', 'Eragrostis tef']) assert.ok(isLatin(name), name);
  for (const name of ['hordeum spontaneum', 'Hordeum', 'Hordeum Spontaneum', 'Triticum turgidum dicoccoides', 'H. spontaneum', ' Hordeum spontaneum', '', 7, null]) assert.ok(!isLatin(name), String(name));
  assert.deepEqual(markedNames('On *Hordeum spontaneum* and *Vitis vinifera*, and *not this*.'), ['Hordeum spontaneum', 'Vitis vinifera']);
  assert.equal(withoutMarks('On *Hordeum spontaneum* (wild barley).'), 'On Hordeum spontaneum (wild barley).');
  assert.equal(withoutMarks('a *very* good * lab'), 'a *very* good * lab');
  const t = { ...SHARED_TEXTS.base, heroTag: 'From *Aegilops tauschii* on.' };
  assert.deepEqual(italicNames(t).sort(), ['Aegilops tauschii', 'Helianthus annuus', 'Hordeum spontaneum']);
});

test('texts: a name that is in italics in one place is in italics in every text', () => {
  const names = ['Hordeum spontaneum', 'Hordeum vulgare'];
  const run = (text) => pieces(text, names).map((p) => (p.latin ? `<${p.text}>` : p.text)).join('');
  assert.equal(run('Wild barley (*Hordeum spontaneum*) and barley.'), 'Wild barley (<Hordeum spontaneum>) and barley.');
  // not marked here, and still set: the name is one of the names of the pages
  assert.equal(run('Hordeum vulgare came from Hordeum spontaneum.'), '<Hordeum vulgare> came from <Hordeum spontaneum>.');
  assert.equal(run('No name here.'), 'No name here.');
  assert.equal(run(''), '');
  assert.deepEqual(pieces('Plain.', []), [{ text: 'Plain.', latin: false }]);
  // the longer of two names that overlap is taken whole
  assert.equal(pieces('Triticum aestivum', ['Triticum aes', 'Triticum aestivum']).filter((p) => p.latin).map((p) => p.text).join(), 'Triticum aestivum');
  // every text of a document the check accepts leaves no name upright and no star behind
  for (const c of SHARED_TEXTS.accepted) {
    const t = normalizeTexts(textsOfCase(c));
    const all = italicNames(t);
    for (const text of [t.heroTag, t.missionText, t.researchLead, ...t.questions.map((q) => q.text)]) {
      const upright = pieces(text, all).filter((p) => !p.latin).map((p) => p.text).join(' ');
      assert.ok(!upright.includes('*'), `${c.name}: a star is left in "${upright.slice(0, 40)}"`);
      for (const name of all) assert.ok(!upright.includes(name), `${c.name}: "${name}" stands upright`);
    }
    for (const plain of [t.heroTitle, t.missionTitle, t.researchTitle, ...t.questions.map((q) => q.title), ...t.systems.map((s) => s.name)]) {
      for (const name of all) assert.ok(!plain.includes(name), `${c.name}: the heading "${plain}" holds "${name}"`);
    }
  }
});

test('withTexts: nothing, another version or no document changes nothing; a saved document is taken', () => {
  for (const data of [null, undefined, 'text', [], {}, { ...SHARED_TEXTS.base, v: 2 }]) assert.equal(withTexts(textDefaults, data), textDefaults);
  const saved = { ...SHARED_TEXTS.base, heroTitle: '  A new   title ' };
  const t = withTexts(textDefaults, saved);
  assert.equal(t.heroTitle, 'A new title');
  assert.deepEqual(t.systems, SHARED_TEXTS.base.systems);
  assert.deepEqual(Object.keys(t).sort(), [...TEXTS_KEYS].sort(), 'v and rev are not texts');
  assert.deepEqual(withTexts(textDefaults, { ...textDefaults, v: 1 }), textDefaults);
});

test('withTexts: a field that does not pass keeps the repository\'s text; fields that do not fit together change nothing', () => {
  // one bad field among good ones: only that one falls back
  const oneBad = withTexts(textDefaults, { ...SHARED_TEXTS.base, heroTag: 'a * b', missionTitle: 'A new mission' });
  assert.equal(oneBad.heroTag, textDefaults.heroTag);
  assert.equal(oneBad.missionTitle, 'A new mission');
  assert.deepEqual(oneBad.questions, SHARED_TEXTS.base.questions);
  // bad lists fall back as a whole
  const badLists = withTexts(textDefaults, { ...SHARED_TEXTS.base, questions: 'none', systems: [{ name: 'One' }] });
  assert.deepEqual(badLists.questions, textDefaults.questions);
  assert.deepEqual(badLists.systems, textDefaults.systems);
  assert.equal(badLists.heroTitle, SHARED_TEXTS.base.heroTitle);
  // everything garbled: the repository's texts
  const garbled = { v: 1, heroTitle: 7, heroTag: null, missionTitle: '', missionText: 'two\nlines', researchTitle: ['x'], researchLead: '*', questions: {}, systems: 3 };
  assert.deepEqual(withTexts(textDefaults, garbled), textDefaults);
  // a heading that is fine alone, and holds a name that the repository's own species set in
  // italics once the saved questions were refused: the pieces do not fit, nothing is used
  const clash = { ...SHARED_TEXTS.base, researchTitle: 'The genomics of Vitis vinifera', questions: 'none' };
  assert.deepEqual(checkTexts({ ...clash, questions: SHARED_TEXTS.base.questions }), {}, 'the heading is fine with the saved questions');
  assert.equal(withTexts(textDefaults, clash), textDefaults);
  // whatever comes out is a document the check accepts
  for (const data of [oneBad, badLists, withTexts(textDefaults, garbled)]) assert.deepEqual(checkTexts(data), {});
});

test('the texts the pages read are the defaults with the repository\'s texts file laid over them', () => {
  const file = new URL('../../src/data/site/texts.json', import.meta.url);
  const data = readGenerated('texts');
  assert.deepEqual(texts, withTexts(textDefaults, data));
  assert.deepEqual([...italics].sort(), italicNames(texts).sort());
  assert.deepEqual(checkTexts(textDefaults), {}, 'the repository\'s own texts do not pass the check');
  assert.deepEqual(checkTexts(texts), {});
  if (!existsSync(file)) {
    assert.equal(texts, textDefaults, 'no texts file, and the texts are not the defaults');
    return;
  }
  assert.ok(data !== null && data.v === 1, 'src/data/site/texts.json is not a document of version 1');
  assert.deepEqual(checkTexts(data), {}, 'src/data/site/texts.json holds a field the site refuses');
});
