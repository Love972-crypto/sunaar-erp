const columnClass = (prefix, columns, max = 4) => {
    const safe = Math.min(Math.max(Number(columns) || 1, 1), max);
    return `${prefix}-${safe}`;
};

export const ResponsiveGrid = ({
    children,
    mobile = 1,
    tablet = 2,
    desktop = 3,
    className = '',
    ...rest
}) => (
    <div className={[
        'app-responsive-grid',
        columnClass('app-responsive-grid', mobile),
        columnClass('app-responsive-grid--tablet', tablet),
        columnClass('app-responsive-grid--desktop', desktop, 5),
        className,
    ].filter(Boolean).join(' ')} {...rest}>
        {children}
    </div>
);

export default ResponsiveGrid;
