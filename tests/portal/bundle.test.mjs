// Run after `pnpm build`: node tests/portal/bundle.test.mjs
// 1. The Firebase SDK is only reachable from the /members page, never from another page.
// 2. /members is noindex and is connected: it does not say "not configured".
// 3. The emulator branch is dead code in a normal build.
// 4. /members/handwritten.json lists the entries still written by hand, for the admin tab to adopt,
//    and every photo it names is in the build with the bytes of its source file.
// 5. src/data/firebase-config.json holds the four public values of the web app and nothing else,
//    and only /members loads them.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
const astroDir = path.join(dist, '_astro');

// Strings that only the Firebase SDK contains.
const SDK_MARKERS = ['firestore.googleapis.com', 'identitytoolkit.googleapis.com', 'FirebaseError'];

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );

const html = (rel) => readFileSync(path.join(dist, rel), 'utf8');
const jsFiles = existsSync(astroDir) ? walk(astroDir).filter((f) => f.endsWith('.js')) : [];
const text = new Map(jsFiles.map((f) => [f, readFileSync(f, 'utf8')]));

/** Every JS file reachable from a page: its module scripts, then their static and dynamic imports. */
function reachable(page) {
  const seen = new Set();
  const queue = [...html(page).matchAll(/(?:src|href)="(\/_astro\/[^"]+\.js)"/g)].map((m) => path.join(dist, m[1]));
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f) || !text.has(f)) continue;
    seen.add(f);
    for (const m of text.get(f).matchAll(/(?:from|import)\s*\(?\s*["'](\.\/[^"']+\.js)["']/g)) {
      queue.push(path.join(path.dirname(f), m[1]));
    }
  }
  return seen;
}

const pages = walk(dist).filter((f) => f.endsWith('.html')).map((f) => path.relative(dist, f));
const sdkFiles = jsFiles.filter((f) => SDK_MARKERS.some((m) => text.get(f).includes(m)));

test_sdk_only_in_members: {
  assert.ok(sdkFiles.length > 0, 'the Firebase SDK is not in the build at all: /members lost its script');
  const members = reachable('members/index.html');
  for (const f of sdkFiles) {
    assert.ok(members.has(f), `${path.relative(dist, f)} contains the Firebase SDK but /members does not load it`);
  }
  for (const page of pages.filter((p) => p !== 'members/index.html')) {
    const leaked = [...reachable(page)].filter((f) => sdkFiles.includes(f));
    assert.deepEqual(leaked.map((f) => path.relative(dist, f)), [], `${page} loads the Firebase SDK`);
  }
}

test_members_page: {
  const m = html('members/index.html');
  assert.match(m, /<meta name="robots" content="noindex"\s*\/?>/, '/members is missing the noindex tag');
  assert.ok(!m.includes('The members portal is not configured yet'), '/members says it is not configured: src/data/firebase-config.json was not read');
  assert.ok(/\sid="m-loading"/.test(m), '/members has no loading note, which a connected page shows until its script has run');
  assert.ok(!m.includes('data-test-signin'), 'emulator test buttons are in a normal build');
  // Google is the only sign-in: the page asks for no password and has no sign-in form of its own.
  assert.ok(!/type="password"/.test(m) && !m.includes('m-emailform'), '/members has a password sign-in form');
  assert.match(m, /id="m-google"/, '/members lost its Google sign-in button');
  for (const p of pages.filter((p) => p !== 'members/index.html')) {
    assert.ok(!/name="robots" content="noindex"/.test(html(p)), `${p} is noindex`);
  }
}

test_emulator_dead: {
  for (const f of jsFiles) {
    for (const needle of ['demo-members', 'demo-api-key', 'test-member', '127.0.0.1']) {
      assert.ok(!text.get(f).includes(needle), `${path.relative(dist, f)} contains emulator code (${needle})`);
    }
  }
}

test_handwritten_list: {
  const list = JSON.parse(readFileSync(path.join(dist, 'members/handwritten.json'), 'utf8'));
  const synced = JSON.parse(readFileSync(path.join(dist, 'members/synced.json'), 'utf8'));
  assert.ok(Array.isArray(list), '/members/handwritten.json is not a list');
  const slugs = new Set();
  let photos = 0;
  for (const h of list) {
    assert.match(h.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, `handwritten.json: bad slug ${JSON.stringify(h.slug)}`);
    assert.ok(typeof h.name === 'string' && h.name.trim(), `handwritten.json: ${h.slug} has no name`);
    assert.match(String(h.group), /^[a-z]+$/, `handwritten.json: ${h.slug} has no position`);
    // A job title is there only for a person who has one of their own.
    assert.ok(!('role' in h) || (typeof h.role === 'string' && h.role.trim() !== ''), `handwritten.json: ${h.slug} has an empty or wrong role`);
    for (const gone of ['alumni', 'website', 'linkedin', 'yearLeft', 'currentPosition']) {
      assert.ok(!(gone in h), `handwritten.json: ${h.slug} carries ${gone}, which left the card`);
    }
    assert.ok(!('uid' in h), `handwritten.json: ${h.slug} is a synced entry`);
    assert.ok(!slugs.has(h.slug), `handwritten.json: ${h.slug} is listed twice`);
    slugs.add(h.slug);
    assert.ok(!('hasPhoto' in h), `handwritten.json: ${h.slug} carries hasPhoto; the photo is named by its address`);
    // The admin tab hands the bytes at this address to the database and the sync writes them
    // back as src/assets/team/<slug>.jpg: any difference would change the photo file.
    const source = fileURLToPath(new URL(`../../src/assets/team/${h.slug}.jpg`, import.meta.url));
    if (h.photo === undefined) {
      assert.ok(!existsSync(source), `handwritten.json: ${h.slug} has a photo file but names no photo`);
    } else {
      assert.match(h.photo, /^\/_astro\/[^/?#]+\.jpg$/, `handwritten.json: ${h.slug} names a photo outside the build: ${h.photo}`);
      const built = path.join(dist, h.photo);
      assert.ok(existsSync(built), `handwritten.json: ${h.photo} is not in the build`);
      assert.ok(readFileSync(built).equals(readFileSync(source)), `handwritten.json: ${h.photo} does not have the bytes of src/assets/team/${h.slug}.jpg`);
      photos += 1;
    }
  }
  assert.ok(list.length === 0 || photos > 0, 'handwritten.json names no photo at all');
  // Every person on the Team page is either hand-written or synced, never both and never neither.
  // A person there, a current member or a former one, is a card with `data-person`.
  const people = (html('team/index.html').match(/<[a-z0-9]+\b[^>]*\sdata-person(?=[\s=>])/g) ?? []).length;
  assert.ok(people > 0, 'the Team page marks no person with data-person');
  assert.equal(list.length + Object.keys(synced).length, people, 'handwritten.json and synced.json do not add up to the Team page');
}

test_config: {
  // The web app's config is public by design. A service account file, or anything else, is not:
  // the file may hold these four values and nothing more.
  const config = JSON.parse(readFileSync(new URL('../../src/data/firebase-config.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(config).sort(), ['apiKey', 'appId', 'authDomain', 'projectId'], 'firebase-config.json: other keys than the four public ones');
  for (const [key, value] of Object.entries(config)) {
    assert.ok(typeof value === 'string' && value !== '' && value === value.trim(), `firebase-config.json: ${key} is not a plain, non-empty string`);
  }
  assert.match(config.projectId, /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, 'firebase-config.json: projectId is not a project id');
  assert.equal(config.authDomain, `${config.projectId}.firebaseapp.com`, 'firebase-config.json: authDomain is not the domain of that project');
  // It travels with the portal's script only.
  const holders = jsFiles.filter((f) => text.get(f).includes(config.apiKey));
  assert.ok(holders.length > 0, 'the config is in no script of the build: /members cannot connect');
  const members = reachable('members/index.html');
  for (const f of holders) {
    assert.ok(members.has(f), `${path.relative(dist, f)} holds the config but /members does not load it`);
  }
  for (const page of pages.filter((p) => p !== 'members/index.html')) {
    const leaked = [...reachable(page)].filter((f) => holders.includes(f));
    assert.deepEqual(leaked.map((f) => path.relative(dist, f)), [], `${page} loads the portal's config`);
  }
}

console.log(`portal bundle ok: SDK in ${sdkFiles.length} file(s), all reachable only from /members`);
