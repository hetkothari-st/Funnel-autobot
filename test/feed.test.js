import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer, WebSocket } from 'ws';
import { toKiteToken, parseKiteFrame, createHubLink, attachFeedClient } from '../server/zerodhaFeed.js';
import { parseUsers, accountsFromEnv, checkCredentials, readCookie } from '../server/auth.js';

// ── Kite binary builders ─────────────────────────────────────────────
function indexPacket(token, ltpPaise) {
    const b = Buffer.alloc(32);
    b.writeInt32BE(token, 0);
    b.writeInt32BE(ltpPaise, 4);
    return b;
}
function fullPacket(token, ltpPaise, bids, asks) {
    const b = Buffer.alloc(184);
    b.writeInt32BE(token, 0);
    b.writeInt32BE(ltpPaise, 4);
    b.writeInt32BE(1000, 16); // volume
    bids.forEach(([qty, p], i) => { b.writeInt32BE(qty, 64 + i * 12); b.writeInt32BE(p, 68 + i * 12); });
    asks.forEach(([qty, p], i) => { b.writeInt32BE(qty, 124 + i * 12); b.writeInt32BE(p, 128 + i * 12); });
    return b;
}
function frame(...packets) {
    const parts = [Buffer.alloc(2)];
    parts[0].writeInt16BE(packets.length, 0);
    for (const p of packets) {
        const len = Buffer.alloc(2);
        len.writeInt16BE(p.length, 0);
        parts.push(len, p);
    }
    return Buffer.concat(parts);
}

test('toKiteToken maps Megatrader quotes to Kite instrument tokens', () => {
    assert.equal(toKiteToken({ Tkn: '26000', Xchg: 'NSE' }), 256265);
    assert.equal(toKiteToken({ Tkn: '26009', Xchg: 'NSE' }), 260105);
    assert.equal(toKiteToken({ Tkn: '1', Xchg: 'BSE' }), 265);
    assert.equal(toKiteToken({ Tkn: '52816', Xchg: 'NSEFO' }), 13520898);
    assert.equal(toKiteToken({ Tkn: 824507, Xchg: 'BSEFO' }), 211073797);
    assert.equal(toKiteToken({ Tkn: 'abc', Xchg: 'NSEFO' }), null);
    assert.equal(toKiteToken({ Tkn: '5', Xchg: 'MCX' }), null);
});

test('parseKiteFrame turns index and full packets into the app shape', () => {
    const out = parseKiteFrame(frame(
        indexPacket(256265, 2595050),
        fullPacket(13520898, 12345, [[650, 12300], [130, 12295]], [[975, 12350]]),
    ));
    assert.equal(out.length, 2);
    assert.equal(out[0].kind, 'index');
    assert.deepEqual([out[0].packet.Tkn, out[0].packet.Price, out[0].packet.iv], ['26000', 25950.5, 25950.5]);
    const d = out[1];
    assert.equal(d.kind, 'depth');
    assert.equal(d.packet.Tkn, '52816');
    assert.equal(d.packet.LP, 123.45);
    assert.equal(d.packet.Volume, 1000);
    assert.deepEqual(d.packet.depths[0], { BQ: 650, BP: 123, BO: 0, SQ: 975, SP: 123.5, SO: 0 });
    assert.equal(d.packet.depths.length, 5);
    assert.deepEqual(parseKiteFrame(Buffer.from([0])), []);
});

test('login accounts come from env, ignore username case, and need the right password', () => {
    assert.deepEqual(parseUsers('a:p1, b:p:2 ,bad'), [{ username: 'a', password: 'p1' }, { username: 'b', password: 'p:2' }]);
    const accounts = accountsFromEnv({ MASTER_USERNAME: 'first', MASTER_PASSWORD: 'one', MASTER_USERS: 'second:two' });
    assert.equal(checkCredentials(accounts, 'Second', 'two'), 'second');
    assert.equal(checkCredentials(accounts, 'first', 'one'), 'first');
    assert.equal(checkCredentials(accounts, 'first', 'two'), null);
    assert.equal(checkCredentials(accounts, undefined, 'x'), null);
    assert.equal(checkCredentials([], 'a', 'b'), null);
    assert.equal(readCookie('x=1; autobot_session=abc%3D; y=2', 'autobot_session'), 'abc=');
});

test('end to end: browser client gets only its own depth and indices from the hub', async () => {
    const SECRET = 'hub-secret';
    const hubMsgs = [];
    let hubSocket;
    const hub = new WebSocketServer({ port: 0 });
    const gotHeader = new Promise((resolve) => hub.on('connection', (ws, req) => {
        hubSocket = ws;
        ws.on('message', (m) => hubMsgs.push(JSON.parse(m.toString())));
        resolve(req.headers['x-hub-secret']);
    }));
    await new Promise((r) => hub.on('listening', r));
    const link = createHubLink({ url: `ws://127.0.0.1:${hub.address().port}/internal`, secret: SECRET, log: {} }).start();

    const app = new WebSocketServer({ port: 0 });
    app.on('connection', (ws) => attachFeedClient(ws, link));
    await new Promise((r) => app.on('listening', r));

    try {
        assert.equal(await gotHeader, SECRET);
        const client = new WebSocket(`ws://127.0.0.1:${app.address().port}`);
        const received = [];
        client.on('message', (m) => received.push(JSON.parse(m.toString())));
        await new Promise((r) => client.on('open', r));

        client.send(JSON.stringify({ Type: 'Login', Data: { LoginId: 'x', Password: 'x' } }));
        client.send(JSON.stringify({ Type: 'TokenRequest', Data: { SubType: true, FeedType: 2, quotes: [{ Tkn: '52816', Xchg: 'NSEFO' }] } }));
        await new Promise((r) => setTimeout(r, 100));

        assert.ok(hubMsgs.some((m) => m.a === 'subscribe' && m.v.includes(13520898)), 'hub asked for the option');
        assert.ok(hubMsgs.some((m) => m.a === 'mode' && m.v[0] === 'full' && m.v[1].includes(13520898)));

        hubSocket.send(frame(
            indexPacket(260105, 5700000),
            fullPacket(13520898, 10000, [[65, 9990]], [[130, 10010]]),
            fullPacket(13521154, 20000, [[1, 1]], [[1, 1]]), // not requested by this client
        ));
        await new Promise((r) => setTimeout(r, 100));

        assert.deepEqual(received[0], { Type: 'Login', Data: { Error: null } });
        const index = received.find((m) => m.Type === 'IndexData');
        assert.equal(index.Data[0].Tkn, '26009');
        assert.equal(index.Data[0].Price, 57000);
        const depth = received.find((m) => m.Type === 'Depth');
        assert.deepEqual(depth.Data.map((p) => p.Tkn), ['52816']);
        assert.equal(depth.Data[0].depths[0].BQ, 65);
        client.close();
    } finally {
        link.stop();
        await new Promise((r) => app.close(r));
        await new Promise((r) => hub.close(r));
    }
});
