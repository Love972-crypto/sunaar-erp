import { usePageHeader } from '../../context/PageHeaderContext.jsx';

/* PageContainer — page body wrapper inside the authenticated shell.
 *
 * AppShell already renders the single <main id="main-content"> landmark, so
 * this renders a <div> by default (never a nested main); pass `as` for a
 * different wrapper element.
 *
 * Heading level follows the shell so every page has exactly one h1:
 *   - the page set a topbar title (usePageHeaderSet) → AppShell renders the
 *     h1, so this title renders as an h2;
 *   - no topbar title (or no shell at all) → this title IS the page h1.
 * The level updates in the same render as the topbar, so there is never a
 * moment with two h1s or none. headingLevel={1|2} overrides the choice.
 */
export const PageContainer = ({
    as: Component = 'div',
    title,
    subtitle,
    actions,
    breadcrumbs,
    headingLevel,
    children,
    className = '',
    ...rest
}) => {
    const { title: shellTitle } = usePageHeader();
    const level = headingLevel === undefined || headingLevel === null
        ? (shellTitle ? 2 : 1)
        : Number(headingLevel);
    const Heading = level === 1 ? 'h1' : 'h2';
    return (
        <Component className={['app-page-container', className].filter(Boolean).join(' ')} {...rest}>
            {(breadcrumbs || title || subtitle || actions) && (
                <header className="app-page-header">
                    <div>
                        {breadcrumbs && <div className="app-page-breadcrumbs">{breadcrumbs}</div>}
                        {title && <Heading className="app-page-title">{title}</Heading>}
                        {subtitle && <p>{subtitle}</p>}
                    </div>
                    {actions && <div className="app-page-actions">{actions}</div>}
                </header>
            )}
            {children}
        </Component>
    );
};

export default PageContainer;
