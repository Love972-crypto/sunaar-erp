/* ───────────────────────────────────────────────────────────────────────
   Single source for inline SVG icons used across the app.
   1.6px stroke, 24×24 viewBox, currentColor — match icon weight of
   modern UI kits (Lucide / Heroicons style) without the dep.
   ─────────────────────────────────────────────────────────────────── */

const Svg = ({ children, size = 16, ...rest }) => (
    <svg width={size} height={size} viewBox="0 0 24 24"
         fill="none" stroke="currentColor" strokeWidth="1.6"
         strokeLinecap="round" strokeLinejoin="round"
         aria-hidden {...rest}>
        {children}
    </svg>
);

export const IconLogin    = (p) => <Svg {...p}><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="M10 17l5-5-5-5"/><path d="M15 12H3"/></Svg>;
export const IconLogout   = (p) => <Svg {...p}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></Svg>;
export const IconSend     = (p) => <Svg {...p}><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></Svg>;
export const IconCheck    = (p) => <Svg {...p}><path d="M20 6L9 17l-5-5"/></Svg>;
export const IconKey      = (p) => <Svg {...p}><circle cx="7.5" cy="15.5" r="3.5"/><path d="M21 2l-9.6 9.6"/><path d="M15.5 7.5l3 3L21 8l-3-3"/></Svg>;
export const IconArrowL   = (p) => <Svg {...p}><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></Svg>;
export const IconArrowR   = (p) => <Svg {...p}><path d="M5 12h14"/><path d="M12 5l7 7-7 7"/></Svg>;
export const IconRefresh  = (p) => <Svg {...p}><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M20.49 15A9 9 0 0 1 5.64 18.36L1 14"/></Svg>;
export const IconRotate   = (p) => <Svg {...p}><path d="M3 12a9 9 0 1 0 9-9"/><path d="M3 3v6h6"/></Svg>;
export const IconX        = (p) => <Svg {...p}><path d="M18 6L6 18"/><path d="M6 6l12 12"/></Svg>;
export const IconPlay     = (p) => <Svg {...p} fill="currentColor" stroke="none"><path d="M8 5v14l11-7L8 5z"/></Svg>;
export const IconStop     = (p) => <Svg {...p} fill="currentColor" stroke="none"><rect x="6" y="6" width="12" height="12" rx="2"/></Svg>;
export const IconReports  = (p) => <Svg {...p}><path d="M3 3v18h18"/><path d="M7 14l4-4 4 4 5-5"/></Svg>;
export const IconShield   = (p) => <Svg {...p}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></Svg>;
export const IconHome     = (p) => <Svg {...p}><path d="M3 12l9-9 9 9"/><path d="M5 10v10h14V10"/></Svg>;
export const IconLock     = (p) => <Svg {...p}><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></Svg>;
export const IconAt       = (p) => <Svg {...p}><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></Svg>;

// Sidebar / nav icons
export const IconMenu     = (p) => <Svg {...p}><path d="M3 6h18"/><path d="M3 12h18"/><path d="M3 18h18"/></Svg>;
export const IconChevR    = (p) => <Svg {...p}><path d="M9 18l6-6-6-6"/></Svg>;
export const IconChevD    = (p) => <Svg {...p}><path d="M6 9l6 6 6-6"/></Svg>;

/** Expand/collapse indicator for table rows. Unicode triangles render
 *  reliably across viewports & engines (SVG chevrons were appearing as
 *  tiny dots in some narrow views). Color inherits via currentColor —
 *  set the parent's `color` to override. */
export const IconExpand = ({ open = false, size = 13 }) => (
    <span aria-hidden style={{
        display: 'inline-block',
        width: 14,
        fontSize: size,
        lineHeight: 1,
        color: 'currentColor',
        textAlign: 'center',
    }}>
        {open ? '▼' : '▶'}
    </span>
);
export const IconBox      = (p) => <Svg {...p}><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.27 6.96L12 12.01l8.73-5.05"/><path d="M12 22.08V12"/></Svg>;
export const IconLayers   = (p) => <Svg {...p}><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></Svg>;
export const IconGem      = (p) => <Svg {...p}><path d="M6 3h12l4 6-10 13L2 9l4-6z"/><path d="M11 3L8 9l4 13 4-13-3-6"/><path d="M2 9h20"/></Svg>;
export const IconCircle   = (p) => <Svg {...p}><circle cx="12" cy="12" r="9"/></Svg>;
export const IconRing     = (p) => <Svg {...p}><circle cx="12" cy="15" r="6"/><path d="M9 9l3-6 3 6"/></Svg>;
export const IconGrid     = (p) => <Svg {...p}><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></Svg>;
export const IconSearch   = (p) => <Svg {...p}><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></Svg>;
export const IconCalendar = (p) => <Svg {...p}><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/></Svg>;
export const IconClock    = (p) => <Svg {...p}><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></Svg>;

// CRUD / bulk icons
export const IconPlus     = (p) => <Svg {...p}><path d="M12 5v14"/><path d="M5 12h14"/></Svg>;
export const IconEdit     = (p) => <Svg {...p}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></Svg>;
export const IconTrash    = (p) => <Svg {...p}><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></Svg>;
export const IconUpload   = (p) => <Svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><path d="M12 3v12"/></Svg>;
export const IconDownload = (p) => <Svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><path d="M12 15V3"/></Svg>;
export const IconFile     = (p) => <Svg {...p}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></Svg>;
export const IconEye      = (p) => <Svg {...p}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></Svg>;
export const IconEyeOff   = (p) => <Svg {...p}><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a18.6 18.6 0 0 1 4.16-5.04"/><path d="M22 12s-3.5-7-10-7a10 10 0 0 0-2.16.24"/><path d="M1 1l22 22"/></Svg>;
export const IconInfo     = (p) => <Svg {...p}><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></Svg>;
