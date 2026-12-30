import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Desk, InputError } from '../public/engine/desk.js';
import { SimFeed } from '../public/engine/sim.js';
import { AlpacaFeed, instrument } from './alpaca.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

const digest = (s) => createHash('sha256').update(s).digest();

export function createServer({ desk, feed, crash, password, save = () => {} }) {
  const clients = new Set();
  const publish = () => {
    if (!clients.size) return;
    const data = `data: ${JSON.stringify(desk.snapshot())}\n\n`;
    for (const res of clients) res.write(data);
  };

  const allowed = (req) => {
    if (password) {
      const [, encoded = ''] = (req.headers.authorization ?? '').split(' ');
      const given = Buffer.from(encoded, 'base64').toString().split(':').slice(1).join(':');
      return timingSafeEqual(digest(given), digest(password));
    }
    return true;
  };

  const actions = {
    '/api/dismiss': (b) => desk.dismiss(b),
    '/api/settings': (b) => desk.configure(b),
    '/api/watch': async (b) => {
      const symbol = typeof b.symbol === 'string' ? b.symbol.trim().toUpperCase() : '';
      if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(symbol)) throw new InputError('Enter a ticker symbol, such as AAPL.');
      if (Object.hasOwn(desk.quotes, symbol)) return;
      if (Object.keys(desk.quotes).length >= 50) throw new InputError('Your list is full at 50 stocks. Remove one first.');
      const found = await feed.add(symbol);
      if (!found) throw new InputError(`No stock found for ${symbol}.${desk.simulated ? ' This is the invented market; connect real prices to look up any US stock.' : ''}`);
      if (Object.hasOwn(desk.quotes, found.symbol)) return; // already there under its other name
      desk.watch(found);
      desk.apply(await (feed.poll ?? feed.step).call(feed));
    },
    '/api/unwatch': (b) => {
      desk.unwatch(b.symbol);
      feed?.remove?.(b.symbol);
    },
    ...(crash && { '/api/crash': () => crash() }),
  };

  const server = http.createServer(async (req, res) => {
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      let url;
      try {
        url = new URL(req.url, `http://${req.headers.host}`);
      } catch {
        return send(400, { error: 'Bad address.' });
      }
      // Without a password only this computer may connect; checking the name stops other sites
      // from pointing their own domain here.
      if (!password && !LOOPBACK.has(url.hostname.replace(/^\[|\]$/g, ''))) return send(403, { error: 'Not allowed.' });
      if (!allowed(req)) return send(401, { error: 'Password needed.' }, { 'www-authenticate': 'Basic realm="Lookout"' });

      if (req.method === 'POST') {
        const run = Object.hasOwn(actions, url.pathname) && actions[url.pathname];
        if (!run) return send(404, { error: 'Not found.' });
        const { origin } = req.headers;
        if (origin && URL.parse?.(origin)?.host !== url.host) return send(403, { error: 'Not allowed.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'Send JSON.' });
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 10_000) return send(413, { error: 'Too large.' }, { connection: 'close' });
        }
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          body = null;
        }
        if (!body || typeof body !== 'object') return send(400, { error: 'Send JSON.' });
        try {
          await run(body);
        } catch (e) {
          if (e instanceof InputError || e instanceof RangeError) return send(400, { error: e.message });
          throw e;
        }
        save();
        publish();
        return send(200, desk.snapshot());
      }
      if (req.method !== 'GET') return send(405, { error: 'Not allowed.' });

      if (url.pathname === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        res.write(`data: ${JSON.stringify(desk.snapshot())}\n\n`);
        clients.add(res);
        res.on('close', () => clients.delete(res));
        return;
      }
      let name;
      try {
        name = decodeURIComponent(url.pathname);
      } catch {
        return send(400, { error: 'Bad address.' });
      }
      const file = path.join(PUBLIC, name === '/' ? 'index.html' : name);
      const type = TYPES[path.extname(file)];
      if (!file.startsWith(PUBLIC + path.sep) || !type) return send(404, { error: 'Not found.' });
      let body;
      try {
        body = readFileSync(file, 'utf8');
      } catch {
        return send(404, { error: 'Not found.' });
      }
      if (type === 'text/html') body = body.replace('data-source="demo"', 'data-source="server"');
      return send(200, body, { 'content-type': `${type}; charset=utf-8` });
    } catch (e) {
      console.error(e);
      if (!res.headersSent) send(500, { error: 'Something went wrong on the server.' });
      else res.end();
    }
  });
  return { server, publish };
}

function start() {
  const env = process.env;
  const host = env.HOST ?? '127.0.0.1';
  const port = Number(env.PORT ?? 3000);
  const password = env.LOOKOUT_PASSWORD;
  if (!LOOPBACK.has(host) && !password) {
    console.error('Set LOOKOUT_PASSWORD before opening Lookout to other computers.');
    process.exit(1);
  }
  const live = Boolean(env.ALPACA_KEY_ID && env.ALPACA_SECRET_KEY);
  const file = path.join(env.DATA_DIR ?? path.join(ROOT, 'data'), live ? 'research-live.json' : 'research-simulated.json');
  let saved;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    // A damaged file must stop the start, or the next save would wipe the watch list.
    if (e.code !== 'ENOENT') throw new Error(`Could not read ${file}: ${e.message}`);
  }
  const save = () => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(desk));
    renameSync(`${file}.tmp`, file);
  };

  let feed;
  if (live) {
    const symbols = (env.SYMBOLS ?? 'AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA,JPM,SPY,QQQ,XAU').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    feed = new AlpacaFeed({ key: env.ALPACA_KEY_ID, secret: env.ALPACA_SECRET_KEY, symbols: saved ? Object.keys(saved.quotes) : [...new Set(symbols)] });
  } else {
    feed = new SimFeed({ quotes: saved?.quotes });
  }
  const instruments = live ? feed.symbols.map(instrument) : saved ? feed.all.filter((i) => saved.quotes[i.symbol]) : feed.instruments;
  const desk = new Desk({ instruments, simulated: !live, saved, maxAgeMs: live ? 5 * 60_000 : Infinity });
  if (!live && !saved) for (let i = 300; i > 0; i--) desk.apply(feed.step(Date.now() - i * 1000));

  const { server, publish } = createServer({ desk, feed, password, save, crash: live ? null : () => feed.crash() });
  const every = live ? 15_000 : 1000;
  const tick = async () => {
    try {
      const batch = live ? await feed.poll() : feed.step();
      desk.feedError = batch.errors?.length ? batch.errors.join('; ') : null;
      desk.apply(batch);
      save();
    } catch (e) {
      desk.feedError = e.message;
      console.error(e);
    }
    publish();
    setTimeout(tick, every);
  };
  server.listen(port, host, () => {
    console.log(`Lookout is running at http://${host}:${port} with ${live ? 'real prices from Alpaca' : 'a simulated market'}.`);
    tick();
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();
