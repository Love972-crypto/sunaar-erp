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
export const IconMail     = (p) => <Svg {...p}><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 7l-10 6L2 7"/></Svg>;
export const IconStar     = (p) => <Svg {...p}><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></Svg>;
export const IconMessage  = (p) => <Svg {...p}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></Svg>;
export const IconCake     = (p) => <Svg {...p}><path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M7 8v3M12 8v3M17 8v3"/><path d="M7 4h.01M12 4h.01M17 4h.01"/></Svg>;
export const IconHeart    = (p) => <Svg {...p}><path d="M19 14c1.45-1.45 3-3.3 3-5.5A4.5 4.5 0 0 0 12 5 4.5 4.5 0 0 0 2 8.5c0 2.2 1.55 4.05 3 5.5l7 7z"/></Svg>;
/* DESIGN-R2-G4-FU6: the occasion mark the approved canvas draws when a
   customer's next date is not specifically a birthday or an anniversary. */
export const IconGift     = (p) => <Svg {...p}><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v9h14v-9"/><path d="M12 8v13"/><path d="M12 8S10.5 3 8 3a2.5 2.5 0 0 0 0 5z"/><path d="M12 8s1.5-5 4-5a2.5 2.5 0 0 1 0 5z"/></Svg>;
export const IconPhone    = (p) => <Svg {...p}><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.13.96.36 1.9.7 2.8a2 2 0 0 1-.45 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.44c.9.33 1.84.56 2.8.7a2 2 0 0 1 1.7 2z"/></Svg>;

/* ── Sidebar icon set — one meaningful icon per nav item (no duplicates
      within a visible list; recurring FUNCTIONS share a glyph: every
      "…Dashboard" leaf = bars, weight norm = scale, pcs norm = hash). ── */
export const IconBuilding   = (p) => <Svg {...p}><rect x="4" y="2.5" width="16" height="19" rx="1.5"/><path d="M9 21.5v-4h6v4"/><path d="M8.5 6.5h.01M12 6.5h.01M15.5 6.5h.01M8.5 10h.01M12 10h.01M15.5 10h.01M8.5 13.5h.01M12 13.5h.01M15.5 13.5h.01"/></Svg>;
export const IconGauge      = (p) => <Svg {...p}><path d="M3.5 14a8.5 8.5 0 1 1 17 0"/><path d="M12 14l3.5-3.5"/><path d="M12 14h.01"/></Svg>;
export const IconStore      = (p) => <Svg {...p}><path d="M4 4h16l1 5H3z"/><path d="M5 9v11h14V9"/><path d="M10 20v-5h4v5"/></Svg>;
export const IconUsers      = (p) => <Svg {...p}><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4"/><path d="M17.8 14.6A6.5 6.5 0 0 1 21.5 20"/></Svg>;
export const IconTags       = (p) => <Svg {...p}><path d="M3 11V4h7l9.5 9.5-7 7L3 11z"/><circle cx="7.5" cy="8.5" r="1.2"/></Svg>;
export const IconChartBars  = (p) => <Svg {...p}><path d="M3 21h18"/><path d="M7 17.5V11M12 17.5V6.5M17 17.5V14"/></Svg>;
export const IconBookOpen   = (p) => <Svg {...p}><path d="M2 4.5h7a3 3 0 0 1 3 3V20a2.5 2.5 0 0 0-2.5-2.5H2z"/><path d="M22 4.5h-7a3 3 0 0 0-3 3V20a2.5 2.5 0 0 1 2.5-2.5H22z"/></Svg>;
export const IconScale      = (p) => <Svg {...p}><path d="M12 3.5V19"/><path d="M5 6.5h14"/><path d="M7 6.5l-3 6.5a3.2 3.2 0 0 0 6 0l-3-6.5z"/><path d="M17 6.5l-3 6.5a3.2 3.2 0 0 0 6 0l-3-6.5z"/><path d="M8 21h8"/></Svg>;
export const IconHash       = (p) => <Svg {...p}><path d="M4.5 9h15M4.5 15h15M10 3.5l-2 17M16 3.5l-2 17"/></Svg>;
export const IconArchive    = (p) => <Svg {...p}><rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9"/><path d="M10 13h4"/></Svg>;
export const IconTrendUp    = (p) => <Svg {...p}><path d="M3 17l6-6 4 4 7.5-7.5"/><path d="M15 7.5h5.5V13"/></Svg>;
export const IconTarget     = (p) => <Svg {...p}><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12h.01"/></Svg>;
export const IconCoins      = (p) => <Svg {...p}><circle cx="8.5" cy="8.5" r="5.5"/><path d="M15 6.3a5.5 5.5 0 1 1-8.7 8.7"/><path d="M7 8.5h3M8.5 7v3"/></Svg>;
export const IconAward      = (p) => <Svg {...p}><circle cx="12" cy="9" r="5.5"/><path d="M9.3 13.6L7.5 21l4.5-2.5L16.5 21l-1.8-7.4"/></Svg>;
export const IconRupee      = (p) => <Svg {...p}><path d="M6.5 3.5h11M6.5 8h11"/><path d="M9 3.5c5.5 0 5.5 9 0 9H7l8 8"/></Svg>;
export const IconUserCheck  = (p) => <Svg {...p}><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M15.5 11l2.2 2.2 4-4.5"/></Svg>;
export const IconFunnel     = (p) => <Svg {...p}><path d="M3 4.5h18L14 13v6l-4 2.5V13z"/></Svg>;
export const IconUserX      = (p) => <Svg {...p}><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16.5 9.5l5 5M21.5 9.5l-5 5"/></Svg>;
export const IconReturn     = (p) => <Svg {...p}><path d="M9 14.5L4 9.5l5-5"/><path d="M4 9.5h10a6 6 0 0 1 0 12h-3.5"/></Svg>;
export const IconCard       = (p) => <Svg {...p}><rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19"/><path d="M6 15h4"/></Svg>;
export const IconReceipt    = (p) => <Svg {...p}><path d="M5.5 3h13v18l-2.2-1.5-2.1 1.5-2.2-1.5L9.9 21l-2.2-1.5L5.5 21z"/><path d="M9 8.5h6M9 12.5h6"/></Svg>;
export const IconBag        = (p) => <Svg {...p}><path d="M5.5 8h13l-1 12.5h-11z"/><path d="M9 11V6.5a3 3 0 0 1 6 0V11"/></Svg>;
export const IconDots       = (p) => <Svg {...p}><path d="M5 12h.01M12 12h.01M19 12h.01"/></Svg>;
export const IconTruck      = (p) => <Svg {...p}><path d="M1.5 5.5h13V16h-13z"/><path d="M14.5 9.5h4l3 3.5v3h-7"/><circle cx="6" cy="18.5" r="2"/><circle cx="17.5" cy="18.5" r="2"/></Svg>;
export const IconList       = (p) => <Svg {...p}><path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></Svg>;
export const IconImage      = (p) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15.5l-5-5-9.5 9.5"/></Svg>;
export const IconCheckCircle= (p) => <Svg {...p}><circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.5l2.4 2.4 4.6-5.4"/></Svg>;
export const IconCart       = (p) => <Svg {...p}><circle cx="9.5" cy="20" r="1.5"/><circle cx="17.5" cy="20" r="1.5"/><path d="M2.5 3.5h3L8 15.5h11l2.5-9H6"/></Svg>;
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
/* OQ-18 (D-tokens-21): no gem, ring or sparkle glyphs; products use the
   neutral line icons below (circle, layers, box). */
export const IconBox      = (p) => <Svg {...p}><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.27 6.96L12 12.01l8.73-5.05"/><path d="M12 22.08V12"/></Svg>;
export const IconLayers   = (p) => <Svg {...p}><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></Svg>;
export const IconCircle   = (p) => <Svg {...p}><circle cx="12" cy="12" r="9"/></Svg>;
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
/* "Opens another screen" — the glyph CustomerFollowUps kept locally until
   DESIGN-R1-G3-FU2 / DESIGN-R3-G2-FU4 moved it here; same path, one home. */
export const IconExternal = (p) => <Svg {...p}><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14L21 3"/></Svg>;
