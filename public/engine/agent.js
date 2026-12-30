// The agent's thinking: forecasts, a plain-English brief on each stock, and warnings.
export const HORIZON = 60; // live forecast length, in price updates
export const MONTH = 21; // trading days
const NEWS_FADE = 0.985; // how much of a headline's weight survives each update
const Z80 = 1.2816; // 80% of a normal distribution lies within +-1.2816 sd

export const LIMITS = { dropPct: [1, 50], marketPct: [1, 50] };
export const DEFAULTS = { dropPct: 5, marketPct: 3 };

export function checkSettings(input, current) {
  const next = { ...current };
  for (const [key, [lo, hi]] of Object.entries(LIMITS)) {
    if (input[key] === undefined) continue;
    const n = input[key];
    if (typeof n !== 'number' || !(n >= lo && n <= hi)) throw new RangeError(`Enter a number from ${lo} to ${hi}.`);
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

function project(price, mean, sd) {
  return {
    up: Math.max(0.05, Math.min(0.95, phi(mean / sd))),
    mid: Math.round(price * Math.exp(mean)),
    low: Math.round(price * Math.exp(mean - Z80 * sd)),
    high: Math.round(price * Math.exp(mean + Z80 * sd)),
  };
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
      s.variance += Math.max(0.03, 1 / s.n) * (r * r - s.variance); // plain average at first, then rolling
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

  forecast(symbol) {
    const s = this.stats[symbol];
    if (!s || s.n < 20) return null; // not enough history to say anything
    const sd = Math.sqrt(Math.max(s.variance, 1e-10) * HORIZON);
    // Trends are mostly noise, so they get only a small, capped say.
    const trend = Math.max(-0.5 * sd, Math.min(0.5 * sd, s.drift * HORIZON * 0.15));
    return project(s.last, trend + s.news * sd * 0.6, sd);
  }
}

// Facts about a stock from up to a year of daily closes plus the price now.
export function study(daily, price) {
  if (!price || daily.length < MONTH + 1) return null;
  const all = [...daily, price];
  const change = (days) => (all.length > days ? (price / all[all.length - 1 - days] - 1) * 100 : null);
  const moves = daily.slice(1).map((p, i) => Math.log(p / daily[i]));
  const sd = Math.sqrt(moves.reduce((sum, r) => sum + r * r, 0) / moves.length);
  let peak = 0, worst = 0;
  for (const p of all) {
    peak = Math.max(peak, p);
    worst = Math.min(worst, p / peak - 1);
  }
  const yearly = sd * Math.sqrt(252) * 100;
  return {
    week: change(5), month: change(MONTH), year: daily.length >= 240 ? (price / daily[0] - 1) * 100 : null,
    high: Math.max(...all), low: Math.min(...all), worst: worst * 100, usual: sd * 100,
    risk: yearly < 20 ? 'Low' : yearly < 40 ? 'Medium' : 'High',
    // Direction a month out is close to a coin flip, so this claims only a range.
    ahead: project(price, 0, sd * Math.sqrt(MONTH)),
  };
}

export function brief({ symbol, price, prevClose, facts, latest }) {
  if (!facts) return 'Not enough price history yet to study this stock.';
  const word = (n) => `${n < 0 ? 'down' : 'up'} ${Math.abs(n).toFixed(1)}%`;
  const out = [];
  if (prevClose) {
    const today = (price / prevClose - 1) * 100;
    const size = Math.abs(today) / facts.usual;
    out.push(`${symbol} is ${word(today)} today, ${size > 2 ? 'much more than' : size > 1.3 ? 'a bit more than' : 'within'} its usual ${facts.usual.toFixed(1)}% daily move.`);
  }
  out.push(`It is ${word(facts.month)} over a month${facts.year === null ? '' : ` and ${word(facts.year)} over a year`}.`);
  const below = (1 - price / facts.high) * 100;
  out.push(below < 1 ? 'It is trading at about its highest price in this period.' : `It sits ${below.toFixed(0)}% below its high, and its worst fall in this period was ${Math.abs(facts.worst).toFixed(0)}%.`);
  if (latest) out.push(`The latest headline reads as ${latest.score <= -0.2 ? 'bad' : latest.score >= 0.2 ? 'good' : 'neutral'} for the price: "${latest.headline}".`);
  return out.join(' ');
}

// The agent's running summary of the whole watch list.
export function overview(stocks, news) {
  const moves = stocks.filter((s) => s.price && s.prevClose).map((s) => ({ symbol: s.symbol, today: (s.price / s.prevClose - 1) * 100 })).sort((a, b) => b.today - a.today);
  if (!moves.length) return 'Waiting for the first prices.';
  const word = (n) => `${n < 0 ? 'down' : 'up'} ${Math.abs(n).toFixed(1)}%`;
  const up = moves.filter((m) => m.today > 0).length;
  const out = [`${up} of ${moves.length} stocks are up today, and the list is ${word(moves.reduce((sum, m) => sum + m.today, 0) / moves.length)} on average.`];
  if (moves.length > 1) out.push(`Strongest is ${moves[0].symbol}, ${word(moves[0].today)}; weakest is ${moves.at(-1).symbol}, ${word(moves.at(-1).today)}.`);
  const wild = stocks.filter((s) => s.facts).sort((a, b) => b.facts.usual - a.facts.usual)[0];
  if (wild) out.push(`${wild.symbol} is the hardest to predict, moving ${wild.facts.usual.toFixed(1)}% on a usual day.`);
  const good = news.filter((n) => n.score >= 0.2).length, bad = news.filter((n) => n.score <= -0.2).length;
  if (news.length) out.push(`Of the last ${news.length} headlines, ${good} read as good and ${bad} as bad.`);
  return out.join(' ');
}

// Finds what deserves a warning. `raised` holds the keys already up: those need to recover by
// a clear margin before they go away, so a price hovering at a limit warns once, not repeatedly.
export function findAlerts({ stocks, alarms, settings, raised }) {
  const { dropPct, marketPct } = settings;
  const over = (key, amount, limit) => amount >= limit - (raised.has(key) ? limit * 0.15 : 0);
  const falls = stocks.filter((s) => s.price && s.prevClose).map((s) => ({ symbol: s.symbol, fall: (1 - s.price / s.prevClose) * 100 }));
  const out = [];
  const average = falls.reduce((sum, f) => sum + f.fall, 0) / falls.length;
  if (falls.length >= 3 && over('market', average, marketPct)) {
    out.push({ key: 'market', symbol: null, text: `Your whole watch list is falling: down ${average.toFixed(1)}% on average today, past your ${marketPct}% limit.` });
  }
  for (const { symbol, fall } of falls) {
    if (!over(`drop:${symbol}`, fall, dropPct)) continue;
    const doubt = fall > 35 ? ' A drop this big can also be a share split, so check before you act.' : '';
    out.push({ key: `drop:${symbol}`, symbol, text: `${symbol} is down ${fall.toFixed(1)}% today, past your ${dropPct}% limit.${doubt}` });
  }
  const grouped = Map.groupBy(Object.entries(alarms), ([, a]) => a.id);
  for (const [id, hits] of grouped) {
    const symbol = hits.length === 1 ? hits[0][0] : null;
    out.push({ key: `news:${id}`, symbol, text: `Bad news on ${hits.length > 3 ? `${hits.length} of your stocks` : hits.map(([s]) => s).join(', ')}: "${hits[0][1].headline}".` });
  }
  return out;
}
