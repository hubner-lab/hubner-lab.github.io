// node tests/team/model.test.mjs  (Node 24 strips the TypeScript types itself)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildTeam, GROUP_LABEL, titleOf, yearsLabel } from '../../src/lib/team.ts';

const e = (id, data, body = '') => ({
  id, body, collection: 'team',
  data: { name: id, group: 'phd', interests: [], ...data },
});
const ids = (list) => list.map((p) => p.id);

test('no PI: no crash, empty pis', () => {
  const t = buildTeam([e('a', {}), e('b', { group: 'msc' })]);
  assert.deepEqual(t.pis, []);
  assert.deepEqual(ids(t.current), ['a', 'b']);
});

test('several PIs, by pinned order then name; a PI is never among the others', () => {
  const t = buildTeam([
    e('p2', { group: 'pi', order: 2 }), e('p1', { group: 'pi', order: 1 }), e('p0', { group: 'pi' }),
    e('former', { group: 'alumni' }),
  ]);
  assert.deepEqual(ids(t.pis), ['p1', 'p2', 'p0']);
  assert.deepEqual(ids(t.alumni), ['former']);
  assert.deepEqual(t.current, []);
});

test('current: position rank, grad ties with phd, pinned order before unpinned, yearJoined, name', () => {
  const t = buildTeam([
    e('visitor', { group: 'visitor', order: 1 }),
    e('undergrad', { group: 'undergrad' }),
    e('staff', { group: 'staff' }),
    e('msc', { group: 'msc' }),
    e('phd-unpinned-late', { group: 'phd', yearJoined: 2024 }),
    e('phd-unpinned-early', { group: 'phd', yearJoined: 2021 }),
    e('grad-pinned', { group: 'grad', order: 9 }),
    e('phd-pinned', { group: 'phd', order: 2 }),
    e('phd-b', { group: 'phd' }),
    e('phd-a', { group: 'phd' }),
    e('postdoc', { group: 'postdoc' }),
    e('gone', { group: 'alumni', order: 0 }),
  ]);
  assert.deepEqual(ids(t.current), [
    'postdoc', 'phd-pinned', 'grad-pinned', 'phd-unpinned-early', 'phd-unpinned-late', 'phd-a', 'phd-b',
    'msc', 'staff', 'undergrad', 'visitor',
  ]);
  assert.deepEqual(ids(t.alumni), ['gone'], 'a former member is not among the current members, pinned or not');
});

test('alumni: the position decides, pinned people first, then by name; the year joined plays no part', () => {
  const t = buildTeam([
    e('zoe', { group: 'alumni' }), e('adam', { group: 'alumni', yearJoined: 2024 }),
    e('pinned-5', { group: 'alumni', order: 5 }), e('pinned-4', { group: 'alumni', order: 4 }),
    e('mia', { group: 'alumni', yearJoined: 2010 }),
    e('still-here', { group: 'msc' }),
  ]);
  assert.deepEqual(ids(t.alumni), ['pinned-4', 'pinned-5', 'adam', 'mia', 'zoe']);
  assert.deepEqual(ids(t.current), ['still-here']);
});

test('bio is data.bio when present, else the Markdown body', () => {
  const t = buildTeam([
    e('a', { bio: 'from frontmatter' }, 'body text'),
    e('b', {}, '\n  body only \n'), e('c', {}, ''),
  ]);
  const by = Object.fromEntries(t.current.map((p) => [p.id, p.bio]));
  assert.equal(by.a, 'from frontmatter');
  assert.equal(by.b, 'body only');
  assert.equal(by.c, undefined);
});

test('labels: every position of the schema has one, and they read as the card prints them', () => {
  assert.deepEqual(GROUP_LABEL, {
    pi: 'Principal Investigator',
    postdoc: 'Postdoc',
    phd: 'PhD Student',
    grad: 'Graduate Student',
    msc: 'MSc Student',
    undergrad: 'Undergraduate Student',
    staff: 'Staff',
    visitor: 'Visitor',
    alumni: 'Alumni',
  });
  // the same positions as the schema of the team files, no more and no fewer
  const config = readFileSync(fileURLToPath(new URL('../../src/content.config.ts', import.meta.url)), 'utf8');
  const list = /TEAM_GROUPS = \[([^\]]*)\]/.exec(config);
  assert.ok(list, 'TEAM_GROUPS is not in src/content.config.ts');
  const groups = [...list[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual(groups.toSorted(), Object.keys(GROUP_LABEL).toSorted());
});

test('titleOf: a job title of the person\'s own, else the name of the position', () => {
  assert.equal(titleOf({ group: 'phd' }), 'PhD Student');
  assert.equal(titleOf({ group: 'staff', role: 'Research Programmer' }), 'Research Programmer');
  assert.equal(titleOf({ group: 'staff', role: '   ' }), 'Staff', 'a title of spaces is no title');
  assert.equal(titleOf({ group: 'staff', role: ' Lab Manager ' }), 'Lab Manager');
  assert.equal(titleOf({ group: 'alumni' }), 'Alumni');
  assert.equal(titleOf({ group: 'alumni', role: 'Former MSc student' }), 'Former MSc student');
  assert.equal(titleOf({ group: 'pi' }), 'Principal Investigator');
  assert.equal(titleOf({ group: 'grad' }), 'Graduate Student');
  assert.equal(titleOf({}), '', 'no position chosen yet');
  assert.equal(titleOf({ group: '' }), '');
  assert.equal(titleOf({ group: 'toString' }), '', 'only a position of the list has a label');
  assert.equal(titleOf({ role: 'Guest' }), 'Guest');
});

test('yearsLabel: "Since" for a member of the lab, nothing for a former member', () => {
  assert.equal(yearsLabel({ group: 'phd', yearJoined: 2023 }), 'Since 2023');
  assert.equal(yearsLabel({ yearJoined: 2023 }), 'Since 2023');
  assert.equal(yearsLabel({ group: 'phd' }), '');
  assert.equal(yearsLabel({}), '');
  assert.equal(yearsLabel({ group: 'alumni', yearJoined: 2019 }), '');
  assert.equal(yearsLabel({ group: 'alumni' }), '');
});
