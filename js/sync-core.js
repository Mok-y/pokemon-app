// GitHub Contents API sync for collection.json in the private data repo. No browser state here
// (fetch is injected) so it can be tested in Node against a mock.
//
// Read:  GET /repos/{owner}/{repo}/contents/{path}            -> { sha, content (base64) }
// Write: PUT /repos/{owner}/{repo}/contents/{path} {sha, ...} -> 409 if sha is stale (someone else wrote first)
// Every write is merge-then-write against the latest sha, retried on conflict, so nothing is overwritten.
import { mergeCollections, sameCollection, countChanged } from './merge.js';

export const REPO = { owner: 'Mok-y', repo: 'pokemon-app-data', path: 'collection.json' };
const API = 'https://api.github.com';
const EMPTY = () => ({ schema: 1, cards: {} });

export class SyncError extends Error {
  /** kind: 'auth' | 'access' | 'network' | 'conflict' | 'data' | 'other' */
  constructor(kind, message) { super(message); this.kind = kind; }
}

export function b64encode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function call(fetchImpl, token, method, path, body) {
  let res;
  try {
    res = await fetchImpl(API + path, {
      method,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new SyncError('network', 'No connection to GitHub. Changes are saved on this device and will sync later.');
  }
  if (res.status === 401) throw new SyncError('auth', 'GitHub rejected the token. It may have expired: create a new one and paste it in.');
  return res;
}

const repoPath = () => `/repos/${REPO.owner}/${REPO.repo}`;

async function readRemote(fetchImpl, token) {
  const res = await call(fetchImpl, token, 'GET', `${repoPath()}/contents/${REPO.path}`);
  if (res.status === 404) {
    // Either the file is missing or the token can't see the repo.
    const repo = await call(fetchImpl, token, 'GET', repoPath());
    if (!repo.ok) throw new SyncError('access', `The token can’t see ${REPO.owner}/${REPO.repo}. Check it was created with access to that repository.`);
    return { sha: null, data: EMPTY() };
  }
  if (res.status === 403) throw new SyncError('access', 'The token isn’t allowed to read the collection. It needs Contents: Read and write.');
  if (!res.ok) throw new SyncError('other', `GitHub error ${res.status} reading the collection.`);
  const json = await res.json();
  let text;
  if (json.encoding === 'base64' && json.content) text = b64decode(json.content);
  else {
    // Files over 1 MB come back without content: fetch the blob instead.
    const blob = await call(fetchImpl, token, 'GET', `${repoPath()}/git/blobs/${json.sha}`);
    if (!blob.ok) throw new SyncError('other', `GitHub error ${blob.status} reading the collection.`);
    text = b64decode((await blob.json()).content);
  }
  let data;
  try { data = text.trim() ? JSON.parse(text) : EMPTY(); } catch { throw new SyncError('data', 'collection.json in GitHub isn’t valid JSON. Nothing was changed.'); }
  if (data.schema !== 1 || typeof data.cards !== 'object') throw new SyncError('data', 'collection.json in GitHub isn’t a MOKDEX collection. Nothing was changed.');
  return { sha: json.sha, data };
}

async function writeRemote(fetchImpl, token, data, sha, message) {
  const content = b64encode(`${JSON.stringify({ schema: 1, cards: data.cards }, null, 1)}\n`);
  const res = await call(fetchImpl, token, 'PUT', `${repoPath()}/contents/${REPO.path}`, { message, content, ...(sha ? { sha } : {}) });
  if (res.status === 409 || res.status === 422) throw new SyncError('conflict', 'Collection changed on another device while syncing.');
  if (res.status === 403 || res.status === 404) throw new SyncError('access', 'The token can read but not save. It needs Contents: Read and write.');
  if (!res.ok) throw new SyncError('other', `GitHub error ${res.status} saving the collection.`);
  return (await res.json()).content.sha;
}

/**
 * One full sync: read the latest remote, merge with local, write back if the remote needs anything.
 * Returns { merged, sha, pulled (cards changed locally), pushed (cards changed remotely) }.
 */
export async function syncOnce({ token, local, fetchImpl = fetch, device = 'device', maxAttempts = 4 }) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const remote = await readRemote(fetchImpl, token);
    const merged = mergeCollections(local, remote.data);
    let sha = remote.sha;
    const pushed = countChanged(remote.data, merged);
    if (pushed > 0 || !sha) {
      try {
        sha = await writeRemote(fetchImpl, token, merged, sha, `Sync from ${device}: ${pushed} card${pushed === 1 ? '' : 's'}`);
      } catch (err) {
        if (err.kind === 'conflict' && attempt < maxAttempts) continue;  // re-read, re-merge, retry
        throw err;
      }
    }
    return { merged, sha, pulled: countChanged(local, merged), pushed, attempts: attempt };
  }
  throw new SyncError('conflict', 'Couldn’t sync after several tries. Try again in a moment.');
}

/** Checks a token can read the collection (used when it's first pasted in). */
export async function checkToken(token, fetchImpl = fetch) {
  await readRemote(fetchImpl, token);
  return true;
}

export { sameCollection };
