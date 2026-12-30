// Ties the watch list, the agent and a price feed together. Runs on the server or in a browser.
import { Forecaster, checkSettings, findAlerts, study, brief, overview, DEFAULTS } from './agent.js';
import { scoreHeadline } from './news.js';

const HISTORY = 240;
const ALARM_SCORE = -0.5;
const NEWS_FRESH_MS = 60 * 60 * 1000;

// A mistake by the user, safe to show to them.
export class InputError extends Error {}

export class Desk {
  constructor({ instruments, simulated, saved, maxAgeMs = Infinity, now = Date.now }) {
    this.simulated = simulated;
    this.maxAgeMs = maxAgeMs;
    this.now = now;
    this.settings = { ...DEFAULTS, ...saved?.settings };
    this.forecaster = new Forecaster();
    this.journal = saved?.journal ?? [];
    this.news = saved?.news ?? [];
    this.alarms = saved?.alarms ?? {}; // symbol -> latest fresh bad headline
    this.dismissed = new Set(saved?.dismissed);
    this.raised = new Set(saved?.raised);
    this.alerts = [];
    this.feedError = null;
    this.movers = []; // big moves elsewhere in the market: [{ symbol, name, price, today }]
    this.quotes = {};
    for (const i of instruments) this.watch(i, saved?.quotes?.[i.symbol]);
  }

  watch({ symbol, name }, q) {
    this.quotes[symbol] = { price: null, prevClose: null, ts: 0, history: [], daily: [], ...q, name };
    for (const p of this.quotes[symbol].history) this.forecaster.observe(symbol, p);
  }

  unwatch(symbol) {
    if (!Object.hasOwn(this.quotes, symbol)) throw new InputError('That stock is not on your list.');
    if (Object.keys(this.quotes).length === 1) throw new InputError('Keep at least one stock on your list.');
    delete this.quotes[symbol];
    delete this.alarms[symbol];
    delete this.forecaster.stats[symbol];
    this.#check();
  }

  // batch: { quotes: { SYM: { price, prevClose, ts } }, daily: { SYM: [closes] }, news: [{ id, headline, symbols, ts, source, url }] }
  apply(batch) {
    if (batch.movers) this.movers = batch.movers;
    for (const [symbol, closes] of Object.entries(batch.daily ?? {})) if (this.quotes[symbol]) this.quotes[symbol].daily = closes;
    for (const item of batch.news ?? []) this.#hear(item);
    for (const [symbol, next] of Object.entries(batch.quotes ?? {})) {
      const q = this.quotes[symbol];
      if (!q || !Number.isSafeInteger(next.price) || next.price < 1) continue;
      if (next.prevClose) q.prevClose = next.prevClose;
      if (next.ts <= q.ts) continue; // no new trade, e.g. the market is closed
      q.price = next.price;
      q.ts = next.ts;
      q.history.push(next.price);
      if (q.history.length > HISTORY) q.history.shift();
      this.forecaster.observe(symbol, next.price);
    }
    this.#check();
  }

  #hear(raw) {
    if (this.news.some((n) => n.id === raw.id)) return;
    const item = { ...raw, score: scoreHeadline(raw.headline) };
    this.news.push(item);
    this.news.sort((a, b) => b.ts - a.ts);
    this.news.length = Math.min(this.news.length, 100);
    if (this.now() - item.ts > NEWS_FRESH_MS) return; // old news is already in the price
    for (const symbol of item.symbols) {
      if (!Object.hasOwn(this.quotes, symbol)) continue;
      this.forecaster.hearNews(symbol, item.score);
      if (item.score <= ALARM_SCORE) this.alarms[symbol] = { id: item.id, headline: item.headline, ts: item.ts };
    }
  }

  #check() {
    for (const [s, a] of Object.entries(this.alarms)) if (this.now() - a.ts > NEWS_FRESH_MS) delete this.alarms[s];
    const stocks = Object.entries(this.quotes).map(([symbol, q]) => ({ symbol, ...q }));
    const found = findAlerts({ stocks, alarms: this.alarms, settings: this.settings, raised: this.raised });
    for (const a of found) if (!this.raised.has(a.key)) this.#log(a.text);
    this.raised = new Set(found.map((a) => a.key));
    for (const key of this.dismissed) if (!this.raised.has(key)) this.dismissed.delete(key); // may warn again next time
    this.alerts = found.filter((a) => !this.dismissed.has(a.key));
  }

  dismiss({ key }) {
    if (!this.raised.has(key)) return;
    this.dismissed.add(key);
    this.#check();
  }

  configure(input) {
    this.settings = checkSettings(input, this.settings);
    this.#check();
  }

  #log(text) {
    this.journal.unshift({ text, ts: this.now() });
    this.journal.length = Math.min(this.journal.length, 100);
  }

  snapshot() {
    const stocks = Object.entries(this.quotes).map(([symbol, q]) => {
      const facts = study(q.daily, q.price);
      const latest = this.news.find((n) => n.symbols.includes(symbol));
      return {
        symbol, ...q, facts, stale: this.now() - q.ts > this.maxAgeMs, forecast: this.forecaster.forecast(symbol),
        brief: brief({ symbol, ...q, facts, latest }),
      };
    });
    return {
      simulated: this.simulated, feedError: this.feedError, stocks, overview: overview(stocks, this.news.slice(0, 60)),
      movers: this.movers.filter((m) => !this.quotes[m.symbol]).slice(0, 6), settings: this.settings, alerts: this.alerts,
      journal: this.journal.slice(0, 40), news: this.news.slice(0, 60), score: this.forecaster.score,
    };
  }

  toJSON() {
    const { settings, journal, news, alarms, quotes, dismissed, raised } = this;
    return { version: 2, settings, journal, news, alarms, quotes, dismissed: [...dismissed], raised: [...raised] };
  }
}

export const usd = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
