// node --test tests/portal/limits.test.mjs  (Node 24 strips the TypeScript types itself)
// The last test reads dist/members/index.html: run it after `pnpm build`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  slugify, uniqueSlug, isSlug, validate, normalizeInterests, groupOptions, cleanLink, forPosition,
  asksJobTitle, ownTitle, GROUPS, MEMBER_GROUPS, FIELD_KEYS, CONTENT_KEYS, LEGACY_KEYS, LINK_KEYS, MAX,
} from '../../src/members/limits.ts';
import { PORTAL_GROUPS } from '../../src/members/managed.ts';
import { GROUP_LABEL } from '../../src/lib/team.ts';

const source = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

const ok = {
  name: 'Jane Doe', role: '', group: 'phd', bio: '', interests: '', email: '',
  orcid: '', scholar: '', github: '', yearJoined: '',
};

test('slugify folds accents and symbols to ASCII', () => {
  assert.equal(slugify('Sariel Hübner'), 'sariel-hubner');
  assert.equal(slugify('Zoë Åberg'), 'zoe-aberg');
  assert.equal(slugify('  Łukasz  Strauß-Øster '), 'lukasz-strauss-oster');
  assert.equal(slugify('שרה'), '');
  assert.equal(slugify('a'.repeat(60)).length, 48);
});

test('uniqueSlug avoids taken slugs and stays a valid slug', () => {
  assert.equal(uniqueSlug('Jane Doe', new Set()), 'jane-doe');
  assert.equal(uniqueSlug('Jane Doe', new Set(['jane-doe'])), 'jane-doe-2');
  assert.equal(uniqueSlug('Jane Doe', new Set(['jane-doe', 'jane-doe-2'])), 'jane-doe-3');
  assert.equal(uniqueSlug('שרה', new Set()), 'member');
  const long = uniqueSlug('x'.repeat(60), new Set(['x'.repeat(48)]));
  assert.ok(isSlug(long) && long.endsWith('-2') && long.length <= 48);
});

test('validate mirrors the rules', () => {
  assert.deepEqual(validate(ok, { piAllowed: false }), {});
  const bad = validate({ ...ok, name: '', group: 'pi', github: 'https://github.com/x', orcid: '1234', yearJoined: '1900' }, { piAllowed: false });
  assert.deepEqual(Object.keys(bad).sort(), ['github', 'group', 'name', 'orcid', 'yearJoined']);
  assert.deepEqual(validate({ ...ok, group: 'pi' }, { piAllowed: true }), {});
  // The job title is optional and at most 80 characters; Alumni is a position; `grad` is not one here.
  assert.deepEqual(validate({ ...ok, role: 'Research Programmer', group: 'staff' }, { piAllowed: false }), {});
  assert.ok(validate({ ...ok, role: 'x'.repeat(81) }, { piAllowed: false }).role);
  assert.deepEqual(validate({ ...ok, group: 'alumni' }, { piAllowed: false }), {});
  assert.ok(validate({ ...ok, group: 'grad' }, { piAllowed: true }).group);
  assert.ok(validate({ ...ok, group: '' }, { piAllowed: true }).group);
  assert.ok(validate({ ...ok, bio: 'x'.repeat(601) }, { piAllowed: false }).bio);
  assert.ok(validate({ ...ok, interests: 'a, '.repeat(100) }, { piAllowed: false }).interests);
  assert.deepEqual(validate({ ...ok, yearJoined: '2027' }, { piAllowed: false, year: 2026 }), {});
  assert.ok(validate({ ...ok, yearJoined: '2028' }, { piAllowed: false, year: 2026 }).yearJoined);
});

test('interests are normalised before the limit is counted', () => {
  assert.equal(normalizeInterests('a,  b ,,c'), 'a, b, c');
});

test('pi is offered only to a card that already is one', () => {
  assert.ok(!groupOptions('phd').some(([v]) => v === 'pi'));
  assert.ok(groupOptions('pi').some(([v]) => v === 'pi'));
  assert.ok(!groupOptions('pi').some(([v]) => v === 'grad'));
});

test('the card contract is eleven fields, and a form holds all of them but the photo', () => {
  assert.deepEqual([...CONTENT_KEYS], ['name', 'role', 'group', 'bio', 'interests', 'email', 'orcid', 'scholar', 'github', 'yearJoined', 'photoRev']);
  assert.deepEqual([...FIELD_KEYS], CONTENT_KEYS.filter((k) => k !== 'photoRev'));
  assert.deepEqual([...LEGACY_KEYS].sort(), ['alumni', 'currentPosition', 'linkedin', 'website', 'yearLeft']);
  assert.ok(LEGACY_KEYS.every((k) => !CONTENT_KEYS.includes(k)));
  assert.ok(LINK_KEYS.every((k) => FIELD_KEYS.includes(k) && k in MAX));
});

test('a pasted link is cut down to what the card stores', () => {
  const cases = [
    ['email', '  mailto:jane@example.org ', 'jane@example.org'],
    ['email', 'MAILTO:jane@example.org?subject=Hello', 'jane@example.org'],
    ['email', 'jane@example.org', 'jane@example.org'],
    ['scholar', 'https://scholar.google.com/citations?user=AbCdEfGhIjKl&hl=en', 'AbCdEfGhIjKl'],
    ['scholar', 'https://scholar.google.co.il/citations?hl=en&user=AbCd-fGh_jKl#d=gs_md', 'AbCd-fGh_jKl'],
    ['scholar', 'scholar.google.com/citations?user=AbCdEfGhIjKl', 'AbCdEfGhIjKl'],
    ['scholar', ' AbCdEfGhIjKl ', 'AbCdEfGhIjKl'],
    ['orcid', 'https://orcid.org/0000-0001-2345-6789', '0000-0001-2345-6789'],
    ['orcid', 'orcid.org/0000-0001-2345-678x/', '0000-0001-2345-678X'],
    ['orcid', 'ORCID: 0000-0001-2345-6789', '0000-0001-2345-6789'],
    ['orcid', '0000-0001-2345-6789', '0000-0001-2345-6789'],
    ['github', 'https://github.com/janedoe', 'janedoe'],
    ['github', 'http://www.github.com/janedoe/some-repo?tab=readme', 'janedoe'],
    ['github', 'github.com/janedoe/', 'janedoe'],
    ['github', '@janedoe', 'janedoe'],
    ['github', 'janedoe', 'janedoe'],
  ];
  for (const [key, typed, stored] of cases) {
    assert.equal(cleanLink(key, typed), stored, `${key}: ${typed}`);
    assert.deepEqual(validate({ ...ok, [key]: stored }, { piAllowed: false }), {}, `${key}: ${stored} is not accepted`);
    assert.equal(cleanLink(key, stored), stored, `${key}: cleaning twice changes ${stored}`);
  }
  // What is no link of the kind comes back trimmed, and validate() refuses it.
  assert.equal(cleanLink('orcid', ' 1234 '), '1234');
  assert.equal(cleanLink('scholar', 'https://example.org/me'), 'https://example.org/me');
  assert.ok(validate({ ...ok, scholar: cleanLink('scholar', 'https://example.org/me') }, { piAllowed: false }).scholar);
  assert.ok(validate({ ...ok, github: cleanLink('github', 'https://gitlab.com/janedoe') }, { piAllowed: false }).github);
  for (const key of LINK_KEYS) assert.equal(cleanLink(key, '   '), '');
});

test('a field the position does not use is stored empty', () => {
  const typed = { ...ok, role: 'Research Programmer', yearJoined: '2021' };
  assert.deepEqual(forPosition({ ...typed, group: 'staff' }), { ...typed, group: 'staff' });
  assert.equal(forPosition({ ...typed, group: 'phd' }, false).role, '');
  assert.equal(forPosition({ ...typed, group: 'phd' }, false).yearJoined, '2021');
  assert.equal(forPosition({ ...typed, group: 'alumni' }).yearJoined, '');
  assert.equal(forPosition({ ...typed, group: 'alumni' }).role, 'Research Programmer');
});

test('the form asks for a job title from Staff and Visitor, and from a card that has one', () => {
  assert.ok(asksJobTitle('staff', ''));
  assert.ok(asksJobTitle('visitor', ''));
  for (const g of ['postdoc', 'phd', 'msc', 'undergrad', 'alumni', 'pi', '']) assert.ok(!asksJobTitle(g, ''), g);
  assert.ok(asksJobTitle('phd', 'Lab Manager'));
  assert.ok(!asksJobTitle('phd', '  '));
});

test('a stored title that only repeats the position is no title of one\'s own', () => {
  assert.equal(ownTitle('Postdoc', 'postdoc'), '');
  assert.equal(ownTitle(' phd student ', 'phd'), '');
  assert.equal(ownTitle('Principal Investigator', 'pi'), '');
  assert.equal(ownTitle('Research Programmer', 'staff'), 'Research Programmer');
  assert.equal(ownTitle('Postdoc', 'phd'), 'Postdoc');
  assert.equal(ownTitle('', 'phd'), '');
  assert.equal(ownTitle('Wizard', 'no-such-position'), 'Wizard');
});

test('a position has one list and one name everywhere', () => {
  const member = [...MEMBER_GROUPS].sort();
  const withPi = [...member, 'pi'].sort();
  const quoted = (text) => [...text.matchAll(/['"]([a-z]+)['"]/g)].map((m) => m[1]);

  // The form's options: the member's positions, named as the Team page names them.
  assert.deepEqual(GROUPS.map(([value]) => value), [...MEMBER_GROUPS]);
  for (const [value, label] of GROUPS) assert.equal(label, GROUP_LABEL[value]);
  assert.equal(groupOptions('pi')[0][1], GROUP_LABEL.pi);

  // The records module repeats the list, to stay free of imports.
  assert.deepEqual([...PORTAL_GROUPS].sort(), withPi);

  // The security rules: `d.group in [...]`, and `pi` named beside it.
  const rules = source('firebase/firestore.rules');
  const inRules = /d\.group in \[([^\]]+)\]/.exec(rules);
  assert.ok(inRules, 'firestore.rules has no "d.group in [...]"');
  assert.deepEqual(quoted(inRules[1]).sort(), member);
  assert.match(rules, /piAllowed && d\.group == 'pi'/);

  // The sync script.
  const inSync = /^GROUPS = \(([^)]+)\)/m.exec(source('scripts/members_sync.py'));
  assert.ok(inSync, 'members_sync.py has no GROUPS tuple');
  assert.deepEqual(quoted(inSync[1]).sort(), withPi);

  // The schema of the team files: the same, plus `grad` for a hand-written entry.
  const inSchema = /TEAM_GROUPS = \[([^\]]+)\]/.exec(source('src/content.config.ts'));
  assert.ok(inSchema, 'content.config.ts has no TEAM_GROUPS');
  assert.deepEqual(quoted(inSchema[1]).sort(), [...withPi, 'grad'].sort());
  assert.deepEqual(Object.keys(GROUP_LABEL).sort(), [...withPi, 'grad'].sort());
});

test('the member\'s form has a control for every field the script reads and writes', () => {
  // writeForm() of src/members/main.ts sets `.value` on each of them: a missing one throws there
  // and leaves the page on "Loading", while the build and every other test stay green.
  const html = source('dist/members/index.html');
  const start = html.indexOf('id="m-form"');
  assert.ok(start >= 0, '/members has no #m-form');
  const form = html.slice(start, html.indexOf('</form>', start));
  for (const key of FIELD_KEYS) {
    const controls = form.match(new RegExp(`<(?:input|select|textarea)\\b[^>]*\\sname="${key}"`, 'g')) ?? [];
    assert.equal(controls.length, 1, `#m-form has ${controls.length} controls named "${key}"`);
  }
  for (const key of LEGACY_KEYS) {
    assert.ok(!new RegExp(`\\sname="${key}"`).test(form), `#m-form still asks for "${key}"`);
  }
  // The two boxes the script shows and hides by position, and the counters it fills.
  for (const id of ['m-role-box', 'm-year-box', 'm-group']) assert.ok(form.includes(`id="${id}"`), `#m-form has no #${id}`);
  for (const [, key] of form.matchAll(/data-count-for="([^"]+)"/g)) assert.ok(key in MAX, `a counter for "${key}", which has no limit`);
});
