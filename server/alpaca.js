// Real US stock prices and news from Alpaca (alpaca.markets). Read-only: it never places orders.
const HOST = 'https://data.alpaca.markets';

// Alpaca has no spot gold price (XAU), so gold is followed through GLD, a fund that holds gold bars.
// Its share price moves with gold but is a fraction of the price of an ounce.
const ALIASES = { XAU: 'GLD' };
const NAMES = { GLD: 'Gold, via the GLD fund' };
export const instrument = (symbol) => ({ symbol, name: NAMES[symbol] ?? symbol });

export class AlpacaFeed {
  constructor({ key, secret, symbols, fetch = globalThis.fetch }) {
    this.headers = { 'APCA-API-KEY-ID': key, 'APCA-API-SECRET-KEY': secret };
    this.symbols = [...new Set(symbols.map((s) => ALIASES[s] ?? s))];
    this.dailyAt = 0;
    this.fetch = fetch;
  }

  async #get(path, params) {
    const res = await this.fetch(`${HOST}${path}?${new URLSearchParams(params)}`, {
      headers: this.headers, signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Alpaca answered ${res.status} for ${path}`);
    return res.json();
  }

  // Checks a symbol exists before watching it: one bad symbol can fail the whole price request.
  async add(asked) {
    const symbol = ALIASES[asked] ?? asked;
    const snaps = await this.#get('/v2/stocks/snapshots', { symbols: symbol, feed: 'iex' }).catch((e) => {
      if (/answered 4(00|04|22)/.test(e.message)) return {};
      throw e;
    });
    if (!snaps[symbol]?.latestTrade) return null;
    if (!this.symbols.includes(symbol)) this.symbols.push(symbol);
    this.dailyAt = 0;
    return instrument(symbol);
  }

  remove(symbol) {
    this.symbols = this.symbols.filter((s) => s !== symbol);
  }

  // The biggest movers across the whole US market, skipping penny stocks, warrants and units.
  async #movers() {
    const { gainers = [], losers = [] } = await this.#get('/v1beta1/screener/stocks/movers', { top: 50 });
    const real = (list) => list.filter((m) => m.price >= 5 && /^[A-Z]{1,4}$/.test(m.symbol)).slice(0, 6)
      .map((m) => ({ symbol: m.symbol, name: m.symbol, price: Math.round(m.price * 100), today: m.percent_change }));
    return [...real(gainers), ...real(losers)].sort((a, b) => Math.abs(b.today) - Math.abs(a.today));
  }

  // Closes for the past year, without today's unfinished day.
  async #daily(symbols) {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const start = new Date(Date.now() - 366 * 86_400_000).toISOString().slice(0, 10);
    const out = {};
    let page;
    do {
      const data = await this.#get('/v2/stocks/bars', {
        symbols, start, timeframe: '1Day', adjustment: 'split', feed: 'iex', limit: 10_000, ...(page && { page_token: page }),
      });
      for (const [symbol, bars] of Object.entries(data.bars ?? {})) {
        (out[symbol] ??= []).push(...bars.filter((b) => b.t.slice(0, 10) < today).map((b) => Math.round(b.c * 100)));
      }
      page = data.next_page_token;
    } while (page);
    return out;
  }

  // News trouble must not hold back prices, so each is reported separately.
  async poll() {
    const symbols = this.symbols.join(',');
    const wantDaily = Date.now() - this.dailyAt > 60 * 60_000;
    const [snaps, news, movers, daily] = await Promise.allSettled([
      this.#get('/v2/stocks/snapshots', { symbols, feed: 'iex' }),
      this.#get('/v1beta1/news', { symbols, limit: 50, sort: 'desc' }),
      this.#movers(),
      wantDaily ? this.#daily(symbols) : {},
    ]);
    if (wantDaily && daily.status === 'fulfilled') this.dailyAt = Date.now();
    const quotes = {};
    if (snaps.status === 'fulfilled') {
      for (const [symbol, s] of Object.entries(snaps.value)) {
        if (!s?.latestTrade) continue;
        quotes[symbol] = {
          price: Math.round(s.latestTrade.p * 100),
          prevClose: s.prevDailyBar ? Math.round(s.prevDailyBar.c * 100) : null,
          ts: Date.parse(s.latestTrade.t),
        };
      }
    }
    const items = news.status === 'fulfilled' ? (news.value.news ?? []) : [];
    return {
      quotes,
      ...(movers.status === 'fulfilled' && { movers: movers.value }),
      daily: daily.status === 'fulfilled' ? daily.value : {},
      news: items.map((n) => ({
        id: `alpaca-${n.id}`, headline: String(n.headline), symbols: n.symbols ?? [], ts: Date.parse(n.created_at),
        source: n.source ?? 'Alpaca', url: /^https:\/\//.test(n.url) ? n.url : null,
      })),
      errors: [snaps, news, movers, daily].filter((r) => r.status === 'rejected').map((r) => r.reason.message),
    };
  }
}
