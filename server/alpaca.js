// Real US stock prices and news from Alpaca (alpaca.markets). Read-only: it never places orders.
const HOST = 'https://data.alpaca.markets';

export class AlpacaFeed {
  constructor({ key, secret, symbols, fetch = globalThis.fetch }) {
    this.headers = { 'APCA-API-KEY-ID': key, 'APCA-API-SECRET-KEY': secret };
    this.symbols = symbols;
    this.instruments = symbols.map((symbol) => ({ symbol, name: symbol }));
    this.fetch = fetch;
  }

  async #get(path, params) {
    const res = await this.fetch(`${HOST}${path}?${new URLSearchParams(params)}`, {
      headers: this.headers, signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Alpaca answered ${res.status} for ${path}`);
    return res.json();
  }

  // News trouble must not hold back prices, so each is reported separately.
  async poll() {
    const symbols = this.symbols.join(',');
    const [snaps, news] = await Promise.allSettled([
      this.#get('/v2/stocks/snapshots', { symbols, feed: 'iex' }),
      this.#get('/v1beta1/news', { symbols, limit: 50, sort: 'desc' }),
    ]);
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
      news: items.map((n) => ({
        id: `alpaca-${n.id}`, headline: String(n.headline), symbols: n.symbols ?? [], ts: Date.parse(n.created_at),
        source: n.source ?? 'Alpaca', url: /^https:\/\//.test(n.url) ? n.url : null,
      })),
      errors: [snaps, news].filter((r) => r.status === 'rejected').map((r) => r.reason.message),
    };
  }
}
