import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server/index.js';
import { AlpacaFeed } from '../server/alpaca.js';
import { Desk } from '../public/engine/desk.js';
import { SimFeed } from '../public/engine/sim.js';

async function up(t, options = {}) {
  const feed = new SimFeed();
  const desk = new Desk({ instruments: feed.instruments, simulated: true });
  desk.apply(feed.step());
  const { server } = createServer({ desk, ...options });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { desk, base: `http://127.0.0.1:${server.address().port}`, port: server.address().port };
}
const post = (url, body, headers = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('buys through the API and rejects bad input', async (t) => {
  const { desk, base } = await up(t);
  assert.equal((await post(`${base}/api/order`, { side: 'buy', symbol: 'HALO', qty: 2 })).status, 200);
  assert.equal(desk.ledger.positions.HALO.qty, 2);
  for (const bad of [{ side: 'buy', symbol: 'constructor', qty: 1 }, { side: 'toJSON', symbol: 'HALO', qty: 1 }, { side: 'sell', symbol: 'HALO', qty: 3 }, null]) {
    assert.equal((await post(`${base}/api/order`, bad)).status, 400);
  }
  assert.equal((await post(`${base}/api/settings`, { stopPct: 0 })).status, 400);
  assert.equal((await post(`${base}/api/crash`, {})).status, 404);
});

test('refuses other sites, other host names and paths outside public', async (t) => {
  const { base, port } = await up(t);
  assert.equal((await post(`${base}/api/order`, {}, { origin: 'https://evil.example' })).status, 403);
  const status = (path, host) => new Promise((r) => http.get({ port, path, headers: { host } }, (res) => { res.resume(); r(res.statusCode); }));
  assert.equal(await status('/', 'evil.example'), 403);
  assert.equal(await status('/..%2fpackage.json', 'localhost'), 404);
  assert.equal(await status('/..%2fserver%2findex.js', 'localhost'), 404);
  assert.equal(await status('/%', 'localhost'), 400);
});

test('password protects everything when set', async (t) => {
  const { base } = await up(t, { password: 'pw:1' });
  assert.equal((await fetch(base)).status, 401);
  const authorization = `Basic ${Buffer.from('me:pw:1').toString('base64')}`;
  assert.equal((await fetch(base, { headers: { authorization } })).status, 200);
});

test('Alpaca answers are converted, and a news failure keeps prices flowing', async () => {
  const fake = async (url) => String(url).includes('/news')
    ? { ok: false, status: 500 }
    : { ok: true, json: async () => ({ AAPL: { latestTrade: { p: 201.235, t: '2026-01-05T15:00:00.123456789Z' }, prevDailyBar: { c: 200 } }, X: null }) };
  const batch = await new AlpacaFeed({ key: 'k', secret: 's', symbols: ['AAPL'], fetch: fake }).poll();
  assert.deepEqual(batch.quotes, { AAPL: { price: 20124, prevClose: 20000, ts: Date.parse('2026-01-05T15:00:00.123Z') } });
  assert.equal(batch.errors.length, 1);
});
