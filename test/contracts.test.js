import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInstrumentDump, createContractsStore } from '../server/contracts.js';

const HEADER = 'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange';
const NFO = [
    HEADER,
    '13520898,52816,NIFTY26D2225950CE,"NIFTY",0,2026-12-22,25950,0.05,65,CE,NFO-OPT,NFO',
    '13000002,50781,NIFTY26D1525950CE,"NIFTY",0,2026-12-15,25950,0.05,65,CE,NFO-OPT,NFO', // expired
    '13000258,50782,NIFTY26DECFUT,"NIFTY",0,2026-12-29,0,0.1,65,FUT,NFO-FUT,NFO', // future, not an option
    '13000770,50784,BANKNIFTY26DEC57000CE,"BANKNIFTY",0,2026-12-29,57000,0.05,30,CE,NFO-OPT,NFO',
    '',
].join('\n');
const BFO = [
    HEADER,
    '211073797,824507,SENSEX26D2484400CE,"SENSEX",0,2026-12-24,84400,0.05,20,CE,BFO-OPT,BFO',
    '211073800,824510,SENSEX2710784400CE,"SENSEX",0,2027-01-07,84400,0.05,25,CE,BFO-OPT,BFO',
].join('\n');

test('parseInstrumentDump keeps live index options with their lot size', () => {
    assert.deepEqual(parseInstrumentDump(NFO, 'NFO', '2026-12-17'), [
        { t: '52816', i: 13520898, s: 'NIFTY', e: '2026-12-22T14:30:00', st: '25950.00000', p: 'CE', l: 65 },
        { t: '50784', i: 13000770, s: 'BANKNIFTY', e: '2026-12-29T14:30:00', st: '57000.00000', p: 'CE', l: 30 },
    ]);
    // SENSEX lot size changes between expiries; each contract carries its own.
    assert.deepEqual(parseInstrumentDump(BFO, 'BFO', '2026-12-17').map((r) => [r.s, r.t, r.l]), [['BSX', '824507', 20], ['BSX', '824510', 25]]);
});

test('contracts store downloads both exchanges once and caches the day', async () => {
    const calls = [];
    const fetchImpl = async (url) => {
        calls.push(String(url));
        return new Response(String(url).endsWith('/NFO') ? NFO : BFO);
    };
    const store = createContractsStore({ fetchImpl, now: () => Date.parse('2026-12-17T04:30:00Z'), log: {} });
    const a = await store.get();
    const b = await store.get();
    assert.equal(a, b);
    assert.equal(calls.length, 2);
    assert.equal(a.contracts.length, 4);
    assert.deepEqual(JSON.parse(a.json).contracts[0].l, 65);
});
