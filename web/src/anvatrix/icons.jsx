const stroke = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
};

const paths = {
    search: <circle cx="11" cy="11" r="7" {...stroke} />,
    close: <path d="M6 6l12 12M18 6L6 18" {...stroke} />,
    chevronLeft: <path d="M15 6l-6 6 6 6" {...stroke} />,
    chevronRight: <path d="M9 6l6 6-6 6" {...stroke} />,
    chevronDown: <path d="M6 9l6 6 6-6" {...stroke} />,
    chevronFirst: <path d="M17 6l-6 6 6 6M11 6l-6 6 6 6" {...stroke} />,
    chevronLast: <path d="M7 6l6 6-6 6M13 6l6 6-6 6" {...stroke} />,
    home: <path d="M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" {...stroke} />,
    sales: <path d="M4 7h16l-1.2 11.2a1 1 0 0 1-1 .8H6.2a1 1 0 0 1-1-.8zM8 7V5a4 4 0 0 1 8 0v2" {...stroke} />,
    stock: <path d="M3 8l9-4 9 4-9 4-9-4zM3 8v8l9 4 9-4V8M12 12v8" {...stroke} />,
    crm: <path d="M16 19v-1a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3v1M10 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM20 19v-1a3 3 0 0 0-2.2-2.9M16 6.1a3 3 0 0 1 0 5.8" {...stroke} />,
    more: <path d="M5 7h14M5 12h14M5 17h14" {...stroke} />,
    calendar: <path d="M7 3v3M17 3v3M4 8h16M6 5h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" {...stroke} />,
    check: <path d="M5 12.5l4.2 4.2L19 7" {...stroke} />,
    inbox: <path d="M3 13l3-8h12l3 8v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 13h5l1 2h6l1-2h5" {...stroke} />,
    info: <path d="M12 11v6M12 8h.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z" {...stroke} />,
    warning: <path d="M12 4L2.5 20h19zM12 10v4.5M12 17.5h.01" {...stroke} />,
    filter: <path d="M4 5h16l-6 7v6l-4 2v-8z" {...stroke} />,
    edit: <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" {...stroke} />,
    trash: <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6" {...stroke} />,
    rotate: <path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5" {...stroke} />,
    clock: <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2" {...stroke} />,
    plus: <path d="M12 5v14M5 12h14" {...stroke} />,
    minus: <path d="M5 12h14" {...stroke} />,
    download: <path d="M12 3v12M7 10l5 5 5-5M5 21h14" {...stroke} />,
    external: <path d="M14 5h5v5M19 5l-9 9M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4" {...stroke} />,
};

export function Icon({ name, size = 20 }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
            {paths[name] || paths.info}
            {name === 'search' ? <path d="M16.5 16.5L21 21" {...stroke} /> : null}
        </svg>
    );
}
