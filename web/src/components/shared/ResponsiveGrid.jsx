const columnClass = (prefix, columns) => {
    const safe = Math.min(Math.max(Number(columns) || 1, 1), 4);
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
        columnClass('app-responsive-grid--desktop', desktop),
        className,
    ].filter(Boolean).join(' ')} {...rest}>
        {children}
    </div>
);

export default ResponsiveGrid;
