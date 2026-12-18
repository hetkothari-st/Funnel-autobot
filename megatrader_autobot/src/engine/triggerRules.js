// Pure trigger rules for the automation engine, kept free of React so they can be unit-tested.

// Depth older than this is ignored: after a reconnect or a stalled feed, the last
// snapshot must not be traded on as if it were the current order book.
export const MAX_DEPTH_AGE_MS = 3000;

// Returns the depth levels that should fire an order, best level first.
// side: 'buy' watches the bid queue (BQ at BP), 'sell' the ask queue (SQ at SP).
// threshold: queued quantity (in units, not lots) a level must reach. 0 or less never fires.
// strictWholeRupee: only whole-rupee prices (e.g. 120.00) qualify.
export function findTriggerLevels(depth, { side, threshold, strictWholeRupee, now = Date.now() }) {
    const limit = Number(threshold);
    if (!depth || !Number.isFinite(limit) || limit <= 0) return [];

    const receivedAt = Number(depth._receivedAt) || 0;
    if (!receivedAt || now - receivedAt > MAX_DEPTH_AGE_MS) return [];

    const isBuy = side !== 'sell';
    const levels = Array.isArray(depth.depths) ? depth.depths : [];
    const out = [];
    levels.forEach((d, level) => {
        const qty = Number(isBuy ? d?.BQ : d?.SQ);
        const price = parseFloat(isBuy ? d?.BP : d?.SP);
        if (!Number.isFinite(qty) || !Number.isFinite(price) || price <= 0) return;
        if (qty < limit) return;
        if (strictWholeRupee && Math.round(price * 100) % 100 !== 0) return;
        out.push({ level: level + 1, price, observedQty: qty });
    });
    return out;
}

// Order Config side: 'buy', 'sell', or 'both' (watch buyer and seller queues together).
export function normalizeOrderSide(value) {
    return value === 'sell' || value === 'both' ? value : 'buy';
}

export function sidesFor(orderSide) {
    const side = normalizeOrderSide(orderSide);
    return side === 'both' ? ['buy', 'sell'] : [side];
}

export const ORDER_SIDE_LABEL = { buy: 'Buy', sell: 'Sell', both: 'Buy & Sell' };
