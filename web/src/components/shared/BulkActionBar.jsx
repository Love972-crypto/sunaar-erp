import { Button } from '../../anvatrix/Button.jsx';
import { useMemo } from 'react';
import { IconX } from '../ui/Icons.jsx';


/* BulkActionBar — sticky action shelf that surfaces when ≥1 row is
 * selected. Visibility uses CSS opacity/transform (180ms, reduced-motion
 * via .ax-root in layer.css). Mobile stacks actions full width.
 */
const BUTTON_VARIANTS = new Set(['primary', 'secondary', 'danger', 'ghost']);

export const BulkActionBar = ({
  selected,
  actions = [],
  onClear,
  totalAvailable,
  position = 'bottom',
  className = '',
  children
}) => {
  const ids = useMemo(() => {
    if (!selected) return [];
    if (selected instanceof Set) return [...selected];
    if (Array.isArray(selected)) return selected;
    return [];
  }, [selected]);

  const count = ids.length;
  const visible = count > 0;
  const cls = [
  'bulk-action-bar',
  `bulk-action-bar--${position}`,
  visible ? 'is-visible' : '',
  className].
  filter(Boolean).join(' ');

  return (
    <div
      className={cls}
      role="region"
      aria-label={visible ? `${count} selected` : 'No selection'}
      aria-hidden={!visible}
      hidden={!visible ? undefined : undefined}>
      <div className="bulk-action-bar__inner">
        <div className="bulk-action-bar__lead">
          <span className="bulk-action-bar__count">
            <strong>{count}</strong>
            {typeof totalAvailable === 'number' ?
              ` of ${totalAvailable} selected` :
              ' selected'}
          </span>
          {onClear && <Button label="Clear"
            variant="ghost"
            size="sm"
            className="bulk-action-bar__clear-button"
            onClick={onClear}
            aria-label="Clear selection" icon={<IconX size={11} />} />
          }
        </div>

        {children &&
          <div className="bulk-action-bar__slot">{children}</div>
        }

        <div className="bulk-action-bar__actions">
          {actions.map((a) => <Button label={a.label} key={a.key} variant={BUTTON_VARIANTS.has(a.variant) ? a.variant : 'secondary'} size="sm" className="bulk-action-bar__action" loading={Boolean(a.loading)} disabled={Boolean(a.disabled)} onClick={() => a.onClick?.(ids)} title={a.title || a.label} icon={a.icon} />
          )}
        </div>
      </div>
    </div>
  );
};

export default BulkActionBar;
