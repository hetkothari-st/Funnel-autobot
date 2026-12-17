// Lot size per contract, from the server's live Kite contract list (/api/contracts).
// Lot sizes change between expiries (SENSEX was 20 for December 2026, 25 from January
// 2027), so the per-contract value wins; the per-index fallback covers the moment
// before the list loads, or a failed download.

const FALLBACK = { NIFTY: 65, BANKNIFTY: 30, FINNIFTY: 60, SENSEX: 20, BSX: 20, BANKEX: 30, BKX: 30 };

const byToken = new Map();
let loading = null;
let lastFailure = 0;

export function loadLotSizes() {
    if (byToken.size > 0 || loading) return loading;
    if (Date.now() - lastFailure < 30000) return null;
    loading = fetch('/api/contracts', { credentials: 'same-origin' })
        .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
        })
        .then(({ contracts }) => {
            for (const c of contracts || []) if (c.l > 0) byToken.set(String(c.t), Number(c.l));
            console.log(`[Autobot] Lot sizes loaded for ${byToken.size} contracts`);
        })
        .catch((err) => {
            lastFailure = Date.now();
            console.warn('[Autobot] Lot sizes unavailable, using index defaults:', err.message);
        })
        .finally(() => { loading = null; });
    return loading;
}

export function lotSizeFor(item) {
    const live = byToken.get(String(item?.tkn));
    if (live) return live;
    loadLotSizes();
    return FALLBACK[String(item?.index || '').toUpperCase()] || FALLBACK.NIFTY;
}

export const isBseIndex = (index) => ['SENSEX', 'BSX', 'BANKEX', 'BKX'].includes(String(index || '').toUpperCase());
