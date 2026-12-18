import { Fragment, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, EyeOff, LayoutGrid, Check, RotateCcw } from 'lucide-react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { COLUMNS, PANE_TITLES, DEFAULT_LAYOUT, normalizeLayout, togglePane, resizeBetween } from './paneLayout';

const cn = (...inputs) => twMerge(clsx(inputs));

// Drag handle. `axis` 'y' sits between stacked windows, 'x' between columns.
export const DragHandle = ({ axis = 'y', onDrag, label }) => {
    const [active, setActive] = useState(false);
    const vertical = axis === 'y';

    const onPointerDown = (e) => {
        e.preventDefault();
        let last = vertical ? e.clientY : e.clientX;
        setActive(true);
        document.body.style.cursor = vertical ? 'row-resize' : 'col-resize';
        document.body.style.userSelect = 'none';
        const move = (ev) => {
            const pos = vertical ? ev.clientY : ev.clientX;
            onDrag(pos - last);
            last = pos;
        };
        const stop = () => {
            setActive(false);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', stop);
            window.removeEventListener('keydown', onKey);
        };
        const onKey = (ev) => { if (ev.key === 'Escape') stop(); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', stop);
        window.addEventListener('keydown', onKey);
    };

    // Arrow keys resize too, 20px a press.
    const onKeyDown = (e) => {
        const back = vertical ? 'ArrowUp' : 'ArrowLeft';
        const fwd = vertical ? 'ArrowDown' : 'ArrowRight';
        if (e.key === back || e.key === fwd) {
            e.preventDefault();
            onDrag(e.key === fwd ? 20 : -20);
        }
    };

    return (
        <div
            role="separator"
            aria-orientation={vertical ? 'horizontal' : 'vertical'}
            aria-label={label}
            tabIndex={0}
            onPointerDown={onPointerDown}
            onKeyDown={onKeyDown}
            className={cn(
                'flex-shrink-0 flex items-center justify-center group relative z-10 select-none outline-none focus-visible:[&>div]:bg-cyan-400/70',
                vertical ? 'h-2 w-full cursor-row-resize' : 'w-2 h-full cursor-col-resize'
            )}
        >
            <div className={cn(
                'rounded-full transition-colors duration-150',
                vertical ? 'h-0.5 w-full' : 'w-0.5 h-full',
                active ? 'bg-cyan-400/70' : 'bg-white/[0.06] group-hover:bg-cyan-400/40'
            )} />
        </div>
    );
};

const iconBtn = 'p-1 rounded-md text-white/40 hover:text-white hover:bg-white/10 transition-colors flex-shrink-0';

// One terminal window: title bar with collapse and hide, then its content.
export const Pane = ({ id, layout, setLayout, icon: Icon, iconClass = 'text-blue-400', title, actions, children, bodyClassName }) => {
    const collapsed = !!layout.collapsed[id];
    const name = PANE_TITLES[id];
    return (
        <section
            aria-label={name}
            className={cn(
                'glass-card rounded-xl flex flex-col border border-white/10 bg-black/30 shadow-xl overflow-hidden',
                collapsed ? 'flex-none' : 'h-full min-h-0'
            )}
        >
            <header
                onDoubleClick={(e) => { if (e.target === e.currentTarget) setLayout(l => togglePane(l, 'collapsed', id)); }}
                className={cn('px-1.5 py-1 bg-white/[0.03] flex flex-wrap items-center justify-between gap-x-2 gap-y-1 flex-shrink-0', !collapsed && 'border-b border-white/10')}
            >
                <div className="flex items-center gap-1.5 min-w-0">
                    <button type="button" className={iconBtn}
                        onClick={() => setLayout(l => togglePane(l, 'collapsed', id))}
                        aria-expanded={!collapsed}
                        title={collapsed ? `Expand ${name}` : `Collapse ${name}`}>
                        {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    </button>
                    {Icon && <Icon size={14} className={cn('flex-shrink-0', iconClass)} />}
                    <h2 className="text-[10px] font-black uppercase tracking-widest text-white/90 truncate">{title || name}</h2>
                </div>
                <div className="flex items-center gap-1.5 ml-auto">
                    {!collapsed && actions}
                    <button type="button" className={iconBtn}
                        onClick={() => setLayout(l => togglePane(l, 'hidden', id))}
                        title={`Hide ${name}. Bring it back from Windows.`}
                        aria-label={`Hide ${name}`}>
                        <EyeOff size={13} />
                    </button>
                </div>
            </header>
            {!collapsed && <div className={cn('flex-1 min-h-0 flex flex-col', bodyClassName)}>{children}</div>}
        </section>
    );
};

// Windows stacked in one column, with drag handles between expanded neighbours.
export const PaneStack = ({ paneIds, layout, setLayout, renderPane }) => {
    const ref = useRef(null);
    const expanded = paneIds.filter(id => !layout.collapsed[id]);

    const dragBetween = (a, b) => (dy) => {
        const height = ref.current?.getBoundingClientRect().height || 1;
        setLayout(l => {
            const total = expanded.reduce((s, id) => s + l.weights[id], 0);
            return resizeBetween(l, a, b, (dy / height) * total);
        });
    };

    return (
        <div ref={ref} className="flex flex-col h-full min-h-0">
            {paneIds.map((id, i) => {
                const collapsed = !!layout.collapsed[id];
                const next = paneIds[i + 1];
                const canDrag = next && !collapsed && !layout.collapsed[next];
                return (
                    <Fragment key={id}>
                        <div
                            style={{ flex: collapsed ? '0 0 auto' : `${layout.weights[id]} 1 0px` }}
                            className={cn('flex flex-col min-h-0', !collapsed && 'min-h-[72px]')}
                        >
                            {renderPane(id)}
                        </div>
                        {next && (canDrag
                            ? <DragHandle axis="y" onDrag={dragBetween(id, next)} label={`Resize ${PANE_TITLES[id]} and ${PANE_TITLES[next]}`} />
                            : <div className="h-2 flex-shrink-0" />)}
                    </Fragment>
                );
            })}
            {/* Everything collapsed: keep the headers at the top. */}
            {expanded.length === 0 && <div className="flex-1" />}
        </div>
    );
};

// Toolbar menu listing every window, to show hidden ones again.
export const WindowsMenu = ({ layout, setLayout }) => {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    const hiddenCount = Object.keys(layout.hidden).length;

    useEffect(() => {
        if (!open) return;
        const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
        document.addEventListener('mousedown', close);
        document.addEventListener('keydown', esc);
        return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
    }, [open]);

    return (
        <div className="relative" ref={ref}>
            <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
                className={cn(
                    'flex items-center gap-2 px-3 py-1.5 rounded-lg font-black text-[10px] uppercase tracking-widest border transition-colors',
                    hiddenCount ? 'bg-blue-500/10 text-blue-300 border-blue-500/30 hover:bg-blue-500/20' : 'bg-white/5 text-white/50 border-white/10 hover:bg-white/10 hover:text-white/80'
                )}>
                <LayoutGrid size={13} />
                Windows{hiddenCount ? ` (${hiddenCount} hidden)` : ''}
            </button>
            {open && (
                <div className="absolute right-0 top-full mt-2 w-60 bg-[#14161b] border border-white/10 rounded-lg shadow-[0_10px_40px_rgba(0,0,0,0.8)] z-[300] p-1">
                    {COLUMNS.map(col => col.panes.map(id => {
                        const shown = !layout.hidden[id];
                        return (
                            <button key={id} type="button" role="menuitemcheckbox" aria-checked={shown}
                                onClick={() => setLayout(l => togglePane(l, 'hidden', id))}
                                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-[11px] font-bold text-white/80 hover:bg-white/5">
                                <span className={cn('w-4 h-4 rounded border flex items-center justify-center flex-shrink-0',
                                    shown ? 'bg-blue-500 border-blue-400 text-white' : 'border-white/20')}>
                                    {shown && <Check size={11} />}
                                </span>
                                {PANE_TITLES[id]}
                                {shown && layout.collapsed[id] && <span className="ml-auto text-[9px] text-white/30">collapsed</span>}
                            </button>
                        );
                    }))}
                    <div className="border-t border-white/10 mt-1 pt-1 grid grid-cols-2 gap-1">
                        <button type="button" onClick={() => setLayout(l => ({ ...l, hidden: {}, collapsed: {} }))}
                            className="px-2 py-1.5 rounded-md text-[10px] font-black uppercase tracking-wider text-white/60 hover:bg-white/5 hover:text-white">
                            Show all
                        </button>
                        <button type="button" onClick={() => setLayout(normalizeLayout(DEFAULT_LAYOUT))}
                            className="px-2 py-1.5 rounded-md text-[10px] font-black uppercase tracking-wider text-white/60 hover:bg-white/5 hover:text-white flex items-center justify-center gap-1">
                            <RotateCcw size={11} /> Reset layout
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};
