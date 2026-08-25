'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { CheckIcon, XIcon, ShieldIcon, SparkIcon } from './Icons';
import { cx } from './ui';

/**
 * Transient notifications.
 *
 * Rendered in an `aria-live` region so screen-reader users hear the same
 * confirmations and errors that sighted users see.
 */
type ToastTone = 'success' | 'error' | 'info';

interface Toast {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastContextValue {
  notify: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const AUTO_DISMISS_MS = 5000;

export function Toaster({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      const id = Date.now() + Math.random();
      setToasts((current) => [...current, { id, tone, message }]);
      setTimeout(() => dismiss(id), AUTO_DISMISS_MS);
    },
    [dismiss],
  );

  const value = useMemo(() => ({ notify }), [notify]);

  const tones: Record<ToastTone, string> = {
    success: 'border-success/30 bg-success-soft text-success',
    error: 'border-danger-border bg-danger-soft text-danger',
    info: 'border-brand-border bg-brand-soft text-brand',
  };

  const icons: Record<ToastTone, typeof CheckIcon> = {
    success: CheckIcon,
    error: ShieldIcon,
    info: SparkIcon,
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 sm:inset-x-auto sm:right-0 sm:items-end"
      >
        {toasts.map((toast) => {
          const Icon = icons[toast.tone];
          return (
            <div
              key={toast.id}
              className={cx(
                'animate-slide-in-right pointer-events-auto relative w-full max-w-sm overflow-hidden',
                'flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm shadow-float',
                tones[toast.tone],
              )}
            >
              <Icon className="mt-0.5 size-4 shrink-0" />
              <span className="flex-1 break-words leading-snug">{toast.message}</span>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                aria-label="Dismiss notification"
                className="press shrink-0 rounded-md opacity-60 transition-opacity hover:opacity-100"
              >
                <XIcon className="size-4" />
              </button>

              {/* Timer bar: shows how long the toast has left, so a dismissal
                  never feels like the message vanished unexpectedly. */}
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-current opacity-30"
                style={{ animation: `toast-timer ${AUTO_DISMISS_MS}ms linear forwards` }}
              />
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside <Toaster>');
  return context;
}
