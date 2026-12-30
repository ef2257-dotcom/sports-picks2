import { Desk, usd } from './engine/desk.js';
import { SimFeed } from './engine/sim.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const signed = (n, text) => `<span class="${n < 0 ? 'down' : 'up'}">${n < 0 ? '−' : '+'}${text}</span>`;
const pct = (n) => signed(n, `${Math.abs(n).toFixed(1)}%`);
const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// ---- Where the data comes from: our server, or an invented market inside this page.
function serverSource(onState, onProblem) {
  const stream = new EventSource('api/stream');
  stream.onmessage = (e) => { onProblem(null); onState(JSON.parse(e.data)); };
  stream.onerror = () => onProblem('Lost contact with the server. Prices here are frozen; trying to reconnect.');
  return async (action, body) => {
    const res = await fetch(`api/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    onState(data);
  };
}

function demoSource(onState) {
  const feed = new SimFeed();
  const desk = new Desk({ instruments: feed.instruments, simulated: true });
  for (let i = 300; i > 0; i--) {
    desk.apply(feed.step(Date.now() - i * 1000));
    if (i === 40) for (const [symbol, qty] of [['HALO', 90], ['VOLT', 60], ['MEDA', 120], ['TERN', 250]]) desk.order({ side: 'buy', symbol, qty });
  }
  const show = () => onState(desk.snapshot());
  setInterval(() => { desk.apply(feed.step()); show(); }, 1000);
  setTimeout(show);
  const run = { order: (b) => desk.order(b), decide: (b) => desk.decide(b), settings: (b) => desk.configure(b), crash: () => feed.crash() };
  return async (action, body) => { run[action](body); show(); };
}

// ---- Drawing
let state = null;
let picked = null;
let pointerDown = false;
let hover = null;

// Replacing a button mid-press would swallow the click, so drawing waits for the release.
addEventListener('pointerdown', () => { pointerDown = true; }, true);
for (const t of ['pointerup', 'pointercancel', 'blur']) addEventListener(t, () => { pointerDown = false; setTimeout(draw); }, true);

function put(el, html) {
  if (el.dataset.html === html) return;
  const focus = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  el.innerHTML = html;
  el.dataset.html = html;
  if (focus) [...el.querySelectorAll('[data-key]')].find((b) => b.dataset.key === focus)?.focus({ preventScroll: true });
}

const stock = (symbol) => state.stocks.find((s) => s.symbol === symbol);
const stopPrice = (h) => Math.round(h.peak * (1 - state.settings.stopPct / 100));

function draw() {
  if (!state || pointerDown) return;
  if (!stock(picked)) picked = state.holdings[0]?.symbol ?? state.stocks[0].symbol;
  const s = stock(picked);
  const held = state.holdings.find((h) => h.symbol === picked);
  const total = (state.value / state.startCash - 1) * 100;

  $('source').textContent = state.simulated ? 'Practice money, invented market' : 'Practice money, real prices';
  put($('totals'), `<div><dt>Account</dt><dd>${usd(state.value)}</dd></div><div><dt>Since you started</dt><dd>${pct(total)}</dd></div><div><dt>Cash</dt><dd>${usd(state.cash)}</dd></div>`);

  $('chart-title').textContent = s.name === s.symbol ? s.symbol : `${s.name} (${s.symbol})`;
  put($('quote'), s.price ? `<strong>${usd(s.price)}</strong> ${s.prevClose ? `${pct((s.price / s.prevClose - 1) * 100)} today` : ''}` : 'Waiting for the first price');
  drawChart(s, held);
  const f = s.forecast;
  const ahead = state.simulated ? 'the next minute' : 'the next 15 minutes of trading';
  const { made, inRange, direction } = state.score;
  $('outlook').textContent = !f ? 'The agent needs about 20 price updates before it will make a forecast.'
    : `Over ${ahead}, probably between ${usd(f.low)} and ${usd(f.high)}, with a ${Math.round(f.up * 100)}% chance of rising.` +
      (made ? ` Track record this session: price landed in the range ${Math.round((inRange / made) * 100)}% of the time, and up or down was right ${Math.round((direction / made) * 100)}% (${made} forecasts). A coin flip gets 50%.` : '');
  drawCost();

  const n = state.actions.length;
  $('mood').textContent = !state.holdings.length ? 'You are all in cash, so there is nothing to protect. It is still watching prices and news.'
    : n ? `${n === 1 ? 'One thing needs' : `${n} things need`} your attention.`
    : `Watching ${state.holdings.length} ${state.holdings.length === 1 ? 'holding' : 'holdings'}. No limits hit.`;
  const mode = $(`mode-${state.settings.mode}`);
  if (!mode.checked) mode.checked = true;
  put($('asks'), state.actions.map((a) => `<div class="ask"><p>${esc(a.reason)}</p>${state.settings.mode === 'watch' ? '' :
    `<div><button class="main" data-key="yes ${esc(a.key)}">Sell now</button><button data-key="no ${esc(a.key)}">Keep for now</button></div>`}</div>`).join(''));
  $('crash').hidden = !state.simulated;
  put($('journal'), state.journal.map((j) => `<li>${esc(j.text)}<small>${time(j.ts)}</small></li>`).join('') || '<li>Nothing yet. Buy a stock and it will start guarding it.</li>');

  put($('stocks').tBodies[0], state.stocks.map((q) => `<tr><td><button data-key="${esc(q.symbol)}" aria-pressed="${q.symbol === picked}">${esc(q.symbol)}${q.name === q.symbol ? '' : `<small>${esc(q.name)}</small>`}</button></td>
    <td>${q.price ? usd(q.price) : 'None yet'}${q.price && q.stale ? '<small>closed</small>' : ''}</td><td>${q.price && q.prevClose ? pct((q.price / q.prevClose - 1) * 100) : ''}</td>
    <td>${q.forecast ? `${(q.forecast.low / 100).toFixed(2)} to ${(q.forecast.high / 100).toFixed(2)}` : 'Learning'}</td></tr>`).join(''));
  put($('held').tBodies[0], state.holdings.map((h) => `<tr><td><button data-key="${esc(h.symbol)}" aria-pressed="${h.symbol === picked}">${esc(h.symbol)}</button></td>
    <td>${h.qty}</td><td>${signed(h.qty * h.price - h.cost, usd(Math.abs(h.qty * h.price - h.cost)))}</td><td>${usd(stopPrice(h))}</td></tr>`).join('')
    || '<tr><td class="empty" colspan="4">You hold no shares. Pick a stock and buy some.</td></tr>');

  for (const key of ['stopPct', 'floorPct', 'maxWeightPct']) if (!$(key).dataset.edited) $(key).value = state.settings[key];
  put($('news'), state.news.map((i) => {
    const text = i.url ? `<a href="${esc(i.url)}" rel="noopener noreferrer" target="_blank">${esc(i.headline)}</a>` : esc(i.headline);
    const read = i.score <= -0.2 ? '<span class="down">Bad for the price</span>' : i.score >= 0.2 ? '<span class="up">Good for the price</span>' : 'Neutral';
    const about = i.symbols.length === state.stocks.length ? 'Everything' : i.symbols.join(', ');
    return `<li>${text}<small>${time(i.ts)} · ${esc(about)} · ${read}</small></li>`;
  }).join('') || '<li>No headlines yet.</li>');
  put($('orders'), state.orders.map((o) => `<li>${o.side === 'buy' ? 'Bought' : 'Sold'} ${o.qty} ${esc(o.symbol)} at ${usd(o.price)}${o.gain === null ? '' : `, ${signed(o.gain, usd(Math.abs(o.gain)))}`}<small>${time(o.ts)} · ${o.by === 'agent' ? 'Your agent' : 'You'}</small></li>`).join('') || '<li>No trades yet.</li>');

  $('note').textContent = document.documentElement.dataset.source === 'demo'
    ? 'This demo runs inside your browser. The companies, prices and news are invented, the starting holdings are samples, and everything resets when you reload.'
    : state.simulated ? 'The companies, prices and news are invented. See the README to connect real prices.' : 'Prices are from the IEX exchange through Alpaca and can differ slightly from other venues.';
  if (state.feedError) problem(`Trouble getting market data: ${state.feedError}`);
}

function drawChart(s, held) {
  const box = $('chart');
  const w = box.clientWidth, h = box.clientHeight;
  const points = s.history.slice(-180);
  if (points.length < 2) return put(box, '');
  const f = s.forecast;
  const stop = held && stopPrice(held);
  const all = [...points, ...(f ? [f.low, f.high] : []), ...(held ? [stop] : [])];
  const lo = Math.min(...all), hi = Math.max(...all), pad = (hi - lo || 1) * 0.08;
  const right = 62, bottom = 24;
  const now = (w - right) * 0.76;
  const x = (i) => (i / (points.length - 1)) * now;
  const y = (p) => 6 + (1 - (p - lo + pad) / (hi - lo + 2 * pad)) * (h - bottom - 6);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p).toFixed(1)}`).join('');
  const end = w - right;
  let cone = '';
  if (f) {
    // Uncertainty grows with the square root of time.
    const edge = (to) => [0, 0.1, 0.25, 0.5, 0.75, 1].map((t) => [now + (end - now) * t, y(s.price + (f.mid - s.price) * t + (to - f.mid) * Math.sqrt(t))]);
    cone = `<path fill="var(--cyan)" fill-opacity=".28" d="M${[...edge(f.high), ...edge(f.low).reverse()].map((p) => p.map((v) => v.toFixed(1)).join(' ')).join('L')}Z"/>`;
  }
  const grid = [0.1, 0.5, 0.9].map((t) => {
    const p = lo + (hi - lo) * t;
    const near = held && Math.abs(y(p) - y(stop)) < 15;
    return `<line x1="0" x2="${end}" y1="${y(p)}" y2="${y(p)}" stroke="var(--line)"/>${near ? '' : `<text x="${end + 8}" y="${y(p) + 4}">${(p / 100).toFixed(2)}</text>`}`;
  }).join('');
  const stopLine = held ? `<line x1="0" x2="${end}" y1="${y(stop)}" y2="${y(stop)}" stroke="var(--down)" stroke-width="2" stroke-dasharray="6 5"/>
    <text x="4" y="${y(stop) - 7}">Agent acts at ${usd(stop)}</text><text x="${end + 8}" y="${y(stop) + 4}">${(stop / 100).toFixed(2)}</text>` : '';
  let tip = '';
  if (hover !== null && hover <= end) {
    const i = Math.round((Math.min(hover, now) / now) * (points.length - 1));
    const future = hover > now + 6 && f;
    const label = future ? `Likely ${(f.low / 100).toFixed(2)} to ${(f.high / 100).toFixed(2)}` : usd(points[i]);
    const tx = future ? hover : x(i), tw = label.length * 7.4 + 16;
    const left = Math.max(0, Math.min(tx - tw / 2, w - tw));
    tip = `<line x1="${tx}" x2="${tx}" y1="0" y2="${h - bottom}" stroke="var(--soft)"/>${future ? '' : `<circle cx="${tx}" cy="${y(points[i])}" r="5" fill="var(--ink)"/>`}
      <rect x="${left}" y="0" width="${tw}" height="26" rx="5" fill="var(--ink)"/><text x="${left + tw / 2}" y="18" text-anchor="middle" style="fill:#0b1433;font-weight:700">${label}</text>`;
  }
  put(box, `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Recent price of ${esc(s.symbol)} with the likely range ahead">${grid}${cone}${stopLine}
    <path d="${line}" fill="none" stroke="var(--cyan)" stroke-width="2" stroke-linejoin="round"/><circle cx="${now}" cy="${y(s.price)}" r="5" fill="var(--sun)"/>
    <text x="0" y="${h - 4}">Earlier</text><text x="${now}" y="${h - 4}" text-anchor="middle">Now</text><text x="${w}" y="${h - 4}" text-anchor="end">Likely range</text>${tip}</svg>`);
}

function drawCost() {
  const price = stock(picked)?.price;
  const qty = $('qty').valueAsNumber;
  $('cost').textContent = price && qty > 0 ? `About ${usd(price * qty)}` : '';
}

function problem(text) {
  $('problem').hidden = !text;
  $('problem').textContent = text ?? '';
}

// ---- Input
const source = document.documentElement.dataset.source === 'server' ? serverSource : demoSource;
const act = source((next) => { state = next; if (!next.feedError) problem(null); draw(); }, problem);

async function attempt(out, done, action, body) {
  try {
    await act(action, body);
    out.className = '';
    out.textContent = done;
    return true;
  } catch (e) {
    out.className = 'down';
    out.textContent = e.message;
    return false;
  }
}

$('ticket').addEventListener('submit', (e) => {
  e.preventDefault();
  const side = e.submitter?.value ?? 'buy';
  const qty = $('qty').valueAsNumber;
  attempt($('reply'), `${side === 'buy' ? 'Bought' : 'Sold'} ${qty} ${picked}.`, 'order', { side, symbol: picked, qty });
});
$('qty').addEventListener('input', drawCost);
for (const id of ['stocks', 'held']) $(id).addEventListener('click', (e) => {
  const b = e.target.closest('[data-key]');
  if (!b) return;
  picked = b.dataset.key;
  hover = null;
  $('reply').textContent = '';
  draw();
  $('chartbox').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
});
$('asks').addEventListener('click', (e) => {
  const b = e.target.closest('[data-key]');
  if (!b) return;
  const [answer, ...key] = b.dataset.key.split(' ');
  attempt($('reply'), answer === 'yes' ? 'Sold.' : 'Kept.', 'decide', { key: key.join(' '), approve: answer === 'yes' });
});
$('modes').addEventListener('change', (e) => attempt($('reply'), '', 'settings', { mode: e.target.value }));
$('crash').addEventListener('click', () => attempt($('reply'), 'A sell-off is starting. Watch the agent.', 'crash', {}));
$('limits').addEventListener('input', (e) => { e.target.dataset.edited = '1'; $('saved').textContent = ''; });
$('limits').addEventListener('submit', async (e) => {
  e.preventDefault();
  const keys = ['stopPct', 'floorPct', 'maxWeightPct'];
  if (await attempt($('saved'), 'Limits saved.', 'settings', Object.fromEntries(keys.map((k) => [k, $(k).valueAsNumber])))) {
    for (const k of keys) delete $(k).dataset.edited;
  }
});
$('chart').addEventListener('pointermove', (e) => { hover = e.clientX - $('chart').getBoundingClientRect().left; draw(); });
$('chart').addEventListener('pointerleave', () => { hover = null; draw(); });
const resize = new ResizeObserver(draw);
resize.observe($('chart'));
