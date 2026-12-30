// A small relay between the Unreal palace and the language model of the TwinverseAI server.
//
// Whatever stands in a game's files can be read by whoever gets the game, so the game holds no key. It asks this
// program on the same PC, and this program signs the question (backend/services/npc_callers.py checks it).
// Only this PC can reach it, and it passes on nothing but NPC questions.
//
//   node relay.mjs                           starts it without a key: the server's small share for unsigned callers
//   node relay.mjs --keys <folder>           starts it with the key: a share of its own
//   node relay.mjs --keys <folder> public    makes the key if there is none, and prints its public half
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PORT = 5217;
const SERVER = 'https://twinverseai.twinverse.org';
const FIELDS = ['npc_id', 'npc_name', 'npc_role', 'system_prompt', 'sender_name', 'message', 'history'];
const BODY_MAX = 60_000;

/** A key must never end up in something that is packed, shared or uploaded. */
export function refuse(folder) {
  for (let at = resolve(folder); ; at = dirname(at)) {
    const names = existsSync(at) ? readdirSync(at) : [];
    if (names.includes('.git') || names.some((n) => /\.(uproject|uplugin)$/i.test(n))) return `${at} is a game project, a plugin or a repository`;
    if (dirname(at) === at) return null;
  }
}

export function keyIn(folder) {
  const why = refuse(folder);
  if (why) throw new Error(`The key may not be kept here: ${why}.`);
  const file = join(folder, 'unreal-caller.pem');
  if (!existsSync(file)) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    // Windows knows no file modes: only this user may open the file.
    if (process.platform === 'win32') execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${process.env.USERDOMAIN}\\${process.env.USERNAME}:F`], { stdio: 'ignore', windowsHide: true });
  }
  return createPrivateKey(readFileSync(file));
}
export const publicHalf = (key) => createPublicKey(key).export({ format: 'jwk' }).x;

export function signed(key, body, now = Date.now()) {
  const time = String(Math.trunc(now / 1000)), hash = createHash('sha256').update(body).digest('hex');
  return { 'x-npc-caller': 'unreal', 'x-npc-time': time, 'x-npc-sign': sign(null, Buffer.from(`${time}\n${hash}`), key).toString('base64url') };
}

/**
 * Two questions at a time and 55 a minute (18 without a key), so the people of the web palace never wait long for the same graphics card.
 * Talk with the player goes first. A passer-by who wonders what to do next is told "no" after a while and follows the rules instead.
 */
export function relay({ key, server = SERVER, atOnce = 2, perMinute = key ? 55 : 18, wait = { talk: 25_000, life: 20_000 }, most = 40, timeout = 40_000 }) {
  const line = [], sent = [];
  let busy = 0, share = null, pauseTo = 0, last = Date.now(), wake = null;
  const count = { answered: 0, silent: 0, refused: 0 };

  function next() {
    clearTimeout(wake);
    const now = Date.now();
    while (sent.length && now - sent[0] >= 60_000) sent.shift();
    for (const job of line.filter((j) => j.until <= now)) { line.splice(line.indexOf(job), 1); job.done(503, { error: 'busy' }); }
    const free = Math.max(pauseTo, sent.length >= perMinute ? sent[0] + 60_000 : 0);
    while (line.length && busy < atOnce && free <= now && sent.length < perMinute) {
      const job = line.splice(Math.max(0, line.findIndex((j) => j.kind === 'talk')), 1)[0];
      busy++; sent.push(now);
      ask(job).finally(() => { busy--; next(); });
    }
    if (line.length) wake = setTimeout(next, Math.max(20, Math.min(...line.map((j) => j.until), free > now ? free : Infinity) - now));
  }

  async function ask(job) {
    try {
      const res = await fetch(`${server}/api/npc/chat`, { method: 'POST', redirect: 'error', body: job.body, signal: AbortSignal.timeout(timeout),
        headers: { 'content-type': 'application/json', ...(key && signed(key, job.body)) } });
      share = res.headers.get('x-npc-share') ?? share;
      if (res.status === 429) { pauseTo = Date.now() + 1000 * Math.min(60, Number(res.headers.get('retry-after')) || 60); return job.done(503, { error: 'limit' }); }
      if (!res.ok) return job.done(res.status === 422 || res.status === 413 ? 400 : 503, { error: `server ${res.status}` });
      const said = await res.json();
      // The server answers 200 with a stage direction when the model is down. That is nobody's own words.
      if (said.provider === 'none' || !said.response?.trim()) return job.done(503, { error: 'silent' });
      job.done(200, { response: said.response, npc_id: said.npc_id, ms: Date.now() - job.since });
    } catch (e) { job.done(503, { error: e.name === 'TimeoutError' ? 'slow' : 'unreachable' }); }
  }

  const http = createServer((req, res) => {
    const done = (status, body) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
    };
    const port = http.address()?.port;
    // A web page open on this PC could try to use the relay too. Browsers send Origin, and cannot send x-tv-life without asking first, which is never granted.
    if (req.headers.origin || ![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return done(403, { error: 'not for browsers' });
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/health') return done(200, { ok: true, name: 'npc-relay', signs: !!key, share, busy, waiting: line.length, ...count });
    if (req.method !== 'POST' || url.pathname !== '/chat') return done(404, { error: 'no such thing' });
    if (req.headers['x-tv-life'] !== '1') return done(403, { error: 'x-tv-life is missing' });
    last = Date.now();
    const parts = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= BODY_MAX) parts.push(c); });
    req.on('end', () => {
      if (size > BODY_MAX) return done(413, { error: 'too long' });
      let asked;
      try { asked = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return done(400, { error: 'not JSON' }); }
      if (typeof asked?.message !== 'string') return done(400, { error: 'message is missing' });
      if (line.length >= most) return count.refused++, done(503, { error: 'busy' });
      const kind = url.searchParams.get('for') === 'talk' ? 'talk' : 'life', since = Date.now();
      const body = JSON.stringify(Object.fromEntries(FIELDS.filter((f) => asked[f] !== undefined).map((f) => [f, asked[f]])));
      const job = { kind, body, since, until: since + wait[kind], done: (status, answer) => { count[status === 200 ? 'answered' : 'silent']++; done(status, answer); } };
      // Nobody listens any more: the player walked on, or the game was closed.
      res.on('close', () => { const i = line.indexOf(job); if (!res.writableEnded && i >= 0) line.splice(i, 1); });
      line.push(job); next();
    });
  });
  return { http, idle: () => (busy || line.length ? 0 : Date.now() - last), stop: () => { clearTimeout(wake); http.closeAllConnections(); http.close(); } };
}

async function main() {
  const args = process.argv.slice(2), of = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
  const folder = of('--keys'), port = Number(of('--port') ?? PORT), idle = Number(of('--idle') ?? 20) * 60_000, server = of('--server') ?? SERVER;
  if (args.length && !(folder && args[0] === 'public')) { console.error('node relay.mjs [--keys <folder outside every project> [public]] [--idle <minutes>]'); process.exit(2); }
  const key = folder ? keyIn(folder) : null;
  if (args[0] === 'public') return console.log(publicHalf(key));
  const it = relay({ key, server });
  it.http.on('error', async (e) => {
    const other = e.code === 'EADDRINUSE' && await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json()).catch(() => null);
    if (other?.name === 'npc-relay') { console.log('It already runs.'); process.exit(0); }
    console.error(`Port ${port}: ${e.code}`); process.exit(1);
  });
  it.http.listen(port, '127.0.0.1', () => console.log(`Listening on http://127.0.0.1:${port}`));
  // Nothing stays behind after the game is closed.
  setInterval(() => { if (it.idle() > idle) { it.stop(); process.exit(0); } }, 15_000);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
