// An invented market: made-up companies, prices and headlines. One step is one second.
const COMPANIES = [
  ['HALO', 'Halden Optics', 18240, 0.0014], ['BRIX', 'Brixmoor Homes', 6415, 0.001], ['VOLT', 'Voltane Motors', 24110, 0.0022],
  ['MEDA', 'Medara Health', 9870, 0.0012], ['ORCA', 'Orcadia Shipping', 4325, 0.0015], ['LUMN', 'Lumen & Pine', 7730, 0.0011],
  ['KITE', 'Kitewire Networks', 13290, 0.0017], ['XAU', 'Gold, per ounce', 400000, 0.0008],
  ['GRNO', 'Granero Foods', 5580, 0.0007], ['TERN', 'Tern Air', 3145, 0.0019],
  ['QUAY', 'Quayside Bank', 11060, 0.0009],
];
const GOOD = ['{n} beats profit forecasts', '{n} wins major contract', '{n} raises outlook for the year', 'Analysts upgrade {n}', '{n} announces share buyback'];
const BAD = ['{n} warns of weak demand', 'Regulators open investigation into {n}', '{n} misses sales targets', '{n} recalls flagship product', 'Analysts downgrade {n}'];
const GOLD_GOOD = ['Gold gains as investors look for safety', 'Gold rises on central bank buying'];
const GOLD_BAD = ['Gold falls as interest rates climb', 'Gold drops as investors return to stocks'];

export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimFeed {
  all = COMPANIES.map(([symbol, name]) => ({ symbol, name }));
  instruments = this.all.slice(0, 8); // the rest are there to be found by the market scan

  constructor({ random = Math.random, quotes = {} } = {}) {
    this.random = random;
    this.steps = 0;
    this.pendingNews = [];
    this.stocks = COMPANIES.map(([symbol, name, base, vol]) => {
      const price = quotes[symbol]?.price ?? base;
      const daily = quotes[symbol]?.daily ?? this.#pastYear(base, vol * 12);
      return { symbol, name, base, vol, price, daily, prevClose: daily.at(-1), push: 0 };
    });
  }

  async add(symbol) {
    return this.all.find((i) => i.symbol === symbol) ?? null;
  }

  #normal() {
    return Math.sqrt(-2 * Math.log(1 - this.random())) * Math.cos(2 * Math.PI * this.random());
  }

  // A year of closes, built backwards so that it ends at today's starting price.
  #pastYear(end, vol) {
    const slope = (this.random() - 0.4) * 0.002;
    const closes = [end];
    for (let i = 1; i < 252; i++) closes.unshift(Math.max(100, Math.round(closes[0] * Math.exp(-slope - this.#normal() * vol))));
    return closes;
  }

  #pick(list) {
    return list[Math.floor(this.random() * list.length)];
  }

  // A market-wide scare, so you can watch the agent react.
  crash() {
    // Gold often rises when shares are sold off, so here it does too.
    const shares = this.stocks.filter((s) => s.symbol !== 'XAU');
    for (const s of this.stocks) s.push += s.symbol === 'XAU' ? 0.03 : -(0.09 + s.vol * 45);
    this.pendingNews.push({ headline: 'Markets tumble in broad sell-off as recession fears grow', symbols: shares.map((s) => s.symbol) });
  }

  step(ts = Date.now()) {
    this.steps += 1;
    if (this.random() < 1 / 40) {
      const s = this.#pick(this.stocks);
      const good = this.random() < 0.55;
      s.push += (good ? 1 : -1) * s.vol * (4 + this.random() * 14);
      const [up, down] = s.symbol === 'XAU' ? [GOLD_GOOD, GOLD_BAD] : [GOOD, BAD];
      this.pendingNews.push({ headline: this.#pick(good ? up : down).replace('{n}', s.name), symbols: [s.symbol] });
    }
    const market = this.#normal() * 0.0005;
    const quotes = {};
    for (const s of this.stocks) {
      const release = s.push * 0.07;
      s.push -= release;
      const pull = Math.log(s.base / s.price) * 0.0004;
      s.price = Math.max(100, Math.round(s.price * Math.exp(market + this.#normal() * s.vol + release + pull)));
      quotes[s.symbol] = { price: s.price, prevClose: s.prevClose, ts };
    }
    const news = this.pendingNews.map((n, i) => ({ ...n, id: `sim-${ts}-${i}`, ts, source: 'Invented', url: null }));
    this.pendingNews = [];
    const movers = this.stocks.map((s) => ({ symbol: s.symbol, name: s.name, price: s.price, today: (s.price / s.prevClose - 1) * 100 }))
      .sort((a, b) => Math.abs(b.today) - Math.abs(a.today));
    return { quotes, news, movers, daily: Object.fromEntries(this.stocks.map((s) => [s.symbol, s.daily])) };
  }
}
