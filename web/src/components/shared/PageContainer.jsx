export const PageContainer = ({
    as: Component = 'section',
    title,
    subtitle,
    actions,
    breadcrumbs,
    children,
    className = '',
}) => (
    <Component className={['app-page-container', className].filter(Boolean).join(' ')}>
        {(breadcrumbs || title || subtitle || actions) && (
            <header className="app-page-header">
                <div>
                    {breadcrumbs && <div className="app-page-breadcrumbs">{breadcrumbs}</div>}
                    {title && <h1>{title}</h1>}
                    {subtitle && <p>{subtitle}</p>}
                </div>
                {actions && <div className="app-page-actions">{actions}</div>}
            </header>
        )}
        {children}
    </Component>
);

export default PageContainer;
