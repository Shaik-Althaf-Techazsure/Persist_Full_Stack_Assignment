'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/AuthProvider';
import { Aurora } from '@/components/Aurora';
import { Button, cx } from '@/components/ui';
import {
  ShieldIcon,
  LockIcon,
  GlobeIcon,
  BoltIcon,
  UploadIcon,
  RefreshIcon,
  DatabaseIcon,
  SpinnerIcon,
} from '@/components/Icons';

/**
 * Landing page.
 *
 * Signed-in visitors are sent straight to their dashboard; everyone else gets
 * an explanation of what the service guarantees before being asked to sign up.
 */
const FEATURES = [
  {
    icon: LockIcon,
    title: 'Private by default',
    body: 'Nothing is reachable until you say so. Ownership is enforced in the query itself, so there is no check to forget.',
  },
  {
    icon: GlobeIcon,
    title: 'Links you can take back',
    body: 'Share links carry 131 bits of entropy. Revoke one and it dies instantly — re-sharing mints a new link, never the old one.',
  },
  {
    icon: BoltIcon,
    title: 'Big files, flat memory',
    body: 'Uploads stream straight through to storage. A 200 MB file uses the same server memory as a 200 KB one.',
  },
  {
    icon: ShieldIcon,
    title: 'Content is verified, not trusted',
    body: 'Magic bytes decide the stored type, executables are refused, and every download is served inert.',
  },
  {
    icon: RefreshIcon,
    title: 'Resumable transfers',
    body: 'HTTP range support means an interrupted download picks up where it stopped instead of starting over.',
  },
  {
    icon: DatabaseIcon,
    title: 'Storage you can swap',
    body: 'Local disk in development, S3 or any compatible bucket in production. One config value, no code changes.',
  },
];

export default function HomePage() {
  const { user, initialising } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!initialising && user) router.replace('/dashboard');
  }, [user, initialising, router]);

  // Hold the page blank while the session resolves, so a signed-in visitor
  // never sees a marketing flash before the redirect.
  if (initialising || user) {
    return (
      <main id="main" className="grid min-h-dvh place-items-center">
        <SpinnerIcon className="size-6 text-brand" />
        <span className="sr-only">Loading</span>
      </main>
    );
  }

  return (
    <>
      <Aurora />

      <header className="glass sticky top-0 z-20 border-b border-border">
        <nav className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
          <span className="sheen grid size-9 place-items-center rounded-xl bg-linear-to-br from-brand to-accent text-white shadow-soft">
            <ShieldIcon className="size-5" />
          </span>
          <span className="flex-1 text-sm font-semibold tracking-tight text-content">
            Secure File Storage
          </span>
          <Link href="/login">
            <Button size="sm" variant="ghost">
              Sign in
            </Button>
          </Link>
          <Link href="/register">
            <Button size="sm" variant="primary">
              Get started
            </Button>
          </Link>
        </nav>
      </header>

      <main id="main">
        {/* ---- Hero ---- */}
        <section className="mx-auto max-w-3xl px-4 pb-16 pt-20 text-center sm:pt-28">
          <p className="animate-rise-in inline-flex items-center gap-1.5 rounded-full border border-brand-border bg-brand-soft px-3 py-1 text-xs font-semibold text-brand">
            <LockIcon className="size-3" />
            Private by default
          </p>

          <h1
            className="animate-rise-in mt-6 text-balance text-4xl font-semibold leading-[1.1] tracking-tight sm:text-6xl"
            style={{ animationDelay: '0.06s' }}
          >
            <span className="text-gradient">Store anything.</span>
            <br />
            <span className="text-content">Share exactly what you choose.</span>
          </h1>

          <p
            className="animate-rise-in mx-auto mt-6 max-w-xl text-pretty text-base leading-relaxed text-content-muted sm:text-lg"
            style={{ animationDelay: '0.12s' }}
          >
            Upload files of 200 MB and beyond, keep them locked to your account, and hand out
            revocable links when you want someone else to have a copy.
          </p>

          <div
            className="animate-rise-in mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row"
            style={{ animationDelay: '0.18s' }}
          >
            <Link href="/register" className="w-full sm:w-auto">
              <Button variant="primary" size="lg" className="w-full sm:w-auto">
                <UploadIcon className="size-4" />
                Create a free account
              </Button>
            </Link>
            <Link href="/login" className="w-full sm:w-auto">
              <Button variant="secondary" size="lg" className="w-full sm:w-auto">
                Sign in
              </Button>
            </Link>
          </div>
        </section>

        {/* ---- Features ---- */}
        <section
          aria-labelledby="features-heading"
          className="mx-auto max-w-5xl px-4 pb-24"
        >
          <h2 id="features-heading" className="sr-only">
            What the service does
          </h2>

          <ul className="stagger-children grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((feature) => (
              <li
                key={feature.title}
                className={cx(
                  'lift group rounded-2xl border border-border bg-surface p-5 shadow-soft',
                  'hover:border-brand-border',
                )}
              >
                <span className="grid size-10 place-items-center rounded-xl bg-linear-to-br from-brand-soft to-accent-soft text-brand transition-transform duration-300 group-hover:scale-105">
                  <feature.icon className="size-5" />
                </span>
                <h3 className="mt-4 text-sm font-semibold text-content">{feature.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-content-muted">{feature.body}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t border-border py-8">
        <p className="text-center text-xs text-content-subtle">
          Secure File Storage — files are served as downloads and never executed in your browser.
        </p>
      </footer>
    </>
  );
}
