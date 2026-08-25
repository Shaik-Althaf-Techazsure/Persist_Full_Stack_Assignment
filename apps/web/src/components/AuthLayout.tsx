import Link from 'next/link';
import type { ReactNode } from 'react';
import { Aurora } from './Aurora';
import { ShieldIcon, LockIcon, BoltIcon, GlobeIcon } from './Icons';

/**
 * Shared shell for sign-in and registration.
 *
 * Two panels on desktop: the form on the left, and a marketing panel on the
 * right that explains what the product actually guarantees. The right panel is
 * hidden below `lg` rather than stacked — on a phone it would just push the
 * form below the fold, and the form is the reason the page exists.
 */
const HIGHLIGHTS = [
  {
    icon: LockIcon,
    title: 'Private by default',
    body: 'Every upload starts private. Nothing is reachable until you decide it is.',
  },
  {
    icon: GlobeIcon,
    title: 'Links you can take back',
    body: 'Share links carry 131 bits of entropy, expire on your schedule, and revoke instantly.',
  },
  {
    icon: BoltIcon,
    title: 'Built for big files',
    body: 'Uploads stream straight to storage, so a 200 MB file behaves like a 200 KB one.',
  },
];

export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <>
      <Aurora />
      <main id="main" className="grid min-h-dvh lg:grid-cols-[1fr_minmax(0,32rem)]">
        {/* ---- Form panel ---- */}
        <div className="flex items-center justify-center px-5 py-12 sm:px-8">
          <div className="w-full max-w-sm">
            <Link
              href="/"
              className="group mb-9 inline-flex items-center gap-2.5"
              aria-label="Secure File Storage home"
            >
              <span className="sheen grid size-9 place-items-center rounded-xl bg-linear-to-br from-brand to-accent text-white shadow-soft transition-transform duration-300 group-hover:scale-105">
                <ShieldIcon className="size-5" />
              </span>
              <span className="text-sm font-semibold tracking-tight text-content">
                Secure File Storage
              </span>
            </Link>

            <div className="animate-rise-in">
              <h1 className="text-2xl font-semibold tracking-tight text-content">{title}</h1>
              <p className="mt-1.5 text-sm text-content-muted">{subtitle}</p>
            </div>

            <div className="animate-rise-in mt-7" style={{ animationDelay: '0.08s' }}>
              {children}
            </div>

            <div className="animate-rise-in mt-6 text-center text-sm text-content-muted" style={{ animationDelay: '0.16s' }}>
              {footer}
            </div>
          </div>
        </div>

        {/* ---- Marketing panel (desktop only) ---- */}
        <aside className="relative hidden overflow-hidden border-l border-border bg-surface/40 lg:block">
          <div className="glass flex h-full flex-col justify-center px-12 py-16">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand">
              Your files, your rules
            </p>
            <h2 className="mt-3 text-balance text-3xl font-semibold leading-tight tracking-tight text-content">
              Storage that treats access control as the feature.
            </h2>

            <ul className="mt-10 space-y-7">
              {HIGHLIGHTS.map((item, index) => (
                <li
                  key={item.title}
                  className="animate-rise-in flex gap-4"
                  style={{ animationDelay: `${0.2 + index * 0.1}s` }}
                >
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-brand-border bg-brand-soft text-brand">
                    <item.icon className="size-5" />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-content">{item.title}</p>
                    <p className="mt-1 text-sm leading-relaxed text-content-muted">{item.body}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </main>
    </>
  );
}
