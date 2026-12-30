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

test('looks up, watches and removes stocks, and rejects bad input', async (t) => {
  const feed = {
    add: async (s) => (s === 'AAPL' ? { symbol: s, name: s } : null),
    remove: () => {},
    poll: async () => ({ quotes: { AAPL: { price: 20000, prevClose: 19000, ts: Date.now() } } }),
  };
  const { desk, base } = await up(t, { feed });
  assert.equal((await post(`${base}/api/watch`, { symbol: ' aapl ' })).status, 200);
  assert.equal(desk.quotes.AAPL.price, 20000);
  for (const symbol of ['ZZZZ', 'constructor', '../x', 5]) assert.equal((await post(`${base}/api/watch`, { symbol })).status, 400);
  assert.equal((await post(`${base}/api/unwatch`, { symbol: 'AAPL' })).status, 200);
  assert.equal(desk.quotes.AAPL, undefined);
  assert.equal((await post(`${base}/api/unwatch`, { symbol: 'toString' })).status, 400);
  assert.equal((await post(`${base}/api/settings`, { dropPct: 0 })).status, 400);
  assert.equal((await post(`${base}/api/settings`, null)).status, 400);
  assert.equal((await post(`${base}/api/crash`, {})).status, 404);
});

test('refuses other sites, other host names and paths outside public', async (t) => {
  const { base, port } = await up(t);
  assert.equal((await post(`${base}/api/settings`, {}, { origin: 'https://evil.example' })).status, 403);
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

test('XAU follows gold through the GLD fund', async () => {
  const fetch = async () => ({ ok: true, json: async () => ({ GLD: { latestTrade: { p: 1, t: '2026-01-05T15:00:00Z' } } }) });
  const feed = new AlpacaFeed({ key: 'k', secret: 's', symbols: ['XAU', 'GLD', 'AAPL'], fetch });
  assert.deepEqual(feed.symbols, ['GLD', 'AAPL']);
  assert.deepEqual(await feed.add('XAU'), { symbol: 'GLD', name: 'Gold, via the GLD fund' });
});

test('Alpaca answers are converted, and a news failure keeps prices flowing', async () => {
  const fake = async (url) => url.includes('/movers')
    ? { ok: true, json: async () => ({ gainers: [{ symbol: 'UPUP', price: 9.5, percent_change: 20 }, { symbol: 'PENY', price: 0.2, percent_change: 300 }], losers: [{ symbol: 'DOWN', price: 50, percent_change: -30 }] }) }
    : url.includes('/news')
    ? { ok: false, status: 500 }
    : url.includes('/bars')
      ? { ok: true, json: async () => url.includes('page_token') ? { bars: { AAPL: [{ t: '2020-01-03T05:00:00Z', c: 11 }, { t: '2999-01-01T05:00:00Z', c: 12 }] } } : { bars: { AAPL: [{ t: '2020-01-02T05:00:00Z', c: 10 }] }, next_page_token: 'p2' } }
    : { ok: true, json: async () => ({ AAPL: { latestTrade: { p: 201.235, t: '2026-01-05T15:00:00.123456789Z' }, prevDailyBar: { c: 200 } }, X: null }) };
  const batch = await new AlpacaFeed({ key: 'k', secret: 's', symbols: ['AAPL'], fetch: fake }).poll();
  assert.deepEqual(batch.quotes, { AAPL: { price: 20124, prevClose: 20000, ts: Date.parse('2026-01-05T15:00:00.123Z') } });
  assert.deepEqual(batch.movers.map((m) => m.symbol), ['DOWN', 'UPUP']);
  assert.deepEqual(batch.daily, { AAPL: [1000, 1100] });
  assert.equal(batch.errors.length, 1);
});
