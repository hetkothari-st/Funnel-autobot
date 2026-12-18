import { useEffect, useState } from 'react';
import { normalizeLayout, LAYOUT_STORAGE_KEY } from './paneLayout';

// Window layout state, kept across reloads.
export function usePaneLayout() {
    const [layout, setLayout] = useState(() => {
        try {
            return normalizeLayout(JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY) || 'null'));
        } catch {
            return normalizeLayout(null);
        }
    });
    useEffect(() => {
        localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    }, [layout]);
    return [layout, setLayout];
}
