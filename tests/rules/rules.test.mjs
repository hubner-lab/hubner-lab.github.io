import { test, before, after, beforeEach, describe } from 'node:test';
import {
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, deleteField, serverTimestamp, Timestamp, writeBatch,
} from 'firebase/firestore';
import {
  makeEnv, memberCtx, adminCtx, anonCtx, seedAccess, seed, ADMIN_EMAIL,
  content, memberCard, pendingCard, adminCard, publishedDoc, photoDoc, bigBytes,
  LEGACY_KEYS, legacyFields, oldContent,
  newsContent, newsDraft, newsLive, newsPublished, NEWS_SLUG, org, factsDoc, question, textsDoc, decision, HEX20,
} from './helpers.mjs';

let env;
before(async () => { env = await makeEnv(); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seedAccess(env);
});

// Seeds, with rules disabled, a stored (server-shaped) card and published copy.
const stored = (over = {}) => ({
  ...content(),
  status: 'draft',
  updatedAt: Timestamp.now(),
  accountEmail: 'alice@example.org',
  emailVerified: true,
  provider: 'google.com',
  ...over,
});
const storedPublished = (over = {}) => ({
  ...content(),
  v: 1, slug: 'alice-example', rev: '9f2c4a1b7d3e5f60', order: 3,
  publishedAt: Timestamp.now(),
  ...over,
});
const storedPhoto = () => ({
  data: bigBytes(5000), rev: '0123456789abcdef', w: 640, h: 640, updatedAt: Timestamp.now(),
});

describe('signed out', () => {
  test('reads and lists published', async () => {
    await seed(env, 'published/alice', storedPublished());
    const db = anonCtx(env);
    await assertSucceeds(getDoc(doc(db, 'published/alice')));
    await assertSucceeds(getDocs(collection(db, 'published')));
  });
  test('gets but cannot list published_photos', async () => {
    await seed(env, 'published_photos/alice', storedPhoto());
    const db = anonCtx(env);
    await assertSucceeds(getDoc(doc(db, 'published_photos/alice')));
    await assertFails(getDocs(collection(db, 'published_photos')));
  });
  test('reads nothing else', async () => {
    await seed(env, 'cards/alice', stored());
    await seed(env, 'photos/alice', storedPhoto());
    const db = anonCtx(env);
    await assertFails(getDoc(doc(db, 'cards/alice')));
    await assertFails(getDocs(collection(db, 'cards')));
    await assertFails(getDoc(doc(db, 'photos/alice')));
    await assertFails(getDoc(doc(db, 'config/access')));
  });
  test('writes nothing', async () => {
    const db = anonCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard()));
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc()));
    await assertFails(setDoc(doc(db, 'photos/alice'), photoDoc()));
  });
});

describe('member: cards', () => {
  test('creates own card as draft and as pending', async () => {
    const db = memberCtx(env);
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), memberCard()));
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), pendingCard(), { merge: true }));
  });
  test('updates own card with updateDoc and merge', async () => {
    await seed(env, 'cards/alice', stored());
    const db = memberCtx(env);
    await assertSucceeds(updateDoc(doc(db, 'cards/alice'), {
      bio: 'New bio.', status: 'pending', updatedAt: serverTimestamp(), submittedAt: serverTimestamp(),
      accountEmail: 'alice@example.org', emailVerified: true, provider: 'google.com',
    }));
  });
  test('reads own card, not another member\'s', async () => {
    await seed(env, 'cards/alice', stored());
    await seed(env, 'cards/bob', stored({ accountEmail: 'bob@example.org' }));
    const db = memberCtx(env);
    await assertSucceeds(getDoc(doc(db, 'cards/alice')));
    await assertFails(getDoc(doc(db, 'cards/bob')));
    await assertFails(getDocs(collection(db, 'cards')));
  });
  test('cannot write approved or changes_requested', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ status: 'approved' })));
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ status: 'changes_requested' })));
    await seed(env, 'cards/alice', stored());
    await assertFails(updateDoc(doc(db, 'cards/alice'), {
      status: 'approved', updatedAt: serverTimestamp(),
      accountEmail: 'alice@example.org', emailVerified: true, provider: 'google.com',
    }));
  });
  test('cannot write an admin key', async () => {
    const db = memberCtx(env);
    for (const k of [{ order: 1 }, { slug: 'alice' }, { adminNote: 'x' }, { reviewedAt: serverTimestamp() }]) {
      await assertFails(setDoc(doc(db, 'cards/alice'), memberCard(k)));
    }
    await seed(env, 'cards/alice', stored());
    await assertFails(updateDoc(doc(db, 'cards/alice'), {
      order: 1, updatedAt: serverTimestamp(),
      accountEmail: 'alice@example.org', emailVerified: true, provider: 'google.com',
    }));
  });
  test('cannot change an existing admin key via merge', async () => {
    await seed(env, 'cards/alice', stored({ order: 3, slug: 'alice-example', status: 'approved' }));
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ order: 1 }), { merge: true }));
    // a merge that leaves admin keys untouched is fine
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), memberCard({ bio: 'edit' }), { merge: true }));
  });
  test('cannot become pi, may keep pi', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ group: 'pi' })));
    await seed(env, 'cards/alice', stored());
    await assertFails(updateDoc(doc(db, 'cards/alice'), {
      group: 'pi', updatedAt: serverTimestamp(),
      accountEmail: 'alice@example.org', emailVerified: true, provider: 'google.com',
    }));
    await seed(env, 'cards/alice', stored({ group: 'pi', status: 'approved', order: 1, slug: 'alice' }));
    await assertSucceeds(updateDoc(doc(db, 'cards/alice'), {
      bio: 'still pi', status: 'draft', updatedAt: serverTimestamp(),
      accountEmail: 'alice@example.org', emailVerified: true, provider: 'google.com',
    }));
  });
  test('cannot write another member\'s card or photo', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'cards/bob'), memberCard()));
    await assertFails(setDoc(doc(db, 'photos/bob'), photoDoc()));
    await seed(env, 'cards/bob', stored({ accountEmail: 'bob@example.org' }));
    await assertFails(updateDoc(doc(db, 'cards/bob'), {
      bio: 'hijack', updatedAt: serverTimestamp(),
      accountEmail: 'alice@example.org', emailVerified: true, provider: 'google.com',
    }));
    await assertFails(deleteDoc(doc(db, 'cards/bob')));
  });
  test('the token mirrors must match the token', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ accountEmail: 'other@example.org' })));
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ emailVerified: false })));
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ provider: 'password' })));
  });
  test('updatedAt must be the server time; pending needs submittedAt', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ updatedAt: Timestamp.fromDate(new Date('2020-01-01')) })));
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ status: 'pending' })));
  });
  test('cannot read config/access', async () => {
    const db = memberCtx(env);
    await assertFails(getDoc(doc(db, 'config/access')));
  });
  test('deletes own card only while it has no published copy', async () => {
    await seed(env, 'cards/alice', stored());
    const db = memberCtx(env);
    await assertSucceeds(deleteDoc(doc(db, 'cards/alice')));
    await seed(env, 'cards/alice', stored());
    await seed(env, 'published/alice', storedPublished());
    await assertFails(deleteDoc(doc(db, 'cards/alice')));
  });
});

describe('member: published and photos', () => {
  test('cannot write published or published_photos', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc()));
    await assertFails(setDoc(doc(db, 'published_photos/alice'), photoDoc()));
  });
  test('can delete own published copy and photo, not another\'s', async () => {
    await seed(env, 'published/alice', storedPublished());
    await seed(env, 'published_photos/alice', storedPhoto());
    await seed(env, 'published/bob', storedPublished({ slug: 'bob' }));
    const db = memberCtx(env);
    await assertSucceeds(deleteDoc(doc(db, 'published/alice')));
    await assertSucceeds(deleteDoc(doc(db, 'published_photos/alice')));
    await assertFails(deleteDoc(doc(db, 'published/bob')));
  });
  test('writes and reads own working photo', async () => {
    const db = memberCtx(env);
    await assertSucceeds(setDoc(doc(db, 'photos/alice'), photoDoc()));
    await assertSucceeds(getDoc(doc(db, 'photos/alice')));
    await assertSucceeds(deleteDoc(doc(db, 'photos/alice')));
  });
  test('cannot read another member\'s working photo', async () => {
    await seed(env, 'photos/bob', storedPhoto());
    await assertFails(getDoc(doc(memberCtx(env), 'photos/bob')));
  });
});

describe('field limits', () => {
  const refused = async (label, over) => {
    await assertFails(setDoc(doc(memberCtx(env), 'cards/alice'), memberCard(over)), label);
  };
  test('over-long fields are refused', async () => {
    await refused('name', { name: 'x'.repeat(81) });
    await refused('role', { role: 'x'.repeat(81) });
    await refused('bio', { bio: 'x'.repeat(601) });
    await refused('interests', { interests: 'x'.repeat(201) });
    await refused('email', { email: 'a'.repeat(120) + '@example.org' });
    await refused('github', { github: 'a'.repeat(40) });
  });
  test('limit-sized fields are accepted', async () => {
    const db = memberCtx(env);
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), memberCard({
      name: 'x'.repeat(80), role: 'x'.repeat(80), bio: 'x'.repeat(600),
      interests: 'x'.repeat(200),
    })));
  });
  test('an empty name is refused; an empty job title is the usual card', async () => {
    await refused('name', { name: '' });
    const db = memberCtx(env);
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), memberCard({ role: '' })));
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), memberCard({ role: 'Research Programmer', group: 'staff' })));
  });
  test('Alumni is a position a member may choose', async () => {
    await assertSucceeds(setDoc(doc(memberCtx(env), 'cards/alice'), memberCard({ group: 'alumni', yearJoined: null })));
  });
  test('a field that left the card is refused on a new card', async () => {
    for (const [key, value] of Object.entries(legacyFields())) {
      await refused(key, { [key]: value });
    }
    await assertFails(setDoc(doc(memberCtx(env), 'cards/alice'), { ...memberCard(), ...legacyFields() }), 'all five');
  });
  test('a missing key is refused', async () => {
    const c = memberCard();
    delete c.bio;
    await assertFails(setDoc(doc(memberCtx(env), 'cards/alice'), c));
    const d = memberCard();
    delete d.status;
    await assertFails(setDoc(doc(memberCtx(env), 'cards/alice'), d));
  });
  test('an extra key is refused', async () => {
    await refused('extra', { isAdmin: true });
  });
  test('format checks: orcid, email, group, year, photoRev', async () => {
    await refused('orcid', { orcid: '1234' });
    await refused('email', { email: 'not-an-email' });
    await refused('group', { group: 'grad' });
    await refused('group', { group: 'wizard' });
    await refused('year low', { yearJoined: 1900 });
    await refused('year high', { yearJoined: 9999 });
    await refused('year string', { yearJoined: '2020' });
    await refused('photoRev', { photoRev: 'XYZ' });
    await refused('role', { role: 7 });
  });
  test('year may be null and empty optional strings are fine', async () => {
    await assertSucceeds(setDoc(doc(memberCtx(env), 'cards/alice'), memberCard({
      yearJoined: null, email: '', orcid: '', scholar: '', github: '', photoRev: '',
    })));
  });
  test('a photo over 256 KiB is refused, at 256 KiB accepted', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'photos/alice'), photoDoc({ data: bigBytes(262145) })));
    await assertSucceeds(setDoc(doc(db, 'photos/alice'), photoDoc({ data: bigBytes(262144) })));
  });
  test('photo shape: too small, non-square, bad rev, extra key, stale time', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'photos/alice'), photoDoc({ data: bigBytes(100) })));
    await assertFails(setDoc(doc(db, 'photos/alice'), photoDoc({ h: 500 })));
    await assertFails(setDoc(doc(db, 'photos/alice'), photoDoc({ w: 2000, h: 2000 })));
    await assertFails(setDoc(doc(db, 'photos/alice'), photoDoc({ rev: 'nope' })));
    await assertFails(setDoc(doc(db, 'photos/alice'), photoDoc({ extra: 1 })));
    await assertFails(setDoc(doc(db, 'photos/alice'), photoDoc({ updatedAt: Timestamp.now() })));
  });
});

describe('admin', () => {
  test('reads and lists everything', async () => {
    await seed(env, 'cards/alice', stored());
    await seed(env, 'photos/alice', storedPhoto());
    await seed(env, 'published/alice', storedPublished());
    await seed(env, 'published_photos/alice', storedPhoto());
    const db = adminCtx(env);
    await assertSucceeds(getDoc(doc(db, 'config/access')));
    await assertSucceeds(getDocs(collection(db, 'cards')));
    await assertSucceeds(getDoc(doc(db, 'photos/alice')));
    await assertSucceeds(getDocs(collection(db, 'published')));
    await assertSucceeds(getDocs(collection(db, 'published_photos')));
  });
  test('cannot write config/access', async () => {
    await assertFails(setDoc(doc(adminCtx(env), 'config/access'), { admins: [ADMIN_EMAIL, 'x@example.org'] }));
  });
  test('approves: writes published, published_photos, and the card', async () => {
    await seed(env, 'cards/alice', stored({ status: 'pending' }));
    const db = adminCtx(env);
    await assertSucceeds(setDoc(doc(db, 'published/alice'), publishedDoc()));
    await assertSucceeds(setDoc(doc(db, 'published_photos/alice'), photoDoc()));
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), adminCard({ status: 'approved' }), { merge: true }));
  });
  test('may set group pi and pin order', async () => {
    await seed(env, 'cards/alice', stored());
    const db = adminCtx(env);
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), adminCard({ group: 'pi', order: 1 })));
    await assertSucceeds(setDoc(doc(db, 'published/alice'), publishedDoc({ group: 'pi', order: 1 })));
  });
  test('requests changes only with a note', async () => {
    await seed(env, 'cards/alice', stored({ status: 'pending' }));
    const db = adminCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), adminCard({ status: 'changes_requested', adminNote: '' })));
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), adminCard({ status: 'changes_requested', adminNote: 'Add a photo.' })));
  });
  test('approved needs a slug; slug must be valid', async () => {
    const db = adminCtx(env);
    const noSlug = adminCard({ status: 'approved' });
    delete noSlug.slug;
    await assertFails(setDoc(doc(db, 'cards/alice'), noSlug));
    await assertFails(setDoc(doc(db, 'cards/alice'), adminCard({ status: 'approved', slug: 'Not A Slug' })));
  });
  test('publishes only a document with exactly the published keys', async () => {
    const db = adminCtx(env);
    const missing = publishedDoc();
    delete missing.rev;
    await assertFails(setDoc(doc(db, 'published/alice'), missing));
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc({ status: 'approved' })));
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc({ v: 2 })));
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc({ slug: 'Bad Slug' })));
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc({ rev: 'zz' })));
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc({ orcid: 'https://orcid.org/x' })));
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc({ publishedAt: Timestamp.now() })));
    // A copy in the shape of before the trim, with any or all of the five removed fields.
    for (const [key, value] of Object.entries(legacyFields())) {
      await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc({ [key]: value })), key);
    }
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc(legacyFields())));
    await assertSucceeds(setDoc(doc(db, 'published/alice'), publishedDoc()));
    await assertSucceeds(setDoc(doc(db, 'published/alice'), publishedDoc({ group: 'alumni', yearJoined: null })));
    await assertSucceeds(setDoc(doc(db, 'published/alice'), publishedDoc({ role: 'Research Programmer', group: 'staff' })));
  });
  test('unpublishes: deletes published, published_photos and the card', async () => {
    await seed(env, 'published/alice', storedPublished());
    await seed(env, 'published_photos/alice', storedPhoto());
    await seed(env, 'cards/alice', stored());
    const db = adminCtx(env);
    await assertSucceeds(deleteDoc(doc(db, 'published/alice')));
    await assertSucceeds(deleteDoc(doc(db, 'published_photos/alice')));
    await assertSucceeds(deleteDoc(doc(db, 'cards/alice')));
  });
  test('may delete a card that has a published copy', async () => {
    await seed(env, 'cards/alice', stored());
    await seed(env, 'published/alice', storedPublished());
    await assertSucceeds(deleteDoc(doc(adminCtx(env), 'cards/alice')));
  });
});

describe('who counts as an admin', () => {
  test('a listed address that is unverified is not an admin', async () => {
    const db = adminCtx(env, { email_verified: false });
    await assertFails(getDoc(doc(db, 'config/access')));
    await assertFails(getDocs(collection(db, 'cards')));
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc()));
  });
  test('a verified address in another letter case is not listed in lowercase', async () => {
    await seedAccess(env, ['Boss@Example.org']);        // mixed case entry never matches a lowercased token email
    await assertFails(getDoc(doc(adminCtx(env), 'config/access')));
  });
  test('a verified address differing in case from a lowercase entry IS an admin', async () => {
    // The rules lowercase the token address, so a lowercase list entry matches any casing of the sign-in address.
    const db = memberCtx(env, 'admin1', 'BOSS@Example.org');
    await assertSucceeds(getDoc(doc(db, 'config/access')));
  });
  test('an address not in the list is not an admin', async () => {
    const db = memberCtx(env, 'eve', 'eve@example.org');
    await assertFails(getDoc(doc(db, 'config/access')));
    await assertFails(getDocs(collection(db, 'cards')));
    await assertFails(setDoc(doc(db, 'published/eve'), publishedDoc()));
  });
  test('a missing config/access denies instead of erroring into access', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await deleteDoc(doc(ctx.firestore(), 'config/access')); });
    const db = adminCtx(env);
    await assertFails(getDoc(doc(db, 'config/access')));
    await assertFails(getDocs(collection(db, 'cards')));
    await assertFails(setDoc(doc(db, 'published/alice'), publishedDoc()));
    // public data is still readable, a member can still write their own card
    await assertSucceeds(getDocs(collection(db, 'published')));
    await assertSucceeds(setDoc(doc(db, 'cards/admin1'), memberCard({}, ADMIN_EMAIL)));
  });
  test('a config/access without an admins field denies', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'config/access'), { other: 1 }); });
    await assertFails(getDoc(doc(adminCtx(env), 'config/access')));
  });
  test('an empty admins list denies', async () => {
    await seedAccess(env, []);
    await assertFails(getDoc(doc(adminCtx(env), 'config/access')));
  });
  test('a token without an email is not an admin', async () => {
    const db = env.authenticatedContext('anon1', { email_verified: true }).firestore();
    await assertFails(getDoc(doc(db, 'config/access')));
  });
});

describe('batched writes (the shape of Phase 4: approve and unpublish)', () => {
  // Every write in a batch calls isAdmin(), which reads config/access: this proves the
  // per-request document-access budget holds for the exact batches the admin flow sends.
  test('admin approves in one batch: published + published_photos + card', async () => {
    await seed(env, 'cards/alice', stored({ status: 'pending' }));
    const db = adminCtx(env);
    const b = writeBatch(db);
    b.set(doc(db, 'published/alice'), publishedDoc());
    b.set(doc(db, 'published_photos/alice'), photoDoc());
    b.set(doc(db, 'cards/alice'), adminCard({ status: 'approved' }), { merge: true });
    await assertSucceeds(b.commit());
  });
  test('admin unpublishes in one batch: delete both published docs, card back to draft', async () => {
    await seed(env, 'cards/alice', stored({ status: 'approved', slug: 'alice-example', order: 3 }));
    await seed(env, 'published/alice', storedPublished());
    await seed(env, 'published_photos/alice', storedPhoto());
    const db = adminCtx(env);
    const b = writeBatch(db);
    b.delete(doc(db, 'published/alice'));
    b.delete(doc(db, 'published_photos/alice'));
    b.set(doc(db, 'cards/alice'), adminCard({ status: 'draft' }), { merge: true });
    await assertSucceeds(b.commit());
  });
  test('the same approve batch from a member is refused', async () => {
    await seed(env, 'cards/alice', stored({ status: 'pending' }));
    const db = memberCtx(env);
    const b = writeBatch(db);
    b.set(doc(db, 'published/alice'), publishedDoc());
    b.set(doc(db, 'published_photos/alice'), photoDoc());
    b.set(doc(db, 'cards/alice'), adminCard({ status: 'approved' }), { merge: true });
    await assertFails(b.commit());
  });
  test('one bad write refuses the whole approve batch', async () => {
    await seed(env, 'cards/alice', stored({ status: 'pending' }));
    const db = adminCtx(env);
    const b = writeBatch(db);
    b.set(doc(db, 'published/alice'), publishedDoc());
    b.set(doc(db, 'published_photos/alice'), photoDoc({ data: bigBytes(262145) }));
    await assertFails(b.commit());
    await assertFails(getDoc(doc(anonCtx(env), 'cards/alice')));
    await env.withSecurityRulesDisabled(async (ctx) => {
      const snap = await getDoc(doc(ctx.firestore(), 'published/alice'));
      if (snap.exists()) throw new Error('published/alice was written by a refused batch');
    });
  });
});

// A record an admin keeps for a person without an account (src/members/managed.ts): a normal card
// under the id `rec-<slug>` with `provider: 'admin'`. The rules need no clause of their own for it;
// these tests pin that the existing ones give exactly this behaviour.
describe('records without an account (kept by an admin)', () => {
  const REC = 'rec-jane-doe';
  const managedCard = (over = {}) => ({
    ...content({ name: 'Jane Doe', group: 'alumni', email: '', yearJoined: null }),
    status: 'draft',
    updatedAt: serverTimestamp(),
    accountEmail: '',
    emailVerified: false,
    provider: 'admin',
    slug: 'jane-doe',
    adminNote: '',
    ...over,
  });
  const storedManaged = (over = {}) => ({ ...managedCard(), updatedAt: Timestamp.now(), ...over });
  const publishedManaged = (over = {}) => publishedDoc({
    name: 'Jane Doe', group: 'alumni', email: '', yearJoined: null,
    slug: 'jane-doe', order: null, ...over,
  });

  test('an admin creates the record, adds a photo and publishes it from draft', async () => {
    const db = adminCtx(env);
    await assertSucceeds(setDoc(doc(db, `cards/${REC}`), managedCard()));
    await assertSucceeds(setDoc(doc(db, `photos/${REC}`), photoDoc()));
    await assertSucceeds(setDoc(doc(db, `cards/${REC}`), { photoRev: '0123456789abcdef', updatedAt: serverTimestamp() }, { merge: true }));
    const b = writeBatch(db);
    b.set(doc(db, `published_photos/${REC}`), photoDoc());
    b.set(doc(db, `published/${REC}`), publishedManaged({ photoRev: '0123456789abcdef' }));
    b.set(doc(db, `cards/${REC}`), { status: 'approved', slug: 'jane-doe', adminNote: '', reviewedAt: serverTimestamp() }, { merge: true });
    await assertSucceeds(b.commit());
  });
  // "Move all into records": a hand-written entry becomes a published record in one write of four
  // documents. The card is created already approved; nothing of it exists when the write is refused.
  const importBatch = (db, over = {}) => {
    const b = writeBatch(db);
    b.set(doc(db, `cards/${REC}`), managedCard({ status: 'approved', reviewedAt: serverTimestamp(), photoRev: '0123456789abcdef', order: 7, ...over }));
    b.set(doc(db, `photos/${REC}`), photoDoc());
    b.set(doc(db, `published_photos/${REC}`), photoDoc());
    b.set(doc(db, `published/${REC}`), publishedManaged({ photoRev: '0123456789abcdef', order: 7 }));
    return b;
  };
  test('an admin imports a person in one batch: approved card, photo, published copy and photo', async () => {
    await assertSucceeds(importBatch(adminCtx(env)).commit());
    const db = anonCtx(env);
    await assertSucceeds(getDoc(doc(db, `published/${REC}`)));
    await assertSucceeds(getDoc(doc(db, `published_photos/${REC}`)));
  });
  test('an import without a photo and without a pinned order is accepted too', async () => {
    const db = adminCtx(env);
    const b = writeBatch(db);
    b.set(doc(db, `cards/${REC}`), managedCard({ status: 'approved', reviewedAt: serverTimestamp() }));
    b.set(doc(db, `published/${REC}`), publishedManaged());
    await assertSucceeds(b.commit());
  });
  test('one bad document refuses the whole import: nothing of the person is written', async () => {
    const db = adminCtx(env);
    await assertFails(importBatch(db, { group: 'grad' }).commit());          // a position the portal does not offer
    const noSlug = writeBatch(db);                                              // an approved card needs its slug
    const card = managedCard({ status: 'approved', reviewedAt: serverTimestamp() });
    delete card.slug;
    noSlug.set(doc(db, `cards/${REC}`), card);
    noSlug.set(doc(db, `published/${REC}`), publishedManaged());
    await assertFails(noSlug.commit());
    for (const path of ['cards', 'photos', 'published', 'published_photos']) {
      const snap = await getDoc(doc(db, `${path}/${REC}`));
      if (snap.exists()) throw new Error(`${path}/${REC} exists after a refused import`);
    }
  });
  test('the same import from a member is refused', async () => {
    await assertFails(importBatch(memberCtx(env)).commit());
  });
  test('an admin may keep the principal investigator and pin the order', async () => {
    const db = adminCtx(env);
    await assertSucceeds(setDoc(doc(db, 'cards/rec-the-pi'), managedCard({ group: 'pi', slug: 'the-pi', order: 1 })));
  });
  test('the record must still be a valid card', async () => {
    const db = adminCtx(env);
    await assertFails(setDoc(doc(db, `cards/${REC}`), managedCard({ group: 'grad' })));
    await assertFails(setDoc(doc(db, `cards/${REC}`), managedCard({ name: '' })));
    await assertFails(setDoc(doc(db, `cards/${REC}`), managedCard({ slug: 'Not A Slug' })));
    await assertFails(setDoc(doc(db, `cards/${REC}`), managedCard({ managed: true })));
    const noProvider = managedCard();
    delete noProvider.provider;
    await assertFails(setDoc(doc(db, `cards/${REC}`), noProvider));
  });
  test('a member can neither read, create, change nor delete the record or its photo', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, `cards/${REC}`), managedCard()));
    await assertFails(setDoc(doc(db, `cards/${REC}`), memberCard()));
    await seed(env, `cards/${REC}`, storedManaged());
    await seed(env, `photos/${REC}`, storedPhoto());
    await assertFails(getDoc(doc(db, `cards/${REC}`)));
    await assertFails(getDoc(doc(db, `photos/${REC}`)));
    await assertFails(setDoc(doc(db, `cards/${REC}`), { name: 'Mallory', updatedAt: serverTimestamp() }, { merge: true }));
    await assertFails(setDoc(doc(db, `photos/${REC}`), photoDoc()));
    await assertFails(deleteDoc(doc(db, `cards/${REC}`)));
    await assertFails(deleteDoc(doc(db, `photos/${REC}`)));
  });
  test('a member cannot take the published record down or overwrite it', async () => {
    await seed(env, `published/${REC}`, { ...publishedManaged(), publishedAt: Timestamp.now() });
    await seed(env, `published_photos/${REC}`, storedPhoto());
    const db = memberCtx(env);
    await assertFails(deleteDoc(doc(db, `published/${REC}`)));
    await assertFails(deleteDoc(doc(db, `published_photos/${REC}`)));
    await assertFails(setDoc(doc(db, `published/${REC}`), publishedManaged()));
  });
  test('a member cannot give their own card the marker of a kept record', async () => {
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ provider: 'admin' })));
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard({ accountEmail: '' })));
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), memberCard()));
    await assertFails(setDoc(doc(db, 'cards/alice'), { provider: 'admin', updatedAt: serverTimestamp() }, { merge: true }));
  });
  test('signed out reads the published copy and nothing of the working copy', async () => {
    await seed(env, `cards/${REC}`, storedManaged());
    await seed(env, `photos/${REC}`, storedPhoto());
    await seed(env, `published/${REC}`, { ...publishedManaged(), publishedAt: Timestamp.now() });
    await seed(env, `published_photos/${REC}`, storedPhoto());
    const db = anonCtx(env);
    await assertSucceeds(getDoc(doc(db, `published/${REC}`)));
    await assertSucceeds(getDoc(doc(db, `published_photos/${REC}`)));
    await assertFails(getDoc(doc(db, `cards/${REC}`)));
    await assertFails(getDoc(doc(db, `photos/${REC}`)));
  });

  // approve() with `replace`: the person signed in, so their own card takes the record's place.
  const OLD = 'rec-alice-example';
  const seedReplaceable = async () => {
    await seed(env, `cards/${OLD}`, storedManaged({ status: 'approved', slug: 'alice-example' }));
    await seed(env, `photos/${OLD}`, storedPhoto());
    await seed(env, `published/${OLD}`, storedPublished());
    await seed(env, `published_photos/${OLD}`, storedPhoto());
    await seed(env, 'cards/alice', stored({ status: 'pending' }));
    await seed(env, 'photos/alice', storedPhoto());
  };
  const replaceBatch = (db) => {
    const b = writeBatch(db);
    b.set(doc(db, 'published_photos/alice'), photoDoc());
    b.set(doc(db, 'published/alice'), publishedDoc({ photoRev: '0123456789abcdef' }));
    b.set(doc(db, 'cards/alice'), { status: 'approved', slug: 'alice-example', adminNote: '', reviewedAt: serverTimestamp() }, { merge: true });
    for (const path of ['cards', 'photos', 'published', 'published_photos']) b.delete(doc(db, `${path}/${OLD}`));
    return b;
  };
  test('an admin replaces the record with the member\'s own card in one batch', async () => {
    await seedReplaceable();
    await assertSucceeds(replaceBatch(adminCtx(env)).commit());
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (const path of ['cards', 'photos', 'published', 'published_photos']) {
        if ((await getDoc(doc(ctx.firestore(), `${path}/${OLD}`))).exists()) throw new Error(`${path}/${OLD} survived the replacement`);
      }
      const pub = await getDoc(doc(ctx.firestore(), 'published/alice'));
      if (!pub.exists() || pub.data().slug !== 'alice-example') throw new Error('the member\'s card was not published under the record\'s slug');
    });
  });
  test('the same batch from the member is refused and changes nothing', async () => {
    await seedReplaceable();
    await assertFails(replaceBatch(memberCtx(env)).commit());
    await env.withSecurityRulesDisabled(async (ctx) => {
      if (!(await getDoc(doc(ctx.firestore(), `published/${OLD}`))).exists()) throw new Error('a refused batch deleted the record');
      if ((await getDoc(doc(ctx.firestore(), 'published/alice'))).exists()) throw new Error('a refused batch published the card');
    });
  });
});

// A card written with the form of before 2026-12 holds sixteen content fields. Nobody edits the
// database by hand: the member keeps saving such a card, and the first admin write cleans it.
describe('a card in the shape of before the trim (sixteen fields)', () => {
  const oldStored = (over = {}) => ({
    ...oldContent(),
    status: 'pending',
    updatedAt: Timestamp.now(),
    submittedAt: Timestamp.now(),
    accountEmail: 'alice@example.org',
    emailVerified: true,
    provider: 'google.com',
    ...over,
  });
  const drop = () => Object.fromEntries(LEGACY_KEYS.map((k) => [k, deleteField()]));
  const approveFields = () => ({ status: 'approved', slug: 'alice-example', adminNote: '', reviewedAt: serverTimestamp() });

  // A plain member, not an admin: an admin's right would hide what the member's rule refuses.
  test('the member saves it with the new form: the eleven fields, merged', async () => {
    await seed(env, 'cards/alice', oldStored());
    const db = memberCtx(env);
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), memberCard({ bio: 'Changed.', role: '' }), { merge: true }));
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), pendingCard({ group: 'alumni', yearJoined: null }), { merge: true }));
    await assertSucceeds(updateDoc(doc(db, 'cards/alice'), { bio: 'Again.', updatedAt: serverTimestamp() }));
  });
  test('the member takes the live card down: the card goes back to draft', async () => {
    await seed(env, 'cards/alice', oldStored({ status: 'approved', slug: 'alice-example' }));
    await seed(env, 'published/alice', storedPublished(legacyFields()));
    const db = memberCtx(env);
    const b = writeBatch(db);
    b.delete(doc(db, 'published/alice'));
    b.delete(doc(db, 'published_photos/alice'));
    b.set(doc(db, 'cards/alice'), {
      accountEmail: 'alice@example.org', emailVerified: true, provider: 'google.com', status: 'draft', updatedAt: serverTimestamp(),
    }, { merge: true });
    await assertSucceeds(b.commit());
  });
  test('the member cannot delete the removed fields: that is why the member\'s save leaves them', async () => {
    await seed(env, 'cards/alice', oldStored());
    const db = memberCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), { ...memberCard(), ...drop() }, { merge: true }));
    await assertFails(setDoc(doc(db, 'cards/alice'), memberCard()), 'a plain set drops them too');
  });
  test('an admin write that leaves the removed fields is refused', async () => {
    await seed(env, 'cards/alice', oldStored());
    const db = adminCtx(env);
    await assertFails(setDoc(doc(db, 'cards/alice'), approveFields(), { merge: true }));
    await assertFails(setDoc(doc(db, 'cards/alice'), { status: 'changes_requested', adminNote: 'Add a photo.', reviewedAt: serverTimestamp() }, { merge: true }));
    await assertFails(setDoc(doc(db, 'cards/alice'), { status: 'draft', reviewedAt: serverTimestamp() }, { merge: true }));
    // Four of the five deleted is still a card with a field outside the contract.
    const four = drop();
    delete four.currentPosition;
    await assertFails(setDoc(doc(db, 'cards/alice'), { ...approveFields(), ...four }, { merge: true }));
  });
  test('the same admin writes with the five deletes are accepted', async () => {
    const db = adminCtx(env);
    await seed(env, 'cards/alice', oldStored());
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), { ...approveFields(), ...drop() }, { merge: true }));
    await seed(env, 'cards/alice', oldStored());
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), { status: 'changes_requested', adminNote: 'Add a photo.', reviewedAt: serverTimestamp(), ...drop() }, { merge: true }));
    await seed(env, 'cards/alice', oldStored());
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), { status: 'draft', reviewedAt: serverTimestamp(), ...drop() }, { merge: true }));
    await seed(env, 'cards/alice', oldStored());
    await assertSucceeds(setDoc(doc(db, 'cards/alice'), { ...content({ role: '' }), order: 2, updatedAt: serverTimestamp(), ...drop() }, { merge: true }));
  });
  test('the deletes change nothing on a card that never had the fields', async () => {
    await seed(env, 'cards/alice', stored({ status: 'pending' }));
    await assertSucceeds(setDoc(doc(adminCtx(env), 'cards/alice'), { ...approveFields(), ...drop() }, { merge: true }));
  });
  test('an admin approves it in one batch: the cleaned card and a copy of eleven fields', async () => {
    await seed(env, 'cards/alice', oldStored());
    await seed(env, 'published/alice', storedPublished(legacyFields()));   // the live copy, old shape
    const db = adminCtx(env);
    const dirty = writeBatch(db);
    dirty.set(doc(db, 'published/alice'), publishedDoc(legacyFields()));
    dirty.set(doc(db, 'cards/alice'), { ...approveFields(), ...drop() }, { merge: true });
    await assertFails(dirty.commit());
    const b = writeBatch(db);
    b.set(doc(db, 'published/alice'), publishedDoc({ role: 'PhD Student' }));
    b.delete(doc(db, 'published_photos/alice'));
    b.set(doc(db, 'cards/alice'), { ...approveFields(), ...drop() }, { merge: true });
    await assertSucceeds(b.commit());
    const after = (await getDoc(doc(db, 'cards/alice'))).data();
    for (const k of LEGACY_KEYS) if (k in after) throw new Error(`the approved card still holds ${k}`);
    const copy = (await getDoc(doc(db, 'published/alice'))).data();
    for (const k of LEGACY_KEYS) if (k in copy) throw new Error(`the published copy still holds ${k}`);
  });
});

describe('test context', () => {
  test('email_verified and firebase.sign_in_provider reach the rules', async () => {
    // provider mirror passes only if the test context really sets sign_in_provider
    const pw = env.authenticatedContext('pw', {
      email: 'pw@example.org', email_verified: false, firebase: { sign_in_provider: 'password' },
    }).firestore();
    await assertSucceeds(setDoc(doc(pw, 'cards/pw'), memberCard({ provider: 'password', emailVerified: false }, 'pw@example.org')));
    await assertFails(setDoc(doc(pw, 'cards/pw'), memberCard({ provider: 'google.com', emailVerified: false }, 'pw@example.org')));
    await assertFails(setDoc(doc(pw, 'cards/pw'), memberCard({ provider: 'password', emailVerified: true }, 'pw@example.org')));
  });
});

// ================================================================ the Site tab
// News, the shared facts, the page texts and the answers about publications: written by admins,
// read by the sync job without a sign-in.

// A published post exists only beside its working copy: both in one batch.
const publishPost = (db, id = 'n1', card = {}, twin = {}) => {
  const b = writeBatch(db);
  b.set(doc(db, `news/${id}`), newsLive(card));
  b.set(doc(db, `news_published/${id}`), newsPublished(twin));
  return b.commit();
};

describe('site tab: who reads and writes', () => {
  test('signed out: reads the public documents, not the drafts, and writes nothing', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'news/n1'), { ...newsContent(), status: 'draft', updatedAt: Timestamp.now() });
      await setDoc(doc(db, 'news_published/n1'), { ...newsContent(), v: 1, slug: NEWS_SLUG, rev: '9f2c4a1b7d3e5f60', publishedAt: Timestamp.now() });
      await setDoc(doc(db, 'site/facts'), { ...factsDoc(), updatedAt: Timestamp.now() });
      await setDoc(doc(db, 'site/texts'), { ...textsDoc(), updatedAt: Timestamp.now() });
      await setDoc(doc(db, `pub_decisions/p-${HEX20}`), { ...decision(), decidedAt: Timestamp.now() });
    });
    const db = anonCtx(env);
    await assertSucceeds(getDoc(doc(db, 'news_published/n1')));
    await assertSucceeds(getDocs(collection(db, 'news_published')));
    await assertSucceeds(getDoc(doc(db, 'site/facts')));
    await assertSucceeds(getDoc(doc(db, 'site/texts')));
    await assertSucceeds(getDoc(doc(db, `pub_decisions/p-${HEX20}`)));
    await assertSucceeds(getDocs(collection(db, 'pub_decisions')));
    await assertFails(getDoc(doc(db, 'news/n1')));
    await assertFails(getDocs(collection(db, 'news')));
    await assertFails(setDoc(doc(db, 'news/n2'), newsDraft()));
    await assertFails(setDoc(doc(db, 'site/facts'), factsDoc()));
    await assertFails(setDoc(doc(db, 'site/texts'), textsDoc()));
    await assertFails(setDoc(doc(db, `pub_decisions/a-${HEX20}`), decision('add')));
    await assertFails(deleteDoc(doc(db, 'news_published/n1')));
    await assertFails(deleteDoc(doc(db, `pub_decisions/p-${HEX20}`)));
  });
  test('a member is refused everywhere an admin writes, and reads no draft', async () => {
    await seed(env, 'news/n1', { ...newsContent(), status: 'draft', updatedAt: Timestamp.now() });
    const db = memberCtx(env);
    await assertFails(getDoc(doc(db, 'news/n1')));
    await assertFails(getDocs(collection(db, 'news')));
    await assertFails(setDoc(doc(db, 'news/n2'), newsDraft()));
    await assertFails(publishPost(db));
    await assertFails(setDoc(doc(db, 'site/facts'), factsDoc()));
    await assertFails(setDoc(doc(db, 'site/texts'), textsDoc()));
    await assertFails(setDoc(doc(db, `pub_decisions/p-${HEX20}`), decision()));
    await assertFails(deleteDoc(doc(db, 'news/n1')));
  });
  test('an admin whose address is not verified is refused too', async () => {
    const db = adminCtx(env, { email_verified: false });
    await assertFails(setDoc(doc(db, 'news/n1'), newsDraft()));
    await assertFails(setDoc(doc(db, 'site/facts'), factsDoc()));
  });
  test('nobody writes another document under site/', async () => {
    await assertFails(setDoc(doc(adminCtx(env), 'site/other'), factsDoc()));
    await assertFails(getDoc(doc(anonCtx(env), 'site/other')));
  });
});

describe('site tab: news', () => {
  test('an admin keeps a draft, reads it, lists and deletes it', async () => {
    const db = adminCtx(env);
    await assertSucceeds(setDoc(doc(db, 'news/n1'), newsDraft()));
    await assertSucceeds(setDoc(doc(db, 'news/n1'), newsDraft({ body: '' })));   // a draft may be empty
    await assertSucceeds(getDoc(doc(db, 'news/n1')));
    await assertSucceeds(getDocs(collection(db, 'news')));
    await assertSucceeds(deleteDoc(doc(db, 'news/n1')));
  });
  test('publishing writes the working copy and the public twin together', async () => {
    const db = adminCtx(env);
    await assertSucceeds(setDoc(doc(db, 'news/n1'), newsDraft()));
    await assertSucceeds(publishPost(db));
    await assertSucceeds(getDoc(doc(anonCtx(env), 'news_published/n1')));
    // a later edit, published again under the same slug
    await assertSucceeds(publishPost(db, 'n1', { title: 'A better title' }, { title: 'A better title', rev: '1111111111111111' }));
  });
  test('a public twin needs its working copy, and that copy\'s slug', async () => {
    const db = adminCtx(env);
    await assertFails(setDoc(doc(db, 'news_published/n1'), newsPublished()));               // no working copy
    await assertSucceeds(setDoc(doc(db, 'news/n1'), newsDraft()));
    await assertFails(setDoc(doc(db, 'news_published/n1'), newsPublished()));               // the copy has no slug yet
    await assertFails(publishPost(db, 'n1', {}, { slug: '2026-12-03-another-address' }));   // two different slugs
  });
  test('the slug never changes once set', async () => {
    const db = adminCtx(env);
    await assertSucceeds(publishPost(db));
    await assertFails(setDoc(doc(db, 'news/n1'), newsLive({ slug: '2026-12-03-another-address' })));
    await assertFails(setDoc(doc(db, 'news/n1'), newsDraft()));                              // dropping it
    await assertFails(publishPost(db, 'n1', { slug: '2026-12-04-moved' }, { slug: '2026-12-04-moved' }));
    // a change of the date or the title leaves the slug as it is
    await assertSucceeds(publishPost(db, 'n1', { date: '2026-12-05' }, { date: '2026-12-05' }));
  });
  test('unpublishing removes the twin and keeps the slug; publishing again brings it back', async () => {
    const db = adminCtx(env);
    await assertSucceeds(publishPost(db));
    const b = writeBatch(db);
    b.delete(doc(db, 'news_published/n1'));
    b.set(doc(db, 'news/n1'), newsLive({ status: 'unpublished' }));
    await assertSucceeds(b.commit());
    await assertFails(setDoc(doc(db, 'news/n1'), newsDraft({ status: 'unpublished' })));    // unpublished without its slug
    await assertSucceeds(publishPost(db));
  });
  test('a published or unpublished post needs a slug; a status outside the three is refused', async () => {
    const db = adminCtx(env);
    await assertFails(setDoc(doc(db, 'news/n1'), newsDraft({ status: 'published' })));
    await assertFails(setDoc(doc(db, 'news/n1'), newsDraft({ status: 'approved' })));
    await assertFails(setDoc(doc(db, 'news/n1'), newsDraft({ updatedAt: Timestamp.fromMillis(1) })));
  });
  test('field limits of a post', async () => {
    const db = adminCtx(env);
    const draft = (over) => setDoc(doc(db, 'news/n1'), newsDraft(over));
    await assertSucceeds(draft({ title: 'x'.repeat(120), summary: 'x'.repeat(300), tags: 'x'.repeat(160), body: 'x'.repeat(20000) }));
    await assertSucceeds(draft({ summary: '', tags: '' }));
    await assertFails(draft({ title: '' }));
    await assertFails(draft({ title: 'x'.repeat(121) }));
    await assertFails(draft({ title: 'two\nlines' }));
    await assertFails(draft({ title: 'a\ttab' }));
    await assertFails(draft({ summary: 'x'.repeat(301) }));
    await assertFails(draft({ summary: 'two\r\nlines' }));
    await assertFails(draft({ tags: 'x'.repeat(161) }));
    await assertFails(draft({ body: 'x'.repeat(20001) }));
    await assertFails(draft({ body: 7 }));
    for (const date of ['2026-13-01', '2026-00-10', '2026-12-32', '2026-1-5', '03/12/2026', '', 20261203]) {
      await assertFails(draft({ date }));
    }
    await assertFails(draft({ author: 'someone' }));                 // a key outside the contract
    const { tags, ...noTags } = newsDraft();
    await assertFails(setDoc(doc(db, 'news/n1'), noTags));           // a missing key
  });
  test('the public twin has exactly its keys, a body, v 1, a rev and the server time', async () => {
    const db = adminCtx(env);
    const twin = async (over) => {
      const b = writeBatch(db);
      b.set(doc(db, 'news/n1'), newsLive());
      b.set(doc(db, 'news_published/n1'), newsPublished(over));
      return b.commit();
    };
    await assertSucceeds(twin({}));
    await assertFails(twin({ body: '' }));
    await assertFails(twin({ v: 2 }));
    await assertFails(twin({ rev: 'xyz' }));
    await assertFails(twin({ publishedAt: Timestamp.fromMillis(1) }));
    await assertFails(twin({ status: 'published' }));                // a working-copy key
    await assertFails(twin({ title: 'two\nlines' }));
    const { summary, ...noSummary } = newsPublished();
    const b = writeBatch(db);
    b.set(doc(db, 'news/n1'), newsLive());
    b.set(doc(db, 'news_published/n1'), noSummary);
    await assertFails(b.commit());
  });
  test('slug shapes', async () => {
    const db = adminCtx(env);
    for (const slug of ['a-post', '2026-12-03', '2026-12-03-', '2026-12-03-Upper', '2026-12-03-two--dashes', '2026-12-03-' + 'x'.repeat(70)]) {
      await assertFails(publishPost(db, 'n1', { slug }, { slug }));
    }
    await assertSucceeds(publishPost(db, 'n2', { slug: '2026-04-08-site-launch' }, { slug: '2026-04-08-site-launch' }));
  });
});

describe('site tab: shared facts', () => {
  const save = (over) => setDoc(doc(adminCtx(env), 'site/facts'), factsDoc(over));
  test('an admin saves the facts and saves them again; nobody deletes them', async () => {
    await assertSucceeds(save({}));
    await assertSucceeds(save({ joinEnabled: true, funders: [org({ name: 'Israel Science Foundation', url: '' })], labAuthors: 'Jane Doe, John Roe' }));
    await assertFails(deleteDoc(doc(adminCtx(env), 'site/facts')));
  });
  test('exactly the keys, v 1, a rev and the server time', async () => {
    await assertFails(save({ extra: 'x' }));
    const { city, ...noCity } = factsDoc();
    await assertFails(setDoc(doc(adminCtx(env), 'site/facts'), noCity));
    await assertFails(save({ v: 2 }));
    await assertFails(save({ rev: '' }));
    await assertFails(save({ updatedAt: Timestamp.fromMillis(1) }));
  });
  test('one-line fields and their limits', async () => {
    await assertSucceeds(save({ name: 'x'.repeat(40), title: 'x'.repeat(70), description: 'x'.repeat(200), piName: 'x'.repeat(60), piTitle: 'x'.repeat(60), city: 'x'.repeat(60), joinTitle: 'x'.repeat(60), joinText: 'x'.repeat(300), labAuthors: 'x'.repeat(1500) }));
    for (const [key, max] of [['name', 40], ['title', 70], ['description', 200], ['piName', 60], ['piTitle', 60], ['city', 60], ['joinTitle', 60], ['joinText', 300]]) {
      await assertFails(save({ [key]: '' }));
      await assertFails(save({ [key]: 'x'.repeat(max + 1) }));
      await assertFails(save({ [key]: 'two\nlines' }));
    }
    await assertFails(save({ labAuthors: 'x'.repeat(1501) }));
    await assertFails(save({ labAuthors: 'Jane Doe\nJohn Roe' }));
    await assertFails(save({ joinEnabled: 'yes' }));
    for (const piEmail of ['', 'not an address', 'a@b', 'x'.repeat(115) + '@example.org']) await assertFails(save({ piEmail }));
  });
  test('the menu has five labels', async () => {
    await assertFails(save({ nav: ['Research', 'Team', 'Publications', 'News'] }));
    await assertFails(save({ nav: ['Research', 'Team', 'Publications', 'News', 'Contact', 'More'] }));
    await assertFails(save({ nav: ['Research', 'Team', 'Publications', 'News', ''] }));
    await assertFails(save({ nav: ['Research', 'Team', 'Publications', 'News', 'x'.repeat(21)] }));
    await assertFails(save({ nav: 'Research, Team, Publications, News, Contact' }));
    await assertFails(save({ nav: ['Research', 'Team', 7, 'News', 'Contact'] }));
  });
  test('the address has one to six lines', async () => {
    await assertSucceeds(save({ address: ['One line'] }));
    await assertSucceeds(save({ address: ['1', '2', '3', '4', '5', '6'] }));
    await assertFails(save({ address: [] }));
    await assertFails(save({ address: ['1', '2', '3', '4', '5', '6', '7'] }));
    await assertFails(save({ address: ['fine', ''] }));
    await assertFails(save({ address: ['fine', 'x'.repeat(81)] }));
    await assertFails(save({ address: ['1', '2', '3', '4', '5', 'two\nlines'] }));
  });
  test('institutes and funders: lists of the right length (what an entry holds is the job\'s to check)', async () => {
    await assertSucceeds(save({ affiliations: [org(), org(), org(), org()], funders: Array.from({ length: 8 }, () => org({ short: 'ISF', url: '' })) }));
    await assertFails(save({ affiliations: [] }));
    await assertFails(save({ affiliations: [org(), org(), org(), org(), org()] }));
    await assertFails(save({ funders: Array.from({ length: 9 }, () => org()) }));
    await assertFails(save({ affiliations: 'Tel-Hai College' }));
    await assertFails(save({ funders: { name: 'Israel Science Foundation' } }));
  });
  test('the largest facts document stays inside the limit of 1000 expressions', async () => {
    await assertSucceeds(save({
      name: 'x'.repeat(40), title: 'x'.repeat(70), description: 'x'.repeat(200),
      nav: Array.from({ length: 5 }, () => 'x'.repeat(20)),
      piName: 'x'.repeat(60), piTitle: 'x'.repeat(60), piEmail: 'a'.repeat(60) + '@example.org',
      address: Array.from({ length: 6 }, () => 'x'.repeat(80)), city: 'x'.repeat(60),
      affiliations: Array.from({ length: 4 }, () => org({ name: 'x'.repeat(80), short: 'x'.repeat(30), url: 'https://example.org/' + 'x'.repeat(170) })),
      funders: Array.from({ length: 8 }, () => org({ name: 'x'.repeat(80), short: 'x'.repeat(30), url: 'https://example.org/' + 'x'.repeat(170) })),
      joinEnabled: true, joinTitle: 'x'.repeat(60), joinText: 'x'.repeat(300), labAuthors: 'x'.repeat(1500),
    }));
  });
});

describe('site tab: page texts', () => {
  const save = (over) => setDoc(doc(adminCtx(env), 'site/texts'), textsDoc(over));
  const qs = (third) => [question(), question(), question(third)];
  test('an admin saves the texts; nobody deletes them', async () => {
    await assertSucceeds(save({}));
    await assertSucceeds(save({ systems: Array.from({ length: 12 }, (_, i) => ({ name: `System ${i}`, latin: '' })) }));
    await assertFails(deleteDoc(doc(adminCtx(env), 'site/texts')));
  });
  test('exactly the keys, v 1, a rev and the server time', async () => {
    await assertFails(save({ extra: 'x' }));
    const { heroTag, ...noTag } = textsDoc();
    await assertFails(setDoc(doc(adminCtx(env), 'site/texts'), noTag));
    await assertFails(save({ v: 0 }));
    await assertFails(save({ rev: 'ABCDEF0123456789' }));
    await assertFails(save({ updatedAt: Timestamp.fromMillis(1) }));
  });
  test('one-line texts and their limits', async () => {
    for (const [key, max] of [['heroTitle', 60], ['heroTag', 200], ['missionTitle', 110], ['missionText', 700], ['researchTitle', 60], ['researchLead', 500]]) {
      await assertSucceeds(save({ [key]: 'x'.repeat(max) }));
      await assertFails(save({ [key]: '' }));
      await assertFails(save({ [key]: 'x'.repeat(max + 1) }));
      await assertFails(save({ [key]: 'two\nlines' }));
    }
  });
  test('exactly three questions and three to twelve study systems (what an entry holds is the job\'s to check)', async () => {
    await assertFails(save({ questions: [question(), question()] }));
    await assertFails(save({ questions: [question(), question(), question(), question()] }));
    await assertFails(save({ questions: 'Speciation, Adaptation, Domestication' }));
    const sys = (n) => Array.from({ length: n }, (_, i) => ({ name: `System ${i}`, latin: '' }));
    await assertSucceeds(save({ systems: sys(3) }));
    await assertFails(save({ systems: sys(2) }));
    await assertFails(save({ systems: sys(13) }));
    await assertFails(save({ systems: 'Wild barley, Tef, Sunflower' }));
  });
  test('the largest texts document stays inside the limit of 1000 expressions', async () => {
    await assertSucceeds(save({
      heroTitle: 'x'.repeat(60), heroTag: 'x'.repeat(200), missionTitle: 'x'.repeat(110), missionText: 'x'.repeat(700),
      researchTitle: 'x'.repeat(60), researchLead: 'x'.repeat(500),
      questions: Array.from({ length: 3 }, () => question({ title: 'x'.repeat(40), text: 'x'.repeat(600), species: ['Hordeum vulgare', 'Triticum aestivum', 'Vitis vinifera', 'Eragrostis tef', 'Helianthus annuus'] })),
      systems: Array.from({ length: 12 }, () => ({ name: 'x'.repeat(60), latin: 'Hordeum spontaneum' })),
    }));
  });
});

describe('site tab: answers about publications', () => {
  const put = (id, d) => setDoc(doc(adminCtx(env), `pub_decisions/${id}`), d);
  test('an admin answers, changes the answer and takes it back', async () => {
    await assertSucceeds(put(`p-${HEX20}`, decision('accept')));
    await assertSucceeds(put(`p-${HEX20}`, decision('reject')));
    await assertSucceeds(put(`p-${HEX20}`, decision('reject', 'oa:W4412345678')));
    await assertSucceeds(put(`a-${HEX20}`, decision('add', 'doi:10.1093/jxb/erag141')));
    await assertSucceeds(put(`h-${HEX20}`, decision('hide', 't:hybridizationandextinction', { title: '' })));
    await assertSucceeds(deleteDoc(doc(adminCtx(env), `pub_decisions/p-${HEX20}`)));
  });
  test('the id carries the letter of the kind and twenty hex', async () => {
    await assertFails(put(`a-${HEX20}`, decision('accept')));
    await assertFails(put(`p-${HEX20}`, decision('add')));
    await assertFails(put(`p-${HEX20}`, decision('hide', 't:atitle')));
    await assertFails(put(`h-${HEX20}`, decision('reject')));
    await assertFails(put('p-0123', decision('accept')));
    await assertFails(put(`p-${HEX20.toUpperCase()}`, decision('accept')));
    await assertFails(put('anything', decision('accept')));
  });
  test('the reference fits the kind', async () => {
    await assertFails(put(`p-${HEX20}`, decision('accept', 't:atitle')));
    await assertFails(put(`a-${HEX20}`, decision('add', 'oa:W4412345678')));
    await assertFails(put(`h-${HEX20}`, decision('hide', 'doi:10.1093/jxb/erag141')));
    for (const ref of ['10.1093/jxb/erag141', 'doi:11.1093/x', 'doi:10.12/x', 'doi:10.1093/a b', 'doi:10.1093/<x>', 'https://doi.org/10.1093/jxb/erag141', 'oa:4412345678', 'oa:Wabc', '', 7]) {
      await assertFails(put(`p-${HEX20}`, decision('accept', ref)));
    }
    await assertFails(put(`h-${HEX20}`, decision('hide', 't:Upper Case')));
    await assertFails(put(`h-${HEX20}`, decision('hide', 't:')));
  });
  test('exactly the keys, v 1, a known kind, a one-line label and the server time', async () => {
    await assertFails(put(`p-${HEX20}`, decision('maybe')));
    await assertFails(put(`p-${HEX20}`, decision('accept', undefined, { v: 2 })));
    await assertFails(put(`p-${HEX20}`, decision('accept', undefined, { note: 'x' })));
    await assertFails(put(`p-${HEX20}`, decision('accept', undefined, { title: 'x'.repeat(301) })));
    await assertFails(put(`p-${HEX20}`, decision('accept', undefined, { title: 'two\nlines' })));
    await assertFails(put(`p-${HEX20}`, decision('accept', undefined, { decidedAt: Timestamp.fromMillis(1) })));
    const { title, ...noTitle } = decision();
    await assertFails(put(`p-${HEX20}`, noTitle));
  });
});
