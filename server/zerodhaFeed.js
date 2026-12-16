import { WebSocket } from 'ws';

// Serves the browser's Megatrader-style feed protocol (/ws) from Zerodha ticks.
//
// One server-side connection goes to the funnel ws-hub's /internal path (auth: the
// X-Hub-Secret header, HUB_SHARED_SECRET). The hub relays Kite's binary ticks for
// every subscribed instrument to every connection, so each browser client keeps its
// own token set and only receives packets it asked for.
//
// Browser -> server (unchanged Megatrader messages):
//   { Type: 'Login', Data: {...} }                                       -> { Type: 'Login', Data: { Error: null } }
//   { Type: 'TokenRequest', Data: { SubType, FeedType, quotes: [{ Tkn, Xchg }] } }
//   { Type: 'Info', ... }                                                (heartbeat, ignored)
// Server -> browser:
//   { Type: 'Depth', Data: [{ Tkn, LP, ltp, depths: [{ BP, BQ, SP, SQ }], ... }] }
//   { Type: 'IndexData', Data: [{ Tkn, Price, iv, ltp, ... }] }

// Megatrader index tokens <-> Kite instrument tokens.
const INDEX_TO_KITE = { 'NSE:26000': 256265, 'NSE:26009': 260105, 'BSE:1': 265 };
const KITE_TO_INDEX = { 256265: '26000', 260105: '26009', 265: '1' };
// Kite instrument_token = exchange_token * 256 + segment code.
const SEGMENT_CODE = { NSEFO: 2, NFO: 2, BSEFO: 5, BFO: 5 };

// { Tkn, Xchg } -> Kite instrument token, or null when it cannot be mapped.
export function toKiteToken(quote) {
    if (!quote || quote.Tkn === undefined || quote.Tkn === null) return null;
    const tkn = String(quote.Tkn).trim();
    const xchg = String(quote.Xchg || '').toUpperCase();
    const index = INDEX_TO_KITE[`${xchg === 'NSECM' ? 'NSE' : xchg === 'BSECM' ? 'BSE' : xchg}:${tkn}`];
    if (index) return index;
    const code = SEGMENT_CODE[xchg];
    if (!code || !/^\d+$/.test(tkn)) return null;
    return Number(tkn) * 256 + code;
}

const price = (paise) => paise / 100;

// One Kite binary packet -> { kind: 'index'|'depth'|'quote'|'ltp', packet } in the app's shape.
export function parseKitePacket(buf) {
    const len = buf.length;
    if (len < 8) return null;
    const token = buf.readInt32BE(0);
    const ltp = price(buf.readInt32BE(4));
    const now = Date.now();

    if (len === 28 || len === 32) {
        const tkn = KITE_TO_INDEX[token] ?? String(token);
        return {
            kind: 'index', token,
            packet: {
                Tkn: tkn, Token: tkn, Price: ltp, iv: ltp, ltp, LastTradedPrice: ltp,
                High: price(buf.readInt32BE(8)), Low: price(buf.readInt32BE(12)),
                Open: price(buf.readInt32BE(16)), Close: price(buf.readInt32BE(20)),
                Change: price(buf.readInt32BE(24)), _receivedAt: now,
            },
        };
    }

    const tkn = String(Math.floor(token / 256));
    if (len < 44) return { kind: 'ltp', token, packet: { Tkn: tkn, Token: tkn, LP: ltp, ltp, _receivedAt: now } };

    const packet = {
        Tkn: tkn, Token: tkn, LP: ltp, ltp, LTP: ltp,
        LastTradedQty: buf.readInt32BE(8), ATP: price(buf.readInt32BE(12)),
        Volume: buf.readInt32BE(16), TotalBuyQ: buf.readInt32BE(20), TotalSellQ: buf.readInt32BE(24),
        Open: price(buf.readInt32BE(28)), High: price(buf.readInt32BE(32)),
        Low: price(buf.readInt32BE(36)), Close: price(buf.readInt32BE(40)),
        _receivedAt: now,
    };
    if (len < 184) return { kind: 'quote', token, packet };

    packet.OI = buf.readInt32BE(48);
    const depths = [];
    // 5 bids at bytes 64-123, then 5 asks at 124-183; each 12 bytes: qty, price, orders(2), pad(2).
    for (let i = 0; i < 5; i++) {
        const bid = 64 + i * 12;
        const ask = 124 + i * 12;
        depths.push({
            BQ: buf.readInt32BE(bid), BP: price(buf.readInt32BE(bid + 4)), BO: buf.readInt16BE(bid + 8),
            SQ: buf.readInt32BE(ask), SP: price(buf.readInt32BE(ask + 4)), SO: buf.readInt16BE(ask + 8),
        });
    }
    packet.depths = depths;
    return { kind: 'depth', token, packet };
}

// A Kite binary frame: int16 count, then per packet int16 length + payload.
export function parseKiteFrame(buf) {
    const out = [];
    if (buf.length < 2) return out; // 1-byte heartbeat
    const count = buf.readInt16BE(0);
    let off = 2;
    for (let i = 0; i < count && off + 2 <= buf.length; i++) {
        const len = buf.readInt16BE(off);
        off += 2;
        if (off + len > buf.length) break;
        const p = parseKitePacket(buf.subarray(off, off + len));
        if (p) out.push(p);
        off += len;
    }
    return out;
}

const INDEX_TOKENS = Object.values(INDEX_TO_KITE);

// Shared connection to the hub. Remembers every token any client asked for and
// replays them after a reconnect.
export function createHubLink({ url, secret, WebSocketImpl = WebSocket, log = console }) {
    const tokens = new Set(INDEX_TOKENS);
    const listeners = new Set();
    let ws = null;
    let attempt = 0;
    let stopped = false;

    const send = (msg) => { if (ws?.readyState === WebSocketImpl.OPEN) ws.send(JSON.stringify(msg)); };
    const subscribeAll = (list) => {
        if (!list.length) return;
        send({ a: 'subscribe', v: list });
        send({ a: 'mode', v: ['full', list] });
    };

    function connect() {
        if (stopped) return;
        ws = new WebSocketImpl(url, { headers: { 'X-Hub-Secret': secret } });
        ws.on('open', () => {
            attempt = 0;
            log.log?.(`[feed] connected to Zerodha hub; subscribing ${tokens.size} tokens`);
            subscribeAll([...tokens]);
        });
        ws.on('message', (data, isBinary) => {
            if (!isBinary) return; // market_status / auth notices
            const packets = parseKiteFrame(Buffer.isBuffer(data) ? data : Buffer.from(data));
            if (packets.length) listeners.forEach((l) => l(packets));
        });
        ws.on('close', (code) => {
            if (stopped) return;
            const delay = Math.min(2000 * 2 ** attempt++, 30000);
            log.warn?.(`[feed] hub connection closed (${code}); retrying in ${delay / 1000}s`);
            setTimeout(connect, delay);
        });
        ws.on('error', (err) => log.error?.('[feed] hub error:', err.message));
    }

    return {
        start() { connect(); return this; },
        stop() { stopped = true; ws?.close(); },
        connected: () => ws?.readyState === WebSocketImpl.OPEN,
        subscribe(list) {
            const fresh = list.filter((t) => !tokens.has(t));
            fresh.forEach((t) => tokens.add(t));
            subscribeAll(fresh);
        },
        onPackets(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
}

// Handles one browser /ws connection on top of the shared hub link.
export function attachFeedClient(clientWs, hub) {
    const wanted = new Set(INDEX_TOKENS); // indices are always streamed, as the broker did

    const send = (type, data) => {
        if (clientWs.readyState === WebSocket.OPEN) clientWs.send(JSON.stringify({ Type: type, Data: data }));
    };

    const off = hub.onPackets((packets) => {
        const depth = [];
        const index = [];
        for (const p of packets) {
            if (!wanted.has(p.token)) continue;
            if (p.kind === 'index') index.push(p.packet);
            else if (p.kind === 'depth') depth.push(p.packet);
        }
        if (index.length) send('IndexData', index);
        if (depth.length) send('Depth', depth);
    });

    clientWs.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw.toString()); } catch { return; }
        if (msg?.Type === 'Login') return send('Login', { Error: null });
        if (msg?.Type !== 'TokenRequest' || !Array.isArray(msg.Data?.quotes)) return;
        if (msg.Data.SubType === false) {
            for (const q of msg.Data.quotes) {
                const t = toKiteToken(q);
                if (t && !INDEX_TOKENS.includes(t)) wanted.delete(t);
            }
            return;
        }
        const list = msg.Data.quotes.map(toKiteToken).filter(Boolean);
        list.forEach((t) => wanted.add(t));
        hub.subscribe(list);
    });

    const cleanup = () => off();
    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);
}
