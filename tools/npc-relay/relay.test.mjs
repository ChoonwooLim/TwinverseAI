// node --test relay.test.mjs
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { keyIn, publicHalf, refuse, relay } from './relay.mjs';

const { privateKey: key } = generateKeyPairSync('ed25519');
const open = (s) => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s.address().port)));
const later = (ms) => new Promise((ok) => setTimeout(ok, ms));
const good = (q) => ({ response: `답: ${q.message}`, npc_id: q.npc_id, provider: 'ollama' });

async function set(t, answer, options = {}) {
  const asked = [];
  const server = createServer(async (req, res) => {
    const body = Buffer.concat(await req.toArray());
    asked.push({ body: JSON.parse(body), raw: body, headers: req.headers, url: req.url });
    const [status, said, headers = {}] = await answer(JSON.parse(body), asked.length);
    res.writeHead(status, { 'content-type': 'application/json', 'x-npc-share': 'unreal', ...headers }).end(JSON.stringify(said));
  });
  const it = relay({ key, server: `http://127.0.0.1:${await open(server)}`, ...options }), port = await open(it.http);
  t.after(() => { it.stop(); server.closeAllConnections(); server.close(); });
  const say = async (message, { kind = 'life', headers = { 'x-tv-life': '1' }, body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/chat?for=${kind}`, { method: 'POST', headers, body: body ?? JSON.stringify({ npc_id: 'v1', npc_name: '마야', npc_role: 'visitor', sender_name: 'Guest', message, secret: 'x' }) });
    return { status: res.status, ...(await res.json()) };
  };
  return { asked, say, port, it, health: () => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json()) };
}

test('a question is signed and the answer comes back', async (t) => {
  const s = await set(t, (q) => [200, good(q)]);
  const said = await s.say('안녕하세요');
  assert.equal(said.status, 200);
  assert.equal(said.response, '답: 안녕하세요');
  const { headers, raw, body, url } = s.asked[0];
  assert.equal(url, '/api/npc/chat');
  assert.equal(headers['x-npc-caller'], 'unreal');
  assert.equal(body.secret, undefined, 'only the known fields go out');
  const text = `${headers['x-npc-time']}\n${createHash('sha256').update(raw).digest('hex')}`;
  assert.ok(verify(null, Buffer.from(text), createPublicKey(key), Buffer.from(headers['x-npc-sign'], 'base64url')));
  assert.equal((await s.health()).share, 'unreal');
});

test('without a key it asks unsigned, and more slowly', async (t) => {
  const s = await set(t, (q) => [200, good(q), { 'x-npc-share': 'guest' }], { key: null, wait: { life: 200, talk: 200 } });
  const all = await Promise.all(Array.from({ length: 20 }, () => s.say('a')));
  assert.equal(all.filter((r) => r.status === 200).length, 18);
  assert.ok(Object.keys(s.asked[0].headers).every((h) => !h.startsWith('x-npc-')));
  const { signs, share } = await s.health();
  assert.deepEqual([signs, share], [false, 'guest']);
});

test('web pages and unknown programs get nothing', async (t) => {
  const s = await set(t, (q) => [200, good(q)]);
  assert.equal((await s.say('a', { headers: {} })).status, 403);
  assert.equal((await s.say('a', { headers: { 'x-tv-life': '1', origin: 'https://evil.test' } })).status, 403);
  const status = await new Promise((ok) => request({ port: s.port, host: '127.0.0.1', path: '/chat', method: 'POST', headers: { host: 'evil.test', 'x-tv-life': '1' } }, (r) => { r.resume(); ok(r.statusCode); }).end('{}'));
  assert.equal(status, 403, 'a foreign name that points to this PC');
  assert.equal((await s.say('', { body: 'nonsense' })).status, 400);
  assert.equal((await s.say('a'.repeat(70_000))).status, 413);
  assert.equal(s.asked.length, 0);
});

test('two at a time, and talk with the player goes first', async (t) => {
  let now = 0, most = 0, go; const gate = new Promise((ok) => { go = ok; });
  const s = await set(t, async (q) => { most = Math.max(most, ++now); await gate; now--; return [200, good(q)]; });
  const all = ['a', 'b', 'c', 'd'].map((m) => s.say(m));
  while ((await s.health()).waiting < 2) await later(5);
  all.push(s.say('player', { kind: 'talk' }));
  while ((await s.health()).waiting < 3) await later(5);
  go();
  assert.ok((await Promise.all(all)).every((r) => r.status === 200));
  assert.equal(most, 2);
  assert.ok(s.asked.slice(2, 4).some((q) => q.body.message === 'player'), 'before one who has waited longer');
});

test('no made-up words: every failure is a 503', async (t) => {
  const answers = [[200, { response: '*마야 seems distracted*', npc_id: 'v1', provider: 'none' }], [500, {}], [200, { response: ' ', provider: 'ollama' }]];
  const s = await set(t, (q, n) => answers[n - 1]);
  for (const _ of answers) assert.equal((await s.say('a')).status, 503);
  const off = relay({ key, server: 'http://127.0.0.1:1' }), port = await open(off.http);
  t.after(() => off.stop());
  const res = await fetch(`http://127.0.0.1:${port}/chat`, { method: 'POST', headers: { 'x-tv-life': '1' }, body: '{"message":"a"}' });
  assert.deepEqual([res.status, await res.json()], [503, { error: 'unreachable' }]);
});

test('waiting ends by itself, and a full server is left alone for a while', async (t) => {
  const slow = await set(t, async (q) => { await later(300); return [200, good(q)]; }, { atOnce: 1, wait: { life: 80, talk: 1000 } });
  const [a, b, c] = await Promise.all([slow.say('a'), slow.say('b'), slow.say('c', { kind: 'talk' })]);
  assert.deepEqual([a.status, b.status, b.error, c.status], [200, 503, 'busy', 200]);
  const full = await set(t, () => [429, {}, { 'retry-after': '1' }], { wait: { life: 100, talk: 100 } });
  assert.equal((await full.say('a')).error, 'limit');
  assert.equal((await full.say('b')).error, 'busy');
  assert.equal(full.asked.length, 1);
});

test('its own pace per minute', async (t) => {
  const s = await set(t, (q) => [200, good(q)], { perMinute: 3, wait: { life: 100, talk: 100 } });
  const all = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((m) => s.say(m)));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 200, 200, 503, 503]);
});

test('the key stays out of projects and stays the same', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-'));
  const folder = join(root, 'private'), first = publicHalf(keyIn(folder));
  assert.equal(publicHalf(keyIn(folder)), first);
  assert.equal(Buffer.from(first, 'base64url').length, 32);
  assert.deepEqual(readdirSync(folder), ['unreal-caller.pem']);
  if (process.platform !== 'win32') assert.equal(statSync(join(folder, 'unreal-caller.pem')).mode & 0o77, 0);
  mkdirSync(join(root, 'Game', 'Content'), { recursive: true });
  writeFileSync(join(root, 'Game', 'Palace.uproject'), '{}');
  assert.match(refuse(join(root, 'Game', 'Content', 'keys')), /game project/);
  assert.throws(() => keyIn(join(root, 'Game', 'Content')), /may not be kept/);
});
