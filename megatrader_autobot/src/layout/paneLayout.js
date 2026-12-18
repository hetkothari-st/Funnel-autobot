// Window layout for the autobot terminal: which windows are hidden or collapsed,
// and how much room each takes. Pure functions, so they can be tested without a DOM.

export const LAYOUT_STORAGE_KEY = 'autobot_layout_v1';
export const MIN_PANE_WEIGHT = 5;

// Columns left to right, windows top to bottom.
export const COLUMNS = [
    { id: 'left', panes: ['config', 'pnl'] },
    { id: 'mid', panes: ['contracts', 'depth', 'positions', 'logs'] },
    { id: 'right', panes: ['executed', 'pending'] },
];

export const PANE_TITLES = {
    config: 'Order Config',
    pnl: 'Paper P&L',
    contracts: 'Automated Contracts',
    depth: 'Outstanding positions',
    positions: 'Open Positions',
    logs: 'Engine Output Logs',
    executed: 'Executed History',
    pending: 'Pending Orders',
};

export const DEFAULT_LAYOUT = Object.freeze({
    hidden: {},
    collapsed: {},
    // Share of its column each window gets (flex-grow).
    weights: { config: 45, pnl: 55, contracts: 30, depth: 25, positions: 20, logs: 25, executed: 50, pending: 50 },
    // Share of the screen width each column gets.
    columns: { left: 15, mid: 55, right: 30 },
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const positive = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);

export function normalizeLayout(saved) {
    const src = isObj(saved) ? saved : {};
    const flags = (o) => Object.fromEntries(
        Object.entries(isObj(o) ? o : {}).filter(([k, v]) => k in PANE_TITLES && v === true));
    const weights = {};
    for (const id of Object.keys(DEFAULT_LAYOUT.weights)) {
        weights[id] = positive(src.weights?.[id], DEFAULT_LAYOUT.weights[id]);
    }
    const columns = {};
    for (const id of Object.keys(DEFAULT_LAYOUT.columns)) {
        columns[id] = positive(src.columns?.[id], DEFAULT_LAYOUT.columns[id]);
    }
    return { hidden: flags(src.hidden), collapsed: flags(src.collapsed), weights, columns };
}

export function paneIsShown(layout, id) {
    return !layout.hidden[id];
}

// kind is 'hidden' or 'collapsed'.
export function togglePane(layout, kind, id) {
    const next = { ...layout[kind] };
    if (next[id]) delete next[id]; else next[id] = true;
    return { ...layout, [kind]: next };
}

export function setPane(layout, kind, id, on) {
    if (!!layout[kind][id] === !!on) return layout;
    return togglePane(layout, kind, id);
}

// Move `delta` weight from window `b` to window `a` (negative moves it back),
// keeping both at least MIN_PANE_WEIGHT and their sum unchanged.
export function resizeBetween(layout, a, b, delta, group = 'weights', min = MIN_PANE_WEIGHT) {
    const wa = layout[group][a];
    const wb = layout[group][b];
    const total = wa + wb;
    const nextA = Math.min(total - min, Math.max(min, wa + delta));
    return { ...layout, [group]: { ...layout[group], [a]: nextA, [b]: total - nextA } };
}

export function visibleColumns(layout) {
    return COLUMNS
        .map(col => ({ ...col, panes: col.panes.filter(id => paneIsShown(layout, id)) }))
        .filter(col => col.panes.length > 0);
}
