import test from 'node:test';
import assert from 'node:assert/strict';
import { Desk } from '../public/engine/desk.js';
import { study } from '../public/engine/agent.js';
import { SimFeed, seeded } from '../public/engine/sim.js';
import { scoreHeadline } from '../public/engine/news.js';

const three = ['AAA', 'BBB', 'CCC'].map((symbol) => ({ symbol, name: symbol }));
function rig() {
  let ts = 1_000_000;
  const desk = new Desk({ instruments: three, simulated: true, now: () => ts });
  const price = (AAA, BBB = 10000, CCC = 10000, news = []) => {
    ts += 1000;
    const q = (price) => ({ price, prevClose: 10000, ts });
    desk.apply({ quotes: { AAA: q(AAA), BBB: q(BBB), CCC: q(CCC) }, news: news.map((n) => ({ ts, id: `n${ts}`, symbols: ['AAA'], ...n })) });
  };
  price(10000);
  return { desk, price, wait: (ms) => (ts += ms) };
}
const keys = (desk) => desk.alerts.map((a) => a.key);

test('warns at the limit, once while the price hovers, and again after a recovery', () => {
  const { desk, price } = rig();
  price(9510);
  assert.deepEqual(keys(desk), []);
  for (let i = 0; i < 20; i++) price(i % 2 ? 9510 : 9490);
  assert.deepEqual(keys(desk), ['drop:AAA']);
  assert.equal(desk.journal.length, 1);
  price(9900);
  assert.deepEqual(keys(desk), []);
  price(9400);
  assert.equal(desk.journal.length, 2);
});

test('a dismissed warning stays away until it recovers and happens again', () => {
  const { desk, price } = rig();
  price(9400);
  desk.dismiss({ key: 'drop:AAA' });
  price(9300);
  assert.deepEqual(keys(desk), []);
  price(10000);
  price(9400);
  assert.deepEqual(keys(desk), ['drop:AAA']);
});

test('warns when the whole list falls', () => {
  const { desk, price } = rig();
  price(9600, 9600, 9600);
  assert.deepEqual(keys(desk), ['market']);
});

test('fresh bad news warns, and fades after an hour; old and good news do not', () => {
  const { desk, price, wait } = rig();
  price(10000, 10000, 10000, [{ headline: 'A beats forecasts' }, { id: 'old', headline: 'A fraud investigation', ts: -1e9 }]);
  assert.deepEqual(keys(desk), []);
  price(10000, 10000, 10000, [{ id: 'x', headline: 'Regulators open fraud investigation into A' }]);
  assert.deepEqual(keys(desk), ['news:x']);
  wait(61 * 60_000);
  price(10001);
  assert.deepEqual(keys(desk), []);
});

test('study works out changes, range and worst fall', () => {
  const f = study([...Array(230).fill(10000), 12000, 9000, ...Array(20).fill(10000)], 11000);
  assert.ok(Math.abs(f.year - 10) < 1e-9 && Math.abs(f.week - 10) < 1e-9);
  assert.equal(f.high, 12000);
  assert.equal(Math.round(f.worst), -25);
  assert.ok(f.ahead.low < 11000 && f.ahead.high > 11000);
  assert.equal(study([1, 2], 3), null);
});

test('list, limits and dismissals survive a restart', () => {
  const { desk, price } = rig();
  desk.configure({ dropPct: 4 });
  price(9500);
  desk.dismiss({ key: 'drop:AAA' });
  const again = new Desk({ instruments: three, simulated: true, saved: JSON.parse(JSON.stringify(desk)) });
  again.apply({});
  assert.equal(again.settings.dropPct, 4);
  assert.equal(again.quotes.AAA.price, 9500);
  assert.deepEqual(again.alerts, []);
  assert.throws(() => desk.configure({ dropPct: 0 }), RangeError);
});

test('headline scores', () => {
  assert.ok(scoreHeadline('Acme beats profit forecasts') > 0.5);
  assert.ok(scoreHeadline('Acme faces fraud probe') <= -0.5);
  assert.ok(scoreHeadline('Acme denies fraud') > 0);
  assert.equal(scoreHeadline('Acme constructor holds meeting'), 0);
});

test('over a long simulated run the live range is right roughly 80% of the time', () => {
  const feed = new SimFeed({ random: seeded(7) });
  let ts = 0;
  const desk = new Desk({ instruments: feed.instruments, simulated: true, now: () => ts });
  for (let i = 0; i < 6000; i++) desk.apply(feed.step((ts += 1000)));
  const { made, inRange } = desk.forecaster.score;
  assert.ok(inRange / made > 0.7 && inRange / made < 0.9, `${inRange / made}`);
});

test('a simulated crash raises the market warning', () => {
  const feed = new SimFeed({ random: seeded(3) });
  let ts = 0;
  const desk = new Desk({ instruments: feed.instruments, simulated: true, now: () => ts });
  feed.crash();
  for (let i = 0; i < 60; i++) desk.apply(feed.step((ts += 1000)));
  assert.ok(keys(desk).includes('market'));
});
