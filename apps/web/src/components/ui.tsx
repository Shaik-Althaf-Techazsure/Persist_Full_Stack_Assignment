'use client';

import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { SpinnerIcon } from './Icons';

/** Tiny class-name joiner; `clsx` would be a dependency for four lines. */
export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';
type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-linear-to-br from-brand to-accent text-white shadow-soft hover:shadow-glow disabled:from-brand/50 disabled:to-accent/50 sheen',
  secondary:
    'bg-surface text-content border border-border hover:border-brand-border hover:bg-brand-soft/40',
  subtle: 'bg-surface-muted text-content hover:bg-surface-sunken',
  ghost: 'text-content-muted hover:text-content hover:bg-surface-muted',
  danger:
    'bg-danger-soft text-danger border border-danger-border hover:bg-danger hover:text-white hover:border-danger',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-lg',
  md: 'h-10 px-4 text-sm gap-2 rounded-xl',
  lg: 'h-12 px-6 text-[0.9375rem] gap-2.5 rounded-xl',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, disabled, className, children, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      // `aria-busy` tells assistive tech the control is working; a spinner
      // alone communicates that to sighted users only.
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cx(
        'press relative inline-flex items-center justify-center font-medium',
        'transition-[background-color,border-color,box-shadow,color] duration-200',
        'disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...props}
    >
      {loading && <SpinnerIcon className="size-4 shrink-0" />}
      {children}
    </button>
  );
});

// ---------------------------------------------------------------------------
// Icon button
// ---------------------------------------------------------------------------

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required: an icon-only control has no visible text to name it. */
  label: string;
  tone?: 'default' | 'danger' | 'brand';
  size?: 'sm' | 'md';
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, tone = 'default', size = 'md', className, children, ...props },
  ref,
) {
  const tones = {
    default: 'text-content-muted hover:bg-surface-muted hover:text-content',
    brand: 'text-content-muted hover:bg-brand-soft hover:text-brand',
    danger: 'text-content-muted hover:bg-danger-soft hover:text-danger',
  } as const;

  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        'press inline-flex items-center justify-center rounded-lg',
        'transition-[background-color,color,transform] duration-200',
        'hover:-translate-y-px disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0',
        size === 'sm' ? 'size-7' : 'size-9',
        tones[tone],
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
});

// ---------------------------------------------------------------------------
// Field
// ---------------------------------------------------------------------------

export interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  hint?: string;
  icon?: ReactNode;
}

export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field(
  { label, error, hint, icon, id, className, ...props },
  ref,
) {
  const inputId = id ?? props.name ?? label.toLowerCase().replace(/\s+/g, '-');
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;

  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="block text-sm font-medium text-content">
        {label}
      </label>
      <div className="relative">
        {icon && (
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-content-subtle transition-colors">
            {icon}
          </span>
        )}
        <input
          ref={ref}
          id={inputId}
          // Wiring these ids means a screen reader announces the error and the
          // hint together with the field, instead of leaving them orphaned.
          aria-invalid={error ? true : undefined}
          aria-describedby={cx(error && errorId, hint && hintId) || undefined}
          className={cx(
            'w-full rounded-xl border bg-surface px-3 py-2.5 text-sm text-content',
            'placeholder:text-content-subtle',
            'transition-[border-color,box-shadow,background-color] duration-200',
            'hover:border-border-strong',
            'focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/12',
            icon ? 'pl-9' : undefined,
            error && 'border-danger animate-shake focus:border-danger focus:ring-danger/12',
            !error && 'border-border',
            className,
          )}
          {...props}
        />
      </div>
      {hint && !error && (
        <p id={hintId} className="text-xs text-content-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="animate-rise-in-sm text-xs font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

export function Alert({
  tone = 'danger',
  title,
  children,
}: {
  tone?: 'danger' | 'success' | 'warning' | 'info';
  title?: string;
  children: ReactNode;
}) {
  const tones = {
    danger: 'bg-danger-soft text-danger border-danger-border',
    success: 'bg-success-soft text-success border-success/25',
    warning: 'bg-warning-soft text-warning border-warning/25',
    info: 'bg-brand-soft text-brand border-brand-border',
  } as const;

  return (
    <div
      // `alert` announces immediately; errors and confirmations both warrant it.
      role="alert"
      className={cx('animate-rise-in-sm rounded-xl border px-3.5 py-3 text-sm', tones[tone])}
    >
      {title && <p className="font-semibold">{title}</p>}
      <div className={title ? 'mt-0.5' : undefined}>{children}</div>
    </div>
  );
}

export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: 'neutral' | 'brand' | 'success' | 'warning';
  children: ReactNode;
  className?: string;
}) {
  const tones = {
    neutral: 'bg-surface-muted text-content-muted border-border',
    brand: 'bg-brand-soft text-brand border-brand-border',
    success: 'bg-success-soft text-success border-success/25',
    warning: 'bg-warning-soft text-warning border-warning/25',
  } as const;

  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.6875rem] font-semibold',
        'transition-colors duration-200',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function ProgressBar({
  value,
  tone = 'brand',
  label,
  className,
}: {
  /** 0–100. */
  value: number;
  tone?: 'brand' | 'success' | 'danger' | 'warning';
  label?: string;
  className?: string;
}) {
  const tones = {
    brand: 'bg-linear-to-r from-brand to-accent',
    success: 'bg-success',
    danger: 'bg-danger',
    warning: 'bg-warning',
  } as const;
  const clamped = Math.min(100, Math.max(0, value));

  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className={cx('h-2 w-full overflow-hidden rounded-full bg-surface-sunken', className)}
    >
      <div
        className={cx('h-full rounded-full transition-[width] duration-500 ease-out', tones[tone])}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

/**
 * Circular progress. Used on upload tiles, where a ring reads as "this one
 * item is working" more clearly than yet another horizontal bar in a stack.
 */
export function ProgressRing({
  value,
  size = 36,
  label,
}: {
  value: number;
  size?: number;
  label?: string;
}) {
  const stroke = 3;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.min(100, Math.max(0, value));
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="progressbar"
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className="-rotate-90"
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={stroke}
        className="text-surface-sunken"
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        className="text-brand transition-[stroke-dashoffset] duration-300 ease-out"
      />
    </svg>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="animate-fade-in flex flex-col items-center justify-center px-6 py-20 text-center">
      {icon && (
        <div className="mb-4 grid size-14 place-items-center rounded-2xl bg-linear-to-br from-brand-soft to-accent-soft text-brand">
          {icon}
        </div>
      )}
      <p className="text-base font-semibold text-content">{title}</p>
      {description && (
        <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-content-muted">{description}</p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** Non-visual live region: announces async results to screen readers. */
export function LiveRegion({ message }: { message: string }) {
  return (
    <p role="status" aria-live="polite" className="sr-only">
      {message}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Loading placeholders
// ---------------------------------------------------------------------------

/**
 * Skeleton rows that mirror the real list geometry.
 *
 * Matching the eventual layout is the point: a placeholder of the wrong shape
 * causes a visible jump when the data lands, which is worse than a spinner.
 */
export function SkeletonRow() {
  return (
    <li className="flex items-center gap-3 border-b border-border px-4 py-3.5 last:border-b-0">
      <div className="skeleton size-10 shrink-0 rounded-xl" />
      <div className="flex-1 space-y-2">
        <div className="skeleton h-3.5 w-1/3 rounded-full" />
        <div className="skeleton h-2.5 w-1/5 rounded-full" />
      </div>
      <div className="skeleton hidden h-6 w-16 rounded-full sm:block" />
    </li>
  );
}

export function SkeletonList({ rows = 4 }: { rows?: number }) {
  return (
    <ul aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <SkeletonRow key={i} />
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/**
 * Counts a number up when it changes, so a storage figure visibly moves after
 * an upload instead of silently swapping.
 *
 * Skipped entirely under `prefers-reduced-motion` — an animated number is
 * exactly the kind of thing that setting exists to stop.
 */
export function CountUp({
  value,
  format,
  durationMs = 600,
}: {
  value: number;
  format: (value: number) => string;
  durationMs?: number;
}) {
  const [display, setDisplay] = useState(value);
  const fromRef = useRef(value);
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    if (fromRef.current === value) {
      setDisplay(value);
      return;
    }

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Browsers pause requestAnimationFrame in a hidden tab, indefinitely. If we
    // animated regardless, a dashboard opened in a background tab would show
    // stale numbers until it was focused — so when we cannot animate, we simply
    // show the real value. Correctness first, decoration second.
    const canAnimate = !reduced && document.visibilityState === 'visible';

    if (!canAnimate) {
      fromRef.current = value;
      setDisplay(value);
      return;
    }

    const from = fromRef.current;
    const start = performance.now();

    const settle = () => {
      fromRef.current = value;
      setDisplay(value);
    };

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      // Ease-out cubic: fast at first, settling gently on the final value.
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(from + (value - from) * eased);
      if (t < 1) frameRef.current = requestAnimationFrame(tick);
      else settle();
    };

    frameRef.current = requestAnimationFrame(tick);

    // Backstop: if frames stop arriving mid-animation (the tab is hidden while
    // it runs), land on the final value anyway rather than freezing part-way.
    const failsafe = setTimeout(settle, durationMs + 150);

    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      clearTimeout(failsafe);
      fromRef.current = value;
    };
  }, [value, durationMs]);

  return <>{format(display)}</>;
}
