import { Drawer } from '../../anvatrix/Chrome.jsx';

/* FormDrawer — create/edit side panel.
 * Renders Anvatrix Drawer. Same public props (isDirty, width, focus refs,
 * footer render prop) so callers do not change save paths. */

export const FormDrawer = ({
  open,
  title,
  sub,
  onClose,
  children,
  footer,
  width = 460,
  className = '',
  initialFocusRef,
  fallbackFocusRef,
  isDirty = false,
  busy = false,
  discardTitle = 'Discard unsaved changes?',
  discardMessage = 'Changes in this form have not been saved. Discard them and close the form?',
  discardConfirmLabel = 'Discard',
  discardCancelLabel = 'Keep editing',
  ariaLabel
}) =>
<Drawer
  open={open}
  title={title}
  sub={sub}
  onClose={onClose}
  footer={footer}
  width={width}
  className={className}
  initialFocusRef={initialFocusRef}
  fallbackFocusRef={fallbackFocusRef}
  isDirty={isDirty}
  busy={busy}
  discardTitle={discardTitle}
  discardMessage={discardMessage}
  discardConfirmLabel={discardConfirmLabel}
  discardCancelLabel={discardCancelLabel}
  ariaLabel={ariaLabel}>
  
        {children}
    </Drawer>;
