// The agent. It does two jobs:
//   1. Forecast: a likely price range for each stock, scored against what then happened.
//   2. Protect: spot danger in your holdings and sell, ask or warn, depending on mode.
// It can only ever reduce risk. There is no code path here that buys.

export const HORIZON = 60; // forecast length, in price updates
const SNOOZE = 120; // price updates to wait after "keep for now"
const NEWS_FADE = 0.985; // how much of a headline's weight survives each update
const Z80 = 1.2816; // 80% of a normal distribution lies within +-1.2816 sd

export const LIMITS = {
  stopPct: [2, 50],
  floorPct: [2, 50],
  maxWeightPct: [5, 100],
};
export const MODES = ['watch', 'ask', 'auto'];
export const DEFAULTS = { mode: 'ask', stopPct: 8, floorPct: 10, maxWeightPct: 40 };

export function checkSettings(input, current) {
  const next = { ...current };
  if (input.mode !== undefined) {
    if (!MODES.includes(input.mode)) throw new RangeError('Unknown agent mode.');
    next.mode = input.mode;
  }
  for (const [key, [lo, hi]] of Object.entries(LIMITS)) {
    if (input[key] === undefined) continue;
    const n = input[key];
    if (typeof n !== 'number' || !(n >= lo && n <= hi)) throw new RangeError(`Enter a limit from ${lo}% to ${hi}%.`);
    next[key] = n;
  }
  return next;
}

// Chance that a standard normal value is below x (Abramowitz & Stegun 26.2.17).
function phi(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const tail =
    0.3989423 * Math.exp((-x * x) / 2) *
    t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - tail : tail;
}

export class Forecaster {
  constructor() {
    this.stats = {};
    this.score = { made: 0, direction: 0, inRange: 0 };
  }

  #of(symbol) {
    return (this.stats[symbol] ??= { last: null, n: 0, drift: 0, variance: 0, news: 0, open: null });
  }

  observe(symbol, price) {
    const s = this.#of(symbol);
    if (s.last) {
      const r = Math.log(price / s.last);
      s.n += 1;
      const a = Math.max(0.03, 1 / s.n); // plain average at first, then a rolling one
      s.variance += a * (r * r - s.variance);
      s.drift += Math.max(0.05, 1 / s.n) * (r - s.drift);
      s.news *= NEWS_FADE;
    }
    s.last = price;
    if (s.open && s.n >= s.open.due) {
      const f = s.open;
      s.open = null;
      this.score.made += 1;
      if (price >= f.low && price <= f.high) this.score.inRange += 1;
      if (price !== f.from && price > f.from === f.up >= 0.5) this.score.direction += 1;
    }
    if (!s.open) {
      const f = this.forecast(symbol);
      if (f) s.open = { ...f, from: price, due: s.n + HORIZON };
    }
  }

  hearNews(symbol, score) {
    const s = this.#of(symbol);
    s.news = Math.max(-1, Math.min(1, s.news + score));
  }

  newsMood(symbol) {
    return this.stats[symbol]?.news ?? 0;
  }

  forecast(symbol) {
    const s = this.stats[symbol];
    if (!s || s.n < 20) return null; // not enough history to say anything
    const sd = Math.sqrt(Math.max(s.variance, 1e-10) * HORIZON);
    // Trends are mostly noise, so they get only a small, capped say.
    const trend = Math.max(-0.5 * sd, Math.min(0.5 * sd, s.drift * HORIZON * 0.15));
    const mean = trend + s.news * sd * 0.6;
    return {
      up: Math.max(0.05, Math.min(0.95, phi(mean / sd))),
      mid: Math.round(s.last * Math.exp(mean)),
      low: Math.round(s.last * Math.exp(mean - Z80 * sd)),
      high: Math.round(s.last * Math.exp(mean + Z80 * sd)),
    };
  }
}

export class Guard {
  constructor(saved) {
    this.settings = { ...DEFAULTS, ...saved?.settings };
    this.high = saved?.high ?? 0; // best account value so far
    this.handledNews = saved?.handledNews ?? {}; // symbol -> id of the last headline dealt with
    this.suspect = saved?.suspect ?? {}; // symbols whose price jumped implausibly
    this.snoozed = {};
    this.raised = new Set(); // keys raised last time; these need a clear recovery to go away
    this.tick = 0;
  }

  // Works out what is wrong right now. Pure apart from tracking peaks.
  // holdings: [{ symbol, qty, price, peak }], alarms: { symbol: {id, headline} }
  assess({ holdings, value, forecasts, alarms }) {
    this.tick += 1;
    this.high = Math.max(this.high, value);
    for (const s of Object.keys(this.suspect)) if (!holdings.some((h) => h.symbol === s)) delete this.suspect[s];
    if (!holdings.length) {
      this.raised.clear();
      this.high = value; // all in cash: nothing left to protect, so start afresh
      return [];
    }
    const { stopPct, floorPct, maxWeightPct } = this.settings;
    const held = (h, qty) => ({ symbol: h.symbol, qty });
    const out = [];
    // Without this margin a price hovering at a limit would raise the same alert over and over.
    const over = (key, amount, limit) => amount >= limit - (this.raised.has(key) ? 1 : 0);
    const drop = (1 - value / this.high) * 100;
    if (over('floor', drop, floorPct)) {
      out.push({
        key: 'floor', kind: 'floor', breached: drop >= floorPct, sells: holdings.map((h) => held(h, h.qty)),
        reason: `Your account is down ${drop.toFixed(1)}% from its best and passed your ${floorPct}% limit. Move everything to cash.`,
      });
    } else {
      for (const h of holdings) {
        const fall = (1 - h.price / h.peak) * 100;
        const alarm = alarms[h.symbol];
        const f = forecasts[h.symbol];
        const weight = ((h.qty * h.price) / value) * 100;
        if (over(`stop:${h.symbol}`, fall, stopPct)) {
          out.push({
            key: `stop:${h.symbol}`, kind: 'stop', breached: fall >= stopPct, sells: [held(h, h.qty)],
            reason: `${h.symbol} is down ${fall.toFixed(1)}% from its peak and passed your ${stopPct}% limit. Sell all ${h.qty}.`,
          });
        } else if (alarm && this.handledNews[h.symbol] !== alarm.id && (this.raised.has(`news:${h.symbol}`) || f?.up < 0.45)) {
          const qty = Math.ceil(h.qty / 2);
          out.push({
            key: `news:${h.symbol}`, kind: 'news', breached: true, newsId: alarm.id, sells: [held(h, qty)],
            reason: `Bad news on ${h.symbol}: "${alarm.headline}". Sell ${qty} of ${h.qty} to cut the risk.`,
          });
        } else if (weight > maxWeightPct - (this.raised.has(`trim:${h.symbol}`) ? 1 : 0)) {
          const qty = Math.min(h.qty, Math.ceil(((weight - maxWeightPct + 1) / 100) * value / h.price));
          out.push({
            key: `trim:${h.symbol}`, kind: 'trim', breached: true, sells: [held(h, qty)],
            reason: `${h.symbol} is ${weight.toFixed(0)}% of your account and passed your ${maxWeightPct}% limit. Sell ${qty} to spread the risk.`,
          });
        }
      }
    }
    this.raised = new Set(out.map((a) => a.key));
    return out
      .filter((a) => !(this.snoozed[a.key] > this.tick))
      .map((a) => ({ ...a, auto: this.settings.mode === 'auto' && a.breached && a.kind !== 'trim' && !a.sells.some((s) => this.suspect[s.symbol]) }));
  }

  done(action, value) {
    if (action.kind === 'news') this.handledNews[action.sells[0].symbol] = action.newsId;
    if (action.kind === 'floor') this.high = value;
  }

  snooze(action) {
    if (action.kind === 'news') this.handledNews[action.sells[0].symbol] = action.newsId;
    else this.snoozed[action.key] = this.tick + SNOOZE;
  }

  toJSON() {
    const { settings, high, handledNews, suspect } = this;
    return { settings, high, handledNews, suspect };
  }
}
