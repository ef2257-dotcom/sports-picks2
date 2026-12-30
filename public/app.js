import { Desk, InputError, usd } from './engine/desk.js';
import { SimFeed } from './engine/sim.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const signed = (n, text) => `<span class="${n < 0 ? 'down' : 'up'}">${n < 0 ? '−' : '+'}${text}</span>`;
const pct = (n) => signed(n, `${Math.abs(n).toFixed(1)}%`);
const time = (ts) => {
  const d = new Date(ts);
  const clock = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? clock : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock}`;
};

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
  for (let i = 300; i > 0; i--) desk.apply(feed.step(Date.now() - i * 1000));
  const show = () => onState(desk.snapshot());
  setInterval(() => { desk.apply(feed.step()); show(); }, 1000);
  setTimeout(show);
  const run = {
    dismiss: (b) => desk.dismiss(b),
    settings: (b) => desk.configure(b),
    unwatch: (b) => desk.unwatch(b.symbol),
    crash: () => feed.crash(),
    watch: (b) => {
      const found = feed.all.find((i) => i.symbol === b.symbol.trim().toUpperCase());
      if (!found) throw new InputError(`This demo only has invented stocks: ${feed.all.map((i) => i.symbol).join(', ')}.`);
      if (Object.hasOwn(desk.quotes, found.symbol)) return;
      desk.watch(found);
      desk.apply(feed.step());
    },
  };
  return async (action, body) => { run[action](body); show(); };
}

// ---- Drawing
let state = null;
let picked = null;
let pointerDown = false;
let hover = null;
const LIMITS = ['dropPct', 'marketPct'];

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
const change = (s) => (s.price && s.prevClose ? pct((s.price / s.prevClose - 1) * 100) : '');

function draw() {
  if (!state || pointerDown) return;
  if (!stock(picked)) picked = state.stocks[0].symbol;
  const s = stock(picked);
  const live = $('span-live').checked;
  $('source').textContent = state.simulated ? 'Invented market' : 'Real prices and news';
  $('chart-title').textContent = s.name === s.symbol ? s.symbol : `${s.name} (${s.symbol})`;
  put($('quote'), s.price ? `<strong>${usd(s.price)}</strong> ${s.prevClose ? `${change(s)} today` : ''}` : 'Waiting for the first price');
  const f = live ? s.forecast : s.facts?.ahead;
  drawChart(s, live ? s.history.slice(-180) : s.facts ? [...s.daily, s.price] : [], f, live);
  const { made, inRange, direction } = state.score;
  $('outlook').textContent = !f ? (live ? 'The agent needs about 20 price updates before it will make a live forecast.' : 'Waiting for a longer price history.')
    : live ? `Over ${state.simulated ? 'the next minute' : 'the next 15 minutes of trading'}, probably between ${usd(f.low)} and ${usd(f.high)}, with a ${Math.round(f.up * 100)}% chance of rising.` +
      (made ? ` Track record this session: price landed in the range ${Math.round((inRange / made) * 100)}% of the time, and up or down was right ${Math.round((direction / made) * 100)}% (${made} forecasts). A coin flip gets 50%.` : '')
    : `In a month, probably between ${usd(f.low)} and ${usd(f.high)}, judging by how much it has moved over the past year. About one time in five it should land outside that.`;

  // Every bar shares one scale, so wider really does mean less certain.
  const ranges = state.stocks.filter((q) => q.facts).map((q) => ({ symbol: q.symbol, low: (q.facts.ahead.low / q.price - 1) * 100, high: (q.facts.ahead.high / q.price - 1) * 100 }));
  const widest = Math.max(...ranges.flatMap((r) => [-r.low, r.high]));
  put($('ahead'), ranges.map((r) => `<button data-key="${esc(r.symbol)}" aria-pressed="${r.symbol === picked}"><b>${esc(r.symbol)}</b><span>${pct(r.low)}</span><i style="--l:${(50 + (r.low / widest) * 50).toFixed(1)}%;--r:${(50 - (r.high / widest) * 50).toFixed(1)}%"></i><span>${pct(r.high)}</span></button>`).join('') || '<p>Waiting for a longer price history.</p>');
  $('overview').textContent = state.overview;
  put($('movers'), state.movers.map((m) => `<li><span><b>${esc(m.symbol)}</b>${m.name === m.symbol ? '' : ` ${esc(m.name)}`}<small>${usd(m.price)}</small></span><span>${pct(m.today)}</span><button data-key="${esc(m.symbol)}">Watch</button></li>`).join('') || '<li>Nothing new right now.</li>');

  const n = state.alerts.length;
  $('mood').textContent = n ? `${n === 1 ? 'One warning' : `${n} warnings`} right now.` : `Watching ${state.stocks.length} ${state.stocks.length === 1 ? 'stock' : 'stocks'}. Nothing worrying.`;
  put($('asks'), state.alerts.slice(0, 2).map((a) => `<div class="ask"><p>${esc(a.text)}</p><div>${a.symbol && a.symbol !== picked ? `<button class="main" data-key="see ${esc(a.symbol)}">Look into it</button>` : ''}<button data-key="ok ${esc(a.key)}">Got it</button></div></div>`).join('')
    + (n > 2 ? `<p>And ${n - 2} more, listed under past warnings.</p>` : ''));
  $('brief-title').textContent = `Its read on ${s.symbol}`;
  $('brief').textContent = s.brief;
  const facts = s.facts;
  put($('facts'), facts ? [['Risk', facts.risk], ['Usual daily move', `${facts.usual.toFixed(1)}%`], ['High', usd(facts.high)], ['Low', usd(facts.low)], ['Past week', pct(facts.week)], ['Worst fall', pct(facts.worst)]]
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('') : '');

  put($('stocks').tBodies[0], state.stocks.map((q) => `<tr><td><button data-key="${esc(q.symbol)}" aria-pressed="${q.symbol === picked}">${esc(q.symbol)}${q.name === q.symbol ? '' : `<small>${esc(q.name)}</small>`}</button></td>
    <td>${q.price ? usd(q.price) : 'None yet'}${q.price && q.stale ? '<small>closed</small>' : ''}</td><td>${change(q)}</td>
    <td>${q.facts ? pct(q.facts.month) : ''}</td><td>${q.facts && q.facts.year !== null ? pct(q.facts.year) : ''}</td></tr>`).join(''));
  $('remove').textContent = `Remove ${picked}`;
  $('crash').hidden = !state.simulated;
  for (const key of LIMITS) if (!$(key).dataset.edited) $(key).value = state.settings[key];
  put($('journal'), state.journal.map((j) => `<li>${esc(j.text)}<small>${time(j.ts)}</small></li>`).join('') || '<li>No warnings so far.</li>');
  const news = $('only').checked ? state.news.filter((i) => i.symbols.includes(picked)) : state.news;
  put($('news'), news.map((i) => {
    const text = i.url ? `<a href="${esc(i.url)}" rel="noopener noreferrer" target="_blank">${esc(i.headline)}</a>` : esc(i.headline);
    const read = i.score <= -0.2 ? '<span class="down">Bad for the price</span>' : i.score >= 0.2 ? '<span class="up">Good for the price</span>' : 'Neutral';
    const about = i.symbols.length > 5 ? `${i.symbols.length} stocks` : i.symbols.join(', ') || 'Market';
    return `<li>${text}<small>${time(i.ts)} · ${esc(about)} · ${read}</small></li>`;
  }).join('') || '<li>No headlines yet.</li>');

  $('note').textContent = document.documentElement.dataset.source === 'demo'
    ? 'This demo runs inside your browser. The companies, prices and news are invented, and everything resets when you reload.'
    : state.simulated ? 'The companies, prices and news are invented. See the README to connect real prices.' : 'Prices are from the IEX exchange through Alpaca and can differ slightly from other venues.';
  if (state.feedError) problem(`Trouble getting market data: ${state.feedError}`);
}

function drawChart(s, points, f, live) {
  const box = $('chart');
  const w = box.clientWidth, h = box.clientHeight;
  if (points.length < 2) return put(box, '');
  const all = [...points, ...(f ? [f.low, f.high] : [])];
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
    return `<line x1="0" x2="${end}" y1="${y(p)}" y2="${y(p)}" stroke="var(--line)"/><text x="${end + 8}" y="${y(p) + 4}">${(p / 100).toFixed(2)}</text>`;
  }).join('');
  let tip = '';
  if (hover !== null && hover <= end) {
    const i = Math.round((Math.min(hover, now) / now) * (points.length - 1));
    const future = hover > now + 6 && f;
    const ago = points.length - 1 - i;
    const label = future ? `Likely ${(f.low / 100).toFixed(2)} to ${(f.high / 100).toFixed(2)}` : usd(points[i]) + (live || !ago ? '' : `, ${ago} trading ${ago === 1 ? 'day' : 'days'} ago`);
    const tx = future ? hover : x(i), tw = label.length * 7.4 + 16;
    const left = Math.max(0, Math.min(tx - tw / 2, w - tw));
    tip = `<line x1="${tx}" x2="${tx}" y1="0" y2="${h - bottom}" stroke="var(--soft)"/>${future ? '' : `<circle cx="${tx}" cy="${y(points[i])}" r="5" fill="var(--ink)"/>`}
      <rect x="${left}" y="0" width="${tw}" height="26" rx="5" fill="var(--ink)"/><text x="${left + tw / 2}" y="18" text-anchor="middle" style="fill:#0b1433;font-weight:700">${label}</text>`;
  }
  put(box, `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Recent price of ${esc(s.symbol)} with the likely range ahead">${grid}${cone}
    <path d="${line}" fill="none" stroke="var(--cyan)" stroke-width="2" stroke-linejoin="round"/><circle cx="${now}" cy="${y(s.price)}" r="5" fill="var(--sun)"/>
    <text x="0" y="${h - 4}">${live ? 'Earlier' : 'A year ago'}</text><text x="${now}" y="${h - 4}" text-anchor="middle">Now</text><text x="${w}" y="${h - 4}" text-anchor="end">${live ? 'Next' : 'In a month'}</text>${tip}</svg>`);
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

function look(symbol) {
  picked = symbol;
  hover = null;
  $('reply').textContent = '';
  draw();
  $('chartbox').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
for (const id of ['stocks', 'ahead']) $(id).addEventListener('click', (e) => {
  const b = e.target.closest('[data-key]');
  if (b) look(b.dataset.key);
});
$('movers').addEventListener('click', async (e) => {
  const symbol = e.target.closest('[data-key]')?.dataset.key;
  if (symbol && (await attempt($('reply'), `Now watching ${symbol}.`, 'watch', { symbol }))) look(symbol);
});
$('asks').addEventListener('click', (e) => {
  const b = e.target.closest('[data-key]');
  if (!b) return;
  const [what, ...rest] = b.dataset.key.split(' ');
  if (what === 'see') look(rest.join(' '));
  else attempt($('reply'), '', 'dismiss', { key: rest.join(' ') });
});
$('add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const symbol = $('symbol').value.trim().toUpperCase();
  $('reply').textContent = 'Looking it up…';
  if (await attempt($('reply'), '', 'watch', { symbol })) {
    $('symbol').value = '';
    look(symbol === 'XAU' && !stock('XAU') ? 'GLD' : symbol); // real gold is followed through a fund
  }
});
$('remove').addEventListener('click', () => attempt($('reply'), `Removed ${picked}.`, 'unwatch', { symbol: picked }));
$('spans').addEventListener('change', () => { hover = null; draw(); });
$('only').addEventListener('change', draw);
$('crash').addEventListener('click', () => attempt($('saved'), 'A sell-off is starting. Watch the agent.', 'crash', {}));
$('limits').addEventListener('input', (e) => { e.target.dataset.edited = '1'; $('saved').textContent = ''; });
$('limits').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (await attempt($('saved'), 'Saved.', 'settings', Object.fromEntries(LIMITS.map((k) => [k, $(k).valueAsNumber])))) {
    for (const k of LIMITS) delete $(k).dataset.edited;
  }
});
$('chart').addEventListener('pointermove', (e) => { hover = e.clientX - $('chart').getBoundingClientRect().left; draw(); });
$('chart').addEventListener('pointerleave', () => { hover = null; draw(); });
const resize = new ResizeObserver(draw);
resize.observe($('chart'));
