import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTriggerLevels, MAX_DEPTH_AGE_MS } from '../megatrader_autobot/src/engine/triggerRules.js';

const NOW = 1_000_000;
const book = (levels, age = 0) => ({ _receivedAt: NOW - age, depths: levels });
const lvl = (BQ, BP, SQ = 0, SP = 0) => ({ BQ, BP, SQ, SP });

test('threshold of 1 lakh never fires on smaller queues', () => {
    const depth = book([lvl(99999, 120), lvl(60000, 119), lvl(25000, 118), lvl(5000, 117), lvl(100, 116)]);
    assert.deepEqual(findTriggerLevels(depth, { side: 'buy', threshold: 100000, strictWholeRupee: false, now: NOW }), []);
});

test('fires at exactly the threshold and reports the level and queue', () => {
    const depth = book([lvl(500, 121), lvl(100000, 120)]);
    assert.deepEqual(
        findTriggerLevels(depth, { side: 'buy', threshold: 100000, strictWholeRupee: false, now: NOW }),
        [{ level: 2, price: 120, observedQty: 100000 }],
    );
});

test('threshold given as a string from an input still compares as a number', () => {
    const depth = book([lvl(30000, 120)]);
    assert.deepEqual(findTriggerLevels(depth, { side: 'buy', threshold: '100000', strictWholeRupee: false, now: NOW }), []);
});

test('sell side reads the ask queue, not the bid queue', () => {
    const depth = book([lvl(200000, 120, 5000, 121)]);
    assert.deepEqual(findTriggerLevels(depth, { side: 'sell', threshold: 100000, strictWholeRupee: false, now: NOW }), []);
    const asks = book([lvl(10, 120, 150000, 121)]);
    assert.equal(findTriggerLevels(asks, { side: 'sell', threshold: 100000, strictWholeRupee: false, now: NOW })[0].price, 121);
});

test('strict mode only fires on whole-rupee prices', () => {
    const depth = book([lvl(150000, 120.05), lvl(150000, 120)]);
    const hits = findTriggerLevels(depth, { side: 'buy', threshold: 100000, strictWholeRupee: true, now: NOW });
    assert.deepEqual(hits.map(h => h.price), [120]);
});

test('zero, empty or invalid threshold never fires', () => {
    const depth = book([lvl(500000, 120)]);
    for (const threshold of [0, -1, '', null, undefined, 'abc']) {
        assert.deepEqual(findTriggerLevels(depth, { side: 'buy', threshold, strictWholeRupee: false, now: NOW }), [], String(threshold));
    }
});

test('stale or untimed depth never fires', () => {
    assert.deepEqual(findTriggerLevels(book([lvl(500000, 120)], MAX_DEPTH_AGE_MS + 1), { side: 'buy', threshold: 1, strictWholeRupee: false, now: NOW }), []);
    assert.deepEqual(findTriggerLevels({ depths: [lvl(500000, 120)] }, { side: 'buy', threshold: 1, strictWholeRupee: false, now: NOW }), []);
});
