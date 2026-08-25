'use client';

import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { cx } from './ui';

/**
 * Accessible modal dialog.
 *
 * Implemented over the native `<dialog>` element, which brings the top layer,
 * inert background, and Escape handling for free. The remaining work is the
 * part `<dialog>` does not do: restoring focus to the trigger on close, and
 * treating a click on the backdrop as a dismissal.
 */
export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  tone?: 'default' | 'danger';
}

export function Modal({ open, onClose, title, description, children, footer, tone = 'default' }: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      previouslyFocused.current = document.activeElement as HTMLElement | null;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      // Send focus back where it came from; otherwise it lands on <body> and
      // a keyboard user loses their place in the list.
      previouslyFocused.current?.focus();
    }
  }, [open]);

  // Escape fires `cancel`, which must be routed through our own close handler
  // so React state and the DOM do not disagree about whether the dialog is open.
  const handleCancel = useCallback(
    (event: React.SyntheticEvent<HTMLDialogElement>) => {
      event.preventDefault();
      onClose();
    },
    [onClose],
  );

  /** A click landing on the dialog element itself is a click on the backdrop. */
  const handleBackdropClick = useCallback(
    (event: React.MouseEvent<HTMLDialogElement>) => {
      if (event.target === dialogRef.current) onClose();
    },
    [onClose],
  );

  return (
    <dialog
      ref={dialogRef}
      onCancel={handleCancel}
      onClick={handleBackdropClick}
      aria-labelledby="modal-title"
      aria-describedby={description ? 'modal-description' : undefined}
      className={cx(
        'm-auto w-[calc(100vw-2rem)] max-w-md rounded-2xl border border-border bg-surface p-0',
        'text-content shadow-float backdrop:bg-black/45 backdrop:backdrop-blur-sm',
        'open:animate-pop-in',
      )}
    >
      <div className="p-6">
        <h2
          id="modal-title"
          className={cx(
            'text-base font-semibold',
            tone === 'danger' ? 'text-danger' : 'text-content',
          )}
        >
          {title}
        </h2>
        {description && (
          <p id="modal-description" className="mt-2 text-sm leading-relaxed text-content-muted">
            {description}
          </p>
        )}
        {children && <div className="mt-4">{children}</div>}
      </div>
      {footer && (
        <div className="flex justify-end gap-2 border-t border-border bg-surface-muted/50 px-6 py-4">
          {footer}
        </div>
      )}
    </dialog>
  );
}
