import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { accountsFromEnv, checkCredentials, readCookie, sessionCookie, clearedSessionCookie, SESSION_COOKIE } from './auth.js';
import { createHubLink, attachFeedClient } from './zerodhaFeed.js';
import { createContractsStore } from './contracts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.set('trust proxy', 1); // Railway terminates TLS in front of us
app.use(express.json());

const PORT = process.env.PORT || 8080;
// Megatrader order routing is off: the autobot paper-trades in the browser.
// const MEGATRADER_API = process.env.MEGATRADER_API_URL || 'http://192.168.6.164:16006';

// Live prices come from Zerodha through the funnel ws-hub (server-to-server /internal path).
const HUB_WS_URL = process.env.HUB_WS_URL || 'wss://ws-hub-production-115e.up.railway.app/internal';
const HUB_SHARED_SECRET = process.env.HUB_SHARED_SECRET || '';

const accounts = accountsFromEnv(process.env);
if (!accounts.length) console.error('[auth] No logins configured. Set MASTER_USERNAME and MASTER_PASSWORD, or MASTER_USERS.');

// Session management (in-memory) — keyed by username, one session per user
const activeSessions = new Map();

function userForToken(token) {
  if (!token) return null;
  for (const [username, session] of activeSessions) {
    if (session.sessionToken === token) return username;
  }
  return null;
}

const userForRequest = (req) => userForToken(readCookie(req.headers.cookie, SESSION_COOKIE));
const isSecure = (req) => req.secure;

// --- Auth endpoints ---
app.post('/api/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.json({ ok: false, error: 'Username and password are required.' });

  const name = checkCredentials(accounts, username, password);
  if (!name) {
    console.warn(`[auth] Login rejected for "${String(username).trim().slice(0, 40)}"`);
    return res.json({ ok: false, error: 'Invalid username or password.' });
  }

  const sessionToken = crypto.randomBytes(32).toString('hex');
  activeSessions.set(name, { sessionToken, connectedAt: Date.now() });
  console.log(`[auth] Login SUCCESS for ${name}`);
  res.setHeader('Set-Cookie', sessionCookie(sessionToken, { secure: isSecure(req) }));
  return res.json({ ok: true, user: { username: name }, sessionToken });
});

app.post('/api/logout', (req, res) => {
  const { sessionToken } = req.body || {};
  for (const [username, session] of activeSessions) {
    if (session.sessionToken === sessionToken) {
      activeSessions.delete(username);
      break;
    }
  }
  res.setHeader('Set-Cookie', clearedSessionCookie({ secure: isSecure(req) }));
  res.json({ ok: true });
});

app.post('/api/validate-session', (req, res) => {
  const { sessionToken } = req.body || {};
  if (!sessionToken) return res.json({ ok: false });
  for (const [username, session] of activeSessions) {
    if (session.sessionToken === sessionToken) {
      // Re-issue the cookie so sessions from before the cookie existed can open /ws and /autobot.
      res.setHeader('Set-Cookie', sessionCookie(sessionToken, { secure: isSecure(req) }));
      return res.json({ ok: true, user: { username } });
    }
  }
  return res.json({ ok: false });
});

// --- Live option contracts (strikes, expiries, lot sizes) from Kite's public dumps ---
const contractsStore = createContractsStore();
app.get('/api/contracts', async (req, res) => {
  if (!userForRequest(req)) return res.status(401).json({ error: 'Sign in first.' });
  try {
    const snap = await contractsStore.get();
    res.set('Cache-Control', 'private, max-age=300');
    res.type('application/json');
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      res.set('Content-Encoding', 'gzip');
      return res.send(snap.gzip);
    }
    return res.send(snap.json);
  } catch (err) {
    return res.status(502).json({ error: 'kite_error', message: err.message });
  }
});

// --- Megatrader API proxy: off. Orders are paper-traded, and the broker host is not reachable from Railway. ---
/*
app.all('/megatrader-api/*', async (req, res) => {
  if (!userForRequest(req)) return res.status(401).json({ Error: 'Sign in first.' });
  const targetPath = req.originalUrl.replace(/^\/megatrader-api/, '');
  const targetUrl = `${MEGATRADER_API}${targetPath}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    // Strip hop-by-hop and length/encoding headers — body is re-serialized so
    // forwarding stale content-length makes Node fetch hang waiting for body.
    const headers = { ...req.headers };
    delete headers.host;
    delete headers.connection;
    delete headers['content-length'];
    delete headers['accept-encoding'];
    delete headers['content-encoding'];
    delete headers['transfer-encoding'];

    const fetchOpts = {
      method: req.method,
      headers,
      signal: controller.signal,
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      fetchOpts.body = JSON.stringify(req.body);
      fetchOpts.headers['content-type'] = 'application/json';
    }

    const upstream = await fetch(targetUrl, fetchOpts);
    const contentType = upstream.headers.get('content-type') || '';
    res.status(upstream.status);
    if (contentType.includes('json')) {
      res.json(await upstream.json());
    } else {
      res.send(await upstream.text());
    }
  } catch (err) {
    const isTimeout = err.name === 'AbortError';
    console.error(`[API Proxy] ${isTimeout ? 'TIMEOUT' : 'Error'} ${req.method} ${targetUrl}: ${err.message}`);
    res.status(isTimeout ? 504 : 502).json({
      Error: isTimeout
        ? `Upstream timeout reaching ${MEGATRADER_API} — check network/whitelist`
        : `Proxy error: ${err.message}`,
    });
  } finally {
    clearTimeout(timeoutId);
  }
});
*/

// --- Serve static files ---
// Main app
const mainDist = path.join(__dirname, '..', 'dist');
app.use(express.static(mainDist));

// Autobot app at /autobot/ — pages need a signed-in session (assets stay public)
const autobotDist = path.join(__dirname, '..', 'dist-autobot');
app.use('/autobot', (req, res, next) => {
  const isPage = req.method === 'GET' && !path.extname(req.path);
  if (isPage && !userForRequest(req)) return res.redirect('/');
  next();
});
app.use('/autobot', express.static(autobotDist));

// SPA fallback for autobot
app.get('/autobot/*', (req, res) => {
  res.sendFile(path.join(autobotDist, 'index.html'));
});

// SPA fallback for main app (must be last)
app.get('*', (req, res) => {
  if (req.url.startsWith('/api/') || req.url.startsWith('/megatrader-api/')) return;
  res.sendFile(path.join(mainDist, 'index.html'));
});

// --- HTTP Server + WebSocket ---
const server = createServer(app);
const hub = HUB_SHARED_SECRET ? createHubLink({ url: HUB_WS_URL, secret: HUB_SHARED_SECRET }).start() : null;
if (!hub) console.error('[feed] HUB_SHARED_SECRET not set — live prices are off');

const wss = new WebSocketServer({
  server,
  path: '/ws',
  // Only signed-in users get the feed (the browser sends the session cookie on the upgrade).
  verifyClient: ({ req }, done) => (userForRequest(req) ? done(true) : done(false, 401, 'Sign in first')),
});

wss.on('connection', (clientWs) => {
  if (!hub) return clientWs.close(1013, 'Live prices are not configured');
  attachFeedClient(clientWs, hub);
});

// --- Log outbound IP (for Megatrader order API whitelisting) ---
server.listen(PORT, async () => {
  console.log(`[Server] Running on port ${PORT}`);
  console.log(`[Server] Price feed: Zerodha via ${HUB_WS_URL}`);
  console.log(`[Server] Logins: ${accounts.map((a) => a.username).join(', ') || 'none'}`);
  console.log('[Server] Orders: paper trading (Megatrader off)');
  contractsStore.get().catch(() => {}); // warm the contracts cache
  try {
    const res = await fetch('https://api.ipify.org?format=text');
    const ip = await res.text();
    console.log(`[Server] Outbound IP: ${ip}`);
  } catch {
    console.log('[Server] Could not resolve outbound IP');
  }
});
