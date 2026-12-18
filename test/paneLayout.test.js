import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sidesFor, normalizeOrderSide } from '../megatrader_autobot/src/engine/triggerRules.js';
import {
    DEFAULT_LAYOUT, normalizeLayout, togglePane, resizeBetween, visibleColumns, paneIsShown,
} from '../megatrader_autobot/src/layout/paneLayout.js';

test('order side: Both watches buyers and sellers', () => {
    assert.deepEqual(sidesFor('both'), ['buy', 'sell']);
    assert.deepEqual(sidesFor('sell'), ['sell']);
    assert.deepEqual(sidesFor('buy'), ['buy']);
    assert.deepEqual(sidesFor(undefined), ['buy']);
    assert.equal(normalizeOrderSide('junk'), 'buy');
    assert.equal(normalizeOrderSide('both'), 'both');
});

test('layout: saved junk falls back to defaults', () => {
    assert.deepEqual(normalizeLayout(null), DEFAULT_LAYOUT);
    assert.deepEqual(normalizeLayout('x'), DEFAULT_LAYOUT);
    const l = normalizeLayout({ hidden: { logs: true }, weights: { logs: -5, contracts: 'a' } });
    assert.equal(l.hidden.logs, true);
    assert.equal(l.weights.logs, DEFAULT_LAYOUT.weights.logs);
    assert.equal(l.weights.contracts, DEFAULT_LAYOUT.weights.contracts);
});

test('layout: hide and collapse toggle independently', () => {
    let l = togglePane(DEFAULT_LAYOUT, 'hidden', 'pnl');
    assert.equal(paneIsShown(l, 'pnl'), false);
    l = togglePane(l, 'collapsed', 'pnl');
    assert.equal(l.collapsed.pnl, true);
    l = togglePane(l, 'hidden', 'pnl');
    assert.equal(paneIsShown(l, 'pnl'), true);
    assert.equal(DEFAULT_LAYOUT.hidden.pnl, undefined, 'default not mutated');
});

test('layout: resizing moves weight between neighbours and keeps a minimum', () => {
    const base = { ...DEFAULT_LAYOUT, weights: { ...DEFAULT_LAYOUT.weights, contracts: 30, depth: 30 } };
    const l = resizeBetween(base, 'contracts', 'depth', 10);
    assert.equal(l.weights.contracts, 40);
    assert.equal(l.weights.depth, 20);
    const clamped = resizeBetween(base, 'contracts', 'depth', 1000);
    assert.ok(clamped.weights.depth >= 5);
    assert.equal(clamped.weights.contracts + clamped.weights.depth, 60, 'total preserved');
});

test('layout: a column whose windows are all hidden disappears', () => {
    let l = togglePane(DEFAULT_LAYOUT, 'hidden', 'executed');
    l = togglePane(l, 'hidden', 'pending');
    assert.deepEqual(visibleColumns(l).map(c => c.id), ['left', 'mid']);
});
