import { useState } from 'react';
import { IconX } from '../ui/Icons.jsx';
import { AppButton } from './AppButton.jsx';

export const AppFilterBar = ({
    children,
    actions,
    onApply,
    onReset,
    applyLabel = 'Apply',
    resetLabel = 'Reset',
    mobileTitle = 'Filters',
    className = '',
}) => {
    const [open, setOpen] = useState(false);

    const close = () => setOpen(false);
    const apply = () => {
        onApply?.();
        close();
    };

    return (
        <section className={['app-filter-bar', className].filter(Boolean).join(' ')}>
            {!open && (
                <div className="app-filter-bar__desktop">
                    <div className="app-filter-bar__fields">{children}</div>
                    {actions && <div className="app-filter-bar__actions">{actions}</div>}
                </div>
            )}

            <div className="app-filter-bar__mobile">
                <AppButton variant="secondary" size="sm" onClick={() => setOpen(true)}>
                    {mobileTitle}
                </AppButton>
                {actions && <div className="app-filter-bar__mobile-actions">{actions}</div>}
            </div>

            {open && (
                <div className="app-filter-drawer" role="dialog" aria-modal="true" aria-label={mobileTitle}>
                    <button type="button" className="app-filter-drawer__backdrop" onClick={close} aria-label="Close filters" />
                    <div className="app-filter-drawer__panel">
                        <header className="app-filter-drawer__head">
                            <h2>{mobileTitle}</h2>
                            <button type="button" className="app-icon-button" onClick={close} aria-label="Close filters">
                                <IconX size={16} />
                            </button>
                        </header>
                        <div className="app-filter-drawer__body">{children}</div>
                        <footer className="app-filter-drawer__foot">
                            {onReset && <AppButton variant="ghost" size="sm" onClick={onReset}>{resetLabel}</AppButton>}
                            <AppButton variant="primary" size="sm" onClick={apply}>{applyLabel}</AppButton>
                        </footer>
                    </div>
                </div>
            )}
        </section>
    );
};

export default AppFilterBar;
