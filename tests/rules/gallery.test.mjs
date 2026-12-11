// The Gallery: three documents under one id (firebase/firestore.rules, "A photo of the Gallery").
import { test, before, after, beforeEach, describe } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { Bytes, Timestamp, collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import { makeEnv, memberCtx, adminCtx, anonCtx, seedAccess, seed, bigBytes } from './helpers.mjs';

let env;
// Its own project: node runs the test files side by side, and each clears its database.
before(async () => { env = await makeEnv('demo-gallery'); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seedAccess(env);
});

const ID = 'photoAaaaaaaaaaaaaaa1';
const PHOTO = '0123456789abcdef';
const content = (over = {}) => ({ caption: 'Harvest', alt: 'People in a barley field', date: '2026-12-01', photoRev: PHOTO, ...over });
const draft = (over = {}) => ({ ...content(), status: 'published', updatedAt: serverTimestamp(), ...over });
const live = (over = {}) => ({ ...content(), v: 1, rev: 'fedcba9876543210', publishedAt: serverTimestamp(), ...over });
const image = (over = {}) => ({ data: bigBytes(5000), rev: PHOTO, w: 1600, h: 1200, updatedAt: serverTimestamp(), ...over });
const storedImage = () => image({ updatedAt: Timestamp.now() });

const upload = (db, { d = draft(), p = live(), i = image(), publish = true } = {}) => {
  const b = writeBatch(db);
  b.set(doc(db, `gallery_images/${ID}`), i);
  b.set(doc(db, `gallery/${ID}`), d);
  if (publish) b.set(doc(db, `gallery_published/${ID}`), p);
  return b.commit();
};

describe('gallery', () => {
  test('an admin uploads and publishes in one batch; anyone then reads the public copy and the picture', async () => {
    await assertSucceeds(upload(adminCtx(env)));
    const db = anonCtx(env);
    await assertSucceeds(getDocs(collection(db, 'gallery_published')));
    await assertSucceeds(getDoc(doc(db, `gallery_images/${ID}`)));
    await assertFails(getDocs(collection(db, 'gallery_images')));
    await assertFails(getDoc(doc(db, `gallery/${ID}`)));
  });

  test('the picture of a draft is not public', async () => {
    await assertSucceeds(upload(adminCtx(env), { d: draft({ status: 'draft' }), publish: false }));
    await assertFails(getDoc(doc(anonCtx(env), `gallery_images/${ID}`)));
    await assertSucceeds(getDoc(doc(adminCtx(env), `gallery_images/${ID}`)));
  });

  test('a member and a visitor write nothing', async () => {
    await assertFails(upload(memberCtx(env)));
    await seed(env, `gallery_images/${ID}`, storedImage());
    await assertFails(deleteDoc(doc(memberCtx(env), `gallery_images/${ID}`)));
    await assertFails(deleteDoc(doc(anonCtx(env), `gallery_images/${ID}`)));
  });

  test('a picture is never rewritten', async () => {
    await seed(env, `gallery_images/${ID}`, storedImage());
    await assertFails(setDoc(doc(adminCtx(env), `gallery_images/${ID}`), image({ data: bigBytes(6000) })));
  });

  test('the picture keeps its limits', async () => {
    const db = adminCtx(env);
    for (const bad of [
      { data: bigBytes(307201) }, { data: bigBytes(1999) }, { data: 'text' },
      { w: 1601 }, { h: 1601 }, { w: 399, h: 399 }, { w: 1600, h: 799 }, { w: 799, h: 1600 }, { w: 1600.5 },
      { rev: 'short' }, { extra: 1 }, { updatedAt: Timestamp.now() },
    ]) {
      await assertFails(setDoc(doc(db, `gallery_images/${ID}`), image(bad)));
    }
    await assertSucceeds(setDoc(doc(db, `gallery_images/${ID}`), image({ data: bigBytes(307200), w: 400, h: 200 })));
  });

  test('the text of both copies keeps its limits', async () => {
    const db = adminCtx(env);
    for (const bad of [{ caption: 'x'.repeat(141) }, { alt: '' }, { alt: 'x'.repeat(201) }, { caption: 'two\nlines' }, { date: '1 May' }, { extra: 'no' }]) {
      await assertFails(upload(db, { d: draft(bad) }));
      await assertFails(upload(db, { p: live(bad) }));
    }
    await assertFails(upload(db, { d: draft({ status: 'hidden' }) }));
    await assertFails(upload(db, { p: live({ v: 2 }) }));
    await assertSucceeds(upload(db, { d: draft({ caption: '' }), p: live({ caption: '' }) }));
  });

  test('a copy names the picture that is stored beside it', async () => {
    const db = adminCtx(env);
    await assertFails(upload(db, { d: draft({ photoRev: 'aaaaaaaaaaaaaaaa' }) }));
    await assertFails(upload(db, { p: live({ photoRev: 'aaaaaaaaaaaaaaaa' }) }));
    await assertFails(setDoc(doc(db, `gallery/${ID}`), draft()));   // no picture at all
  });

  test('a public copy has a working copy beside it', async () => {
    await seed(env, `gallery_images/${ID}`, storedImage());
    await assertFails(setDoc(doc(adminCtx(env), `gallery_published/${ID}`), live()));
  });

  test('an admin takes a photo off the site and deletes it', async () => {
    const db = adminCtx(env);
    await assertSucceeds(upload(db));
    const off = writeBatch(db);
    off.delete(doc(db, `gallery_published/${ID}`));
    off.set(doc(db, `gallery/${ID}`), draft({ status: 'unpublished' }));
    await assertSucceeds(off.commit());
    await assertFails(getDoc(doc(anonCtx(env), `gallery_images/${ID}`)));
    const gone = writeBatch(db);
    for (const c of ['gallery_published', 'gallery', 'gallery_images']) gone.delete(doc(db, `${c}/${ID}`));
    await assertSucceeds(gone.commit());
  });
});
