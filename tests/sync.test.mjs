// Tests sync-core.js and merge.js against an in-memory fake of the GitHub Contents API.
// Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { syncOnce, b64encode, b64decode, SyncError } from '../js/sync-core.js';
import { mergeCollections } from '../js/merge.js';

const FILE = '/repos/Mok-y/pokemon-app-data/contents/collection.json';
const REPO = '/repos/Mok-y/pokemon-app-data';

/** Fake GitHub: one file, sha = hash of content, 409 on stale sha, like the real API. */
function fakeGitHub(initial = { schema: 1, cards: {} }, { token = 'github_pat_ok', beforePut } = {}) {
  const sha = (s) => createHash('sha1').update(s).digest('hex');
  const gh = { text: JSON.stringify(initial), puts: 0, gets: 0, exists: true, repoVisible: true };
  gh.sha = sha(gh.text);
  gh.data = () => JSON.parse(gh.text);
  gh.write = (data) => { gh.text = JSON.stringify(data); gh.sha = sha(gh.text); };
  gh.fetch = async (url, opts) => {
    const path = url.replace('https://api.github.com', '');
    const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
    if (opts.headers.Authorization !== `Bearer ${token}`) return reply(401, { message: 'Bad credentials' });
    if (path === REPO) return gh.repoVisible ? reply(200, {}) : reply(404, {});
    if (path !== FILE) return reply(404, {});
    if (opts.method === 'GET') {
      gh.gets++;
      if (!gh.exists || !gh.repoVisible) return reply(404, {});
      return reply(200, { sha: gh.sha, encoding: 'base64', content: Buffer.from(gh.text).toString('base64').replace(/(.{60})/g, '$1\n') });
    }
    if (opts.method === 'PUT') {
      const body = JSON.parse(opts.body);
      if (beforePut) { const f = beforePut; beforePut = null; await f(gh); }  // simulate another device writing first
      if (gh.exists && !body.sha) return reply(422, {});
      if (gh.exists && body.sha !== gh.sha) return reply(409, {});
      gh.puts++;
      gh.text = Buffer.from(body.content, 'base64').toString('utf8');
      gh.sha = sha(gh.text);
      gh.exists = true;
      return reply(200, { content: { sha: gh.sha } });
    }
    return reply(405, {});
  };
  return gh;
}

const entry = (q, t, extra = {}) => ({ s: 'sv08', l: '001', q, qt: Object.fromEntries(Object.keys(q).map((k) => [k, t])), promo: false, etb: null, pt: 0, t, ...extra });
const col = (cards) => ({ schema: 1, cards });
const token = 'github_pat_ok';

test('first sync uploads local cards to an empty collection', async () => {
  const gh = fakeGitHub();
  const r = await syncOnce({ token, fetchImpl: gh.fetch, local: col({ 'sv08-001': entry({ normal: 2 }, 100), 'sv08-238': entry({ holo: 1 }, 100) }) });
  assert.equal(r.pushed, 2);
  assert.equal(r.pulled, 0);
  assert.equal(gh.puts, 1);
  assert.deepEqual(Object.keys(gh.data().cards).sort(), ['sv08-001', 'sv08-238']);
});

test('no upload when nothing changed', async () => {
  const local = col({ 'sv08-001': entry({ normal: 1 }, 100) });
  const gh = fakeGitHub(local);
  const r = await syncOnce({ token, fetchImpl: gh.fetch, local });
  assert.equal(gh.puts, 0);
  assert.equal(r.pushed, 0);
});

test('phone and PC edit different variants of the same card offline: both kept', async () => {
  const gh = fakeGitHub();
  const phone = col({ 'sv08-001': entry({ reverse: 1 }, 200) });
  const pc = col({ 'sv08-001': entry({ normal: 3 }, 300) });
  await syncOnce({ token, fetchImpl: gh.fetch, local: phone });
  const r = await syncOnce({ token, fetchImpl: gh.fetch, local: pc });
  assert.deepEqual(gh.data().cards['sv08-001'].q, { normal: 3, reverse: 1 });
  assert.equal(r.pulled, 1);  // the PC received the phone's reverse holo
  const back = await syncOnce({ token, fetchImpl: gh.fetch, local: phone });
  assert.deepEqual(back.merged.cards['sv08-001'].q, { normal: 3, reverse: 1 });
});

test('newer removal beats older add for the same variant', async () => {
  const gh = fakeGitHub(col({ 'sv08-001': entry({ normal: 1 }, 100) }));
  const r = await syncOnce({ token, fetchImpl: gh.fetch, local: col({ 'sv08-001': entry({ normal: 0 }, 200) }) });
  assert.equal(r.merged.cards['sv08-001'].q.normal, 0);
  assert.equal(gh.data().cards['sv08-001'].q.normal, 0);
});

test('older local value does not overwrite a newer remote value', async () => {
  const gh = fakeGitHub(col({ 'sv08-001': entry({ normal: 4 }, 500) }));
  const r = await syncOnce({ token, fetchImpl: gh.fetch, local: col({ 'sv08-001': entry({ normal: 1 }, 100) }) });
  assert.equal(r.merged.cards['sv08-001'].q.normal, 4);
  assert.equal(gh.puts, 0);
});

test('another device writes mid-sync: 409, re-read, merge, retry; nothing lost', async () => {
  const gh = fakeGitHub(col({}), {
    beforePut: async (g) => g.write(col({ 'sv08-050': entry({ normal: 1 }, 150) })),
  });
  const r = await syncOnce({ token, fetchImpl: gh.fetch, local: col({ 'sv08-001': entry({ normal: 1 }, 100) }) });
  assert.equal(r.attempts, 2);
  assert.deepEqual(Object.keys(gh.data().cards).sort(), ['sv08-001', 'sv08-050']);
  assert.ok(r.merged.cards['sv08-050'], 'local result includes the other device’s card');
});

test('promo/ETB tag merges independently of quantities', async () => {
  const gh = fakeGitHub(col({ 'sv08-001': entry({ normal: 1 }, 100, { promo: true, etb: 'sv08', pt: 400 }) }));
  const r = await syncOnce({ token, fetchImpl: gh.fetch, local: col({ 'sv08-001': entry({ normal: 2 }, 300, { pt: 50 }) }) });
  const e = r.merged.cards['sv08-001'];
  assert.equal(e.q.normal, 2);
  assert.equal(e.promo, true);
  assert.equal(e.etb, 'sv08');
});

test('entries from before per-variant times (only t) still merge', () => {
  const a = col({ x: { s: 'sv08', l: '1', q: { normal: 1 }, promo: false, etb: null, t: 100 } });
  const b = col({ x: { s: 'sv08', l: '1', q: { normal: 5 }, promo: false, etb: null, t: 200 } });
  assert.equal(mergeCollections(a, b).cards.x.q.normal, 5);
  assert.equal(mergeCollections(b, a).cards.x.q.normal, 5);
});

test('bad token gives an auth error and writes nothing', async () => {
  const gh = fakeGitHub();
  await assert.rejects(syncOnce({ token: 'github_pat_wrong', fetchImpl: gh.fetch, local: col({}) }), (e) => e instanceof SyncError && e.kind === 'auth');
  assert.equal(gh.puts, 0);
});

test('token without access to the repo gives an access error', async () => {
  const gh = fakeGitHub();
  gh.repoVisible = false;
  await assert.rejects(syncOnce({ token, fetchImpl: gh.fetch, local: col({}) }), (e) => e.kind === 'access');
});

test('missing collection.json is created', async () => {
  const gh = fakeGitHub();
  gh.exists = false;
  await syncOnce({ token, fetchImpl: gh.fetch, local: col({ 'sv08-001': entry({ normal: 1 }, 1) }) });
  assert.equal(gh.exists, true);
  assert.ok(gh.data().cards['sv08-001']);
});

test('corrupt remote file is never overwritten', async () => {
  const gh = fakeGitHub();
  gh.text = '{not json';
  await assert.rejects(syncOnce({ token, fetchImpl: gh.fetch, local: col({ a: entry({ normal: 1 }, 1) }) }), (e) => e.kind === 'data');
  assert.equal(gh.puts, 0);
  assert.equal(gh.text, '{not json');
});

test('network failure is reported as offline-style error', async () => {
  await assert.rejects(syncOnce({ token, fetchImpl: async () => { throw new TypeError('Failed to fetch'); }, local: col({}) }), (e) => e.kind === 'network');
});

test('base64 round-trips non-ASCII text', () => {
  const s = 'Pokémon £ ✨ 日本';
  assert.equal(b64decode(b64encode(s)), s);
});
