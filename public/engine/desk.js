// Ties the account, the agent and a price feed together. Runs on the server or in a browser.
import { Ledger, OrderError } from './ledger.js';
import { Forecaster, Guard, checkSettings, HORIZON } from './agent.js';
import { scoreHeadline } from './news.js';

const HISTORY = 240;
const ALARM_SCORE = -0.5;
const NEWS_FRESH_MS = 60 * 60 * 1000;
const JUMP = 0.35; // a one-step move this big is more likely a share split or bad data

export class Desk {
  constructor({ instruments, simulated, saved, maxAgeMs = Infinity, now = Date.now }) {
    this.simulated = simulated;
    this.maxAgeMs = maxAgeMs;
    this.now = now;
    this.ledger = new Ledger(saved?.ledger);
    this.guard = new Guard(saved?.guard);
    this.forecaster = new Forecaster();
    this.journal = saved?.journal ?? [];
    this.news = saved?.news ?? [];
    this.alarms = saved?.alarms ?? {};
    this.actions = [];
    this.feedError = null;
    this.quotes = {};
    for (const { symbol, name } of instruments) {
      const q = saved?.quotes?.[symbol];
      this.quotes[symbol] = { name, price: q?.price ?? null, prevClose: q?.prevClose ?? null, ts: q?.ts ?? 0, history: q?.history ?? [] };
      for (const p of this.quotes[symbol].history) this.forecaster.observe(symbol, p);
    }
    // Keep showing anything still held, even if it was dropped from the watch list.
    for (const symbol of Object.keys(this.ledger.positions)) {
      this.quotes[symbol] ??= { name: symbol, history: [], prevClose: null, price: null, ts: 0, ...saved?.quotes?.[symbol] };
    }
  }

  // batch: { quotes: { SYM: { price, prevClose, ts } }, news: [{ id, headline, symbols, ts, source, url }] }
  apply(batch) {
    for (const item of batch.news ?? []) this.#hear(item);
    for (const [symbol, next] of Object.entries(batch.quotes ?? {})) {
      const q = this.quotes[symbol];
      if (!q || !Number.isSafeInteger(next.price) || next.price < 1) continue;
      if (next.prevClose) q.prevClose = next.prevClose;
      if (next.ts <= q.ts) continue; // no new trade, e.g. the market is closed
      const position = this.ledger.positions[symbol];
      if (q.price && Math.abs(next.price / q.price - 1) > JUMP && position && !this.guard.suspect[symbol]) {
        this.guard.suspect[symbol] = true;
        this.#log('warn', `${symbol} jumped from ${usd(q.price)} to ${usd(next.price)} in one step. That can be a share split or bad data, so I will not sell it without asking.`);
      }
      q.price = next.price;
      q.ts = next.ts;
      q.history.push(next.price);
      if (q.history.length > HISTORY) q.history.shift();
      if (position) position.peak = Math.max(position.peak, next.price);
      this.forecaster.observe(symbol, next.price);
    }
    this.#protect();
  }

  #hear(raw) {
    if (this.news.some((n) => n.id === raw.id)) return;
    const item = { ...raw, symbols: raw.symbols.filter((s) => this.quotes[s]), score: scoreHeadline(raw.headline) };
    this.news.push(item);
    this.news.sort((a, b) => b.ts - a.ts);
    this.news.length = Math.min(this.news.length, 60);
    if (this.now() - item.ts > NEWS_FRESH_MS) return; // old news is already in the price
    for (const symbol of item.symbols) {
      this.forecaster.hearNews(symbol, item.score);
      if (item.score <= ALARM_SCORE) this.alarms[symbol] = { id: item.id, headline: item.headline, ts: item.ts };
    }
  }

  value() {
    return this.ledger.cash + this.#holdings().reduce((sum, h) => sum + h.qty * h.price, 0);
  }

  #holdings() {
    return Object.entries(this.ledger.positions).map(([symbol, p]) => ({
      symbol, ...p, price: this.quotes[symbol].price ?? Math.round(p.cost / p.qty),
    }));
  }

  #stale(symbol) {
    return this.now() - this.quotes[symbol].ts > this.maxAgeMs;
  }

  #protect() {
    for (const [s, a] of Object.entries(this.alarms)) if (this.now() - a.ts > NEWS_FRESH_MS) delete this.alarms[s];
    const holdings = this.#holdings();
    const forecasts = Object.fromEntries(holdings.map((h) => [h.symbol, this.forecaster.forecast(h.symbol)]));
    const before = new Set(this.actions.map((a) => a.key));
    this.actions = this.guard.assess({ holdings, value: this.value(), forecasts, alarms: this.alarms });
    const { mode } = this.guard.settings;
    for (const action of [...this.actions]) {
      if (action.auto && !action.sells.some((s) => this.#stale(s.symbol))) this.#execute(action, 'agent');
      else if (!before.has(action.key)) this.#log(mode === 'watch' ? 'warn' : 'ask', action.reason);
    }
  }

  #execute(action, by) {
    for (const { symbol, qty } of action.sells) {
      const o = this.ledger.sell(symbol, qty, this.quotes[symbol].price, { by, ts: this.now() });
      this.#log('sell', `Sold ${qty} ${symbol} at ${usd(o.price)}. ${by === 'agent' ? action.reason : 'You approved it.'}`);
    }
    this.guard.done(action, this.value());
    this.actions = this.actions.filter((a) => a !== action);
  }

  order({ side, symbol, qty }) {
    if (typeof symbol !== 'string' || !Object.hasOwn(this.quotes, symbol)) throw new OrderError('Unknown stock.');
    if (side !== 'buy' && side !== 'sell') throw new OrderError('Choose buy or sell.');
    const q = this.quotes[symbol];
    if (q.price && this.#stale(symbol)) throw new OrderError('The last price is too old to trade on. The market is probably closed.');
    const isNew = !this.ledger.positions[symbol];
    const o = this.ledger[side](symbol, qty, q.price, { by: 'you', ts: this.now() });
    // You bought knowing the news so far, so only later headlines should raise an alarm.
    if (isNew && this.alarms[symbol]) this.guard.handledNews[symbol] = this.alarms[symbol].id;
    this.#log(side, `You ${side === 'buy' ? 'bought' : 'sold'} ${qty} ${symbol} at ${usd(o.price)}.`);
    this.#protect();
    return o;
  }

  decide({ key, approve }) {
    const action = this.actions.find((a) => a.key === key);
    if (!action) throw new OrderError('That suggestion is no longer needed.');
    if (approve === true) {
      if (action.sells.some((s) => this.#stale(s.symbol))) throw new OrderError('The last price is too old to trade on. The market is probably closed.');
      this.#execute(action, 'you');
    } else {
      this.guard.snooze(action);
      this.actions = this.actions.filter((a) => a !== action);
      this.#log('note', `You kept ${action.kind === 'floor' ? 'everything' : action.sells[0].symbol}. ${action.kind === 'news' ? 'I will speak up if there is more bad news.' : 'I will check again soon.'}`);
    }
  }

  configure(input) {
    const before = this.guard.settings.mode;
    this.guard.settings = checkSettings(input, this.guard.settings);
    const { mode } = this.guard.settings;
    if (mode !== before) {
      this.#log('note', { watch: 'Now only warning you.', ask: 'Now asking before I sell.', auto: 'Now selling on my own when a limit is hit.' }[mode]);
    }
    this.#protect();
  }

  #log(kind, text) {
    this.journal.unshift({ kind, text, ts: this.now() });
    this.journal.length = Math.min(this.journal.length, 100);
  }

  snapshot() {
    const stocks = Object.entries(this.quotes).map(([symbol, q]) => ({
      symbol, ...q, stale: this.#stale(symbol), mood: this.forecaster.newsMood(symbol), forecast: this.forecaster.forecast(symbol),
    }));
    const { cash, realized, startCash, orders } = this.ledger;
    return {
      simulated: this.simulated, feedError: this.feedError, horizon: HORIZON, ts: this.now(),
      stocks, holdings: this.#holdings(), value: this.value(), high: this.guard.high, cash, realized, startCash,
      orders: orders.slice(0, 30), settings: this.guard.settings, actions: this.actions,
      journal: this.journal.slice(0, 40), news: this.news.slice(0, 30), score: this.forecaster.score,
    };
  }

  toJSON() {
    const { ledger, guard, journal, news, alarms, quotes } = this;
    return { version: 1, ledger, guard, journal, news, alarms, quotes };
  }
}

export const usd = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
