import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger } from '../public/engine/ledger.js';
import { Desk } from '../public/engine/desk.js';
import { SimFeed, seeded } from '../public/engine/sim.js';
import { scoreHeadline } from '../public/engine/news.js';

const two = [{ symbol: 'AAA', name: 'A' }, { symbol: 'BBB', name: 'B' }];
function rig(mode, extra = {}) {
  let ts = 1_000_000;
  const desk = new Desk({ instruments: two, simulated: true, now: () => ts, ...extra });
  const price = (AAA, BBB = 10000, news = []) => {
    ts += 1000;
    desk.apply({ quotes: { AAA: { price: AAA, ts }, BBB: { price: BBB, ts } }, news: news.map((n) => ({ ts, id: `n${ts}`, symbols: ['AAA'], ...n })) });
  };
  price(10000);
  desk.configure({ mode });
  return { desk, price, wait: (ms) => (ts += ms) };
}

test('ledger keeps cash, cost and gains exact', () => {
  const l = new Ledger(null, 100_000);
  l.buy('A', 3, 3333);
  l.sell('A', 1, 4000);
  l.sell('A', 2, 3000);
  assert.equal(l.cash, 100_000 - 9999 + 4000 + 6000);
  assert.equal(l.realized, l.cash - 100_000);
  assert.deepEqual(l.positions, {});
});

test('ledger refuses impossible orders and changes nothing', () => {
  const l = new Ledger(null, 1000);
  for (const q of [0, -1, 1.5, NaN, '1', null]) assert.throws(() => l.buy('A', q, 100));
  assert.throws(() => l.buy('A', 11, 100), /afford 10/);
  assert.throws(() => l.sell('A', 1, 100), /only hold 0/);
  assert.equal(l.cash, 1000);
});

test('auto mode sells when the stop is hit, measured from the peak', () => {
  const { desk, price } = rig('auto');
  desk.order({ side: 'buy', symbol: 'AAA', qty: 100 });
  price(12000);
  price(11100);
  assert.equal(desk.ledger.positions.AAA.qty, 100);
  price(11000);
  assert.equal(desk.ledger.positions.AAA, undefined);
  assert.equal(desk.ledger.orders[0].by, 'agent');
});

test('ask mode waits for approval, and withdraws if the price recovers', () => {
  const { desk, price } = rig('ask');
  desk.order({ side: 'buy', symbol: 'AAA', qty: 100 });
  price(9000);
  assert.equal(desk.actions[0].key, 'stop:AAA');
  assert.equal(desk.ledger.positions.AAA.qty, 100);
  price(9800);
  assert.equal(desk.actions.length, 0);
  price(9000);
  desk.decide({ key: 'stop:AAA', approve: false });
  price(8900);
  assert.equal(desk.actions.length, 0);
  assert.throws(() => desk.decide({ key: 'stop:AAA', approve: true }), /no longer/);
});

test('approving sells, and warn-only mode never does', () => {
  for (const mode of ['ask', 'watch']) {
    const { desk, price } = rig(mode);
    desk.order({ side: 'buy', symbol: 'AAA', qty: 100 });
    price(9000);
    assert.equal(desk.ledger.positions.AAA.qty, 100);
    if (mode === 'ask') {
      desk.decide({ key: 'stop:AAA', approve: true });
      assert.equal(desk.ledger.positions.AAA, undefined);
    }
  }
});

test('account limit moves everything to cash', () => {
  const { desk, price } = rig('auto');
  desk.configure({ stopPct: 50 });
  desk.order({ side: 'buy', symbol: 'AAA', qty: 390 });
  desk.order({ side: 'buy', symbol: 'BBB', qty: 390 });
  price(8500, 8500);
  assert.deepEqual(desk.ledger.positions, {});
});

test('bad news halves a holding once per headline', () => {
  const { desk, price } = rig('auto');
  desk.order({ side: 'buy', symbol: 'AAA', qty: 100 });
  for (let i = 0; i < 30; i++) price(10000 + (i % 2) * 10);
  price(9990, 10000, [{ headline: 'Regulators open fraud investigation into A' }]);
  assert.equal(desk.ledger.positions.AAA.qty, 50);
  price(9980);
  assert.equal(desk.ledger.positions.AAA.qty, 50);
});

test('a share-split-sized jump is never sold automatically', () => {
  const { desk, price } = rig('auto');
  desk.order({ side: 'buy', symbol: 'AAA', qty: 300 });
  price(5000);
  assert.equal(desk.ledger.positions.AAA.qty, 300);
  assert.equal(desk.actions.length, 1);
});

test('stale prices block trades by you and the agent', () => {
  const { desk, price, wait } = rig('auto', { maxAgeMs: 60_000 });
  desk.order({ side: 'buy', symbol: 'AAA', qty: 100 });
  price(9300);
  wait(120_000);
  desk.configure({ stopPct: 5 });
  assert.equal(desk.ledger.positions.AAA.qty, 100);
  assert.throws(() => desk.order({ side: 'sell', symbol: 'AAA', qty: 1 }), /too old/);
  price(9300);
  assert.equal(desk.ledger.positions.AAA, undefined);
});

test('account, limits and prices survive a restart', () => {
  const { desk, price } = rig('ask');
  desk.order({ side: 'buy', symbol: 'AAA', qty: 7 });
  price(10500);
  const again = new Desk({ instruments: two, simulated: true, saved: JSON.parse(JSON.stringify(desk)) });
  assert.equal(again.value(), desk.value());
  assert.deepEqual(again.ledger.positions, desk.ledger.positions);
  assert.deepEqual(again.guard.settings, desk.guard.settings);
});

test('headline scores', () => {
  assert.ok(scoreHeadline('Acme beats profit forecasts') > 0.5);
  assert.ok(scoreHeadline('Acme faces fraud probe') <= -0.5);
  assert.ok(scoreHeadline('Acme denies fraud') > 0);
  assert.equal(scoreHeadline('Acme constructor holds meeting'), 0);
});

test('over a long simulated run: range is roughly 80% right and the agent never buys', () => {
  const feed = new SimFeed({ random: seeded(7) });
  let ts = 0;
  const desk = new Desk({ instruments: feed.instruments, simulated: true, now: () => ts });
  for (let i = 0; i < 6000; i++) desk.apply(feed.step((ts += 1000)));
  const { made, inRange, direction } = desk.forecaster.score;
  console.log(`range ${(inRange / made).toFixed(3)} direction ${(direction / made).toFixed(3)} of ${made}`);
  assert.ok(inRange / made > 0.7 && inRange / made < 0.9);
  assert.equal(desk.ledger.orders.length, 0);
});

test('in the simulated crash, protection loses less than doing nothing', () => {
  const run = (mode) => {
    const feed = new SimFeed({ random: seeded(3) });
    let ts = 0;
    const desk = new Desk({ instruments: feed.instruments, simulated: true, now: () => ts });
    const step = () => desk.apply(feed.step((ts += 1000)));
    for (let i = 0; i < 100; i++) step();
    desk.configure({ mode });
    for (const symbol of ['HALO', 'VOLT', 'TERN']) desk.order({ side: 'buy', symbol, qty: 120 });
    feed.crash();
    for (let i = 0; i < 80; i++) step();
    return desk.value();
  };
  assert.ok(run('auto') > run('watch'));
});

test('a price hovering at the limit raises one alert, not many', () => {
  const { desk, price } = rig('ask');
  desk.order({ side: 'buy', symbol: 'AAA', qty: 100 });
  for (let i = 0; i < 20; i++) price(i % 2 ? 9210 : 9190);
  assert.equal(desk.journal.filter((j) => j.kind === 'ask').length, 1);
});

test('headlines from before you bought do not trigger a sale', () => {
  const { desk, price } = rig('auto');
  for (let i = 0; i < 30; i++) price(10000 + (i % 2) * 10);
  price(9990, 10000, [{ headline: 'Regulators open fraud investigation into A' }]);
  desk.order({ side: 'buy', symbol: 'AAA', qty: 100 });
  price(9980);
  assert.equal(desk.ledger.positions.AAA.qty, 100);
});
