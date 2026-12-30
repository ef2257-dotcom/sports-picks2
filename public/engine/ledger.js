// Practice-money account. All money is whole cents; shares are whole numbers.
export class OrderError extends Error {}

export class Ledger {
  constructor(saved, startCash = 100_000_00) {
    this.startCash = saved?.startCash ?? startCash;
    this.cash = saved?.cash ?? startCash;
    this.realized = saved?.realized ?? 0;
    this.positions = saved?.positions ?? {}; // symbol -> { qty, cost, peak }
    this.orders = saved?.orders ?? []; // newest first
  }

  buy(symbol, qty, price, meta) {
    this.#check(qty, price);
    const total = qty * price;
    if (total > this.cash) {
      throw new OrderError(`Not enough cash: you can afford ${Math.floor(this.cash / price)} shares.`);
    }
    const p = this.positions[symbol] ?? { qty: 0, cost: 0, peak: price };
    // Blend the peak, so adding shares neither trips the stop at once nor switches it off.
    p.peak = Math.round((p.peak * p.qty + price * qty) / (p.qty + qty));
    p.qty += qty;
    p.cost += total;
    this.positions[symbol] = p;
    this.cash -= total;
    return this.#record('buy', symbol, qty, price, null, meta);
  }

  sell(symbol, qty, price, meta) {
    this.#check(qty, price);
    const p = this.positions[symbol];
    if (!p || p.qty < qty) throw new OrderError(`You only hold ${p?.qty ?? 0} shares of ${symbol}.`);
    const cost = qty === p.qty ? p.cost : Math.round((p.cost * qty) / p.qty);
    const gain = qty * price - cost;
    p.qty -= qty;
    p.cost -= cost;
    if (p.qty === 0) delete this.positions[symbol];
    this.cash += qty * price;
    this.realized += gain;
    return this.#record('sell', symbol, qty, price, gain, meta);
  }

  #check(qty, price) {
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 1_000_000) {
      throw new OrderError('Enter a whole number of shares, from 1 to 1,000,000.');
    }
    if (!Number.isSafeInteger(price) || price < 1) throw new OrderError('There is no price for this stock yet.');
  }

  #record(side, symbol, qty, price, gain, { by = 'you', ts = Date.now() } = {}) {
    const order = { side, symbol, qty, price, gain, by, ts };
    this.orders.unshift(order);
    this.orders.length = Math.min(this.orders.length, 200);
    return order;
  }

  toJSON() {
    const { startCash, cash, realized, positions, orders } = this;
    return { startCash, cash, realized, positions, orders };
  }
}
