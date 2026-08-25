'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/AuthProvider';
import { Uploader } from '@/components/Uploader';
import { FileBrowser, type FileBrowserHandle } from '@/components/FileBrowser';
import { Aurora } from '@/components/Aurora';
import { Button, CountUp, ProgressBar, cx } from '@/components/ui';
import { ShieldIcon, SpinnerIcon, DatabaseIcon, GlobeIcon, FolderIcon } from '@/components/Icons';
import { formatBytes, percentage } from '@/lib/format';
import { constraints as constraintsApi } from '@/lib/api';
import type { StoredFile, UploadConstraints } from '@/lib/types';

/**
 * Fallback limits used until the server's own constraints arrive.
 *
 * The server is always authoritative — these only drive the client-side
 * pre-checks that stop a doomed upload from crossing the wire.
 */
const FALLBACK_CONSTRAINTS: UploadConstraints = {
  maxFileSizeBytes: 200 * 1024 * 1024,
  userQuotaBytes: 2 * 1024 * 1024 * 1024,
  allowedExtensions: ['*'],
  multipartFieldName: 'file',
};

export default function DashboardPage() {
  const { user, initialising, logout, refresh } = useAuth();
  const router = useRouter();
  const browserRef = useRef<FileBrowserHandle | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [constraints, setConstraints] = useState<UploadConstraints>(FALLBACK_CONSTRAINTS);
  const [stats, setStats] = useState({ total: 0, shared: 0 });

  useEffect(() => {
    if (!initialising && !user) router.replace('/login');
  }, [user, initialising, router]);

  // Ask the server what it accepts instead of duplicating the policy here,
  // where it would silently drift out of sync.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void constraintsApi
      .get()
      .then((result) => {
        if (!cancelled) setConstraints(result);
      })
      .catch(() => {
        /* Fallback values remain in force; the server still enforces the truth. */
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const registerHandle = useCallback((handle: FileBrowserHandle) => {
    browserRef.current = handle;
  }, []);

  const handleUploaded = useCallback(
    (file: StoredFile) => {
      browserRef.current?.prepend(file);
      // The storage figure changed, so re-read the profile.
      void refresh();
    },
    [refresh],
  );

  const handleMutated = useCallback(() => {
    void refresh();
  }, [refresh]);

  if (initialising || !user) {
    return (
      <main id="main" className="grid min-h-dvh place-items-center">
        <SpinnerIcon className="size-6 text-brand" />
        <span className="sr-only">Loading your dashboard</span>
      </main>
    );
  }

  const usedPct = percentage(user.storage.usedBytes, user.storage.quotaBytes);
  const remaining = Math.max(0, user.storage.quotaBytes - user.storage.usedBytes);
  const quotaTone = usedPct > 90 ? 'danger' : usedPct > 75 ? 'warning' : 'brand';

  return (
    <>
      <Aurora intensity="subtle" />

      <div className="min-h-dvh">
        <header className="glass sticky top-0 z-20 border-b border-border">
          <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
            <span className="sheen grid size-9 shrink-0 place-items-center rounded-xl bg-linear-to-br from-brand to-accent text-white shadow-soft">
              <ShieldIcon className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold tracking-tight text-content">
                Secure File Storage
              </p>
              <p className="truncate text-xs text-content-muted">{user.email}</p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              loading={signingOut}
              onClick={() => {
                setSigningOut(true);
                void logout();
              }}
            >
              Sign out
            </Button>
          </div>
        </header>

        <main id="main" className="mx-auto max-w-5xl space-y-6 px-4 py-6">
          {/* ---- Stats ---- */}
          <section aria-labelledby="stats-heading" className="stagger-children grid gap-3 sm:grid-cols-3">
            <h2 id="stats-heading" className="sr-only">
              Account overview
            </h2>

            <StatCard
              icon={<DatabaseIcon className="size-4" />}
              label="Storage used"
              value={<CountUp value={user.storage.usedBytes} format={(v) => formatBytes(v)} />}
              detail={`${formatBytes(remaining)} left of ${formatBytes(user.storage.quotaBytes)}`}
              accent={quotaTone}
            >
              <ProgressBar
                value={usedPct}
                tone={quotaTone}
                label="Storage used"
                className="mt-3 h-1.5"
              />
            </StatCard>

            <StatCard
              icon={<FolderIcon className="size-4" />}
              label="Files"
              value={<CountUp value={stats.total} format={(v) => String(Math.round(v))} />}
              detail={stats.total === 1 ? 'file stored' : 'files stored'}
            />

            <StatCard
              icon={<GlobeIcon className="size-4" />}
              label="Shared"
              value={<CountUp value={stats.shared} format={(v) => String(Math.round(v))} />}
              detail={
                stats.shared === 0
                  ? 'nothing is public'
                  : `${stats.shared === 1 ? 'link is' : 'links are'} live`
              }
              accent={stats.shared > 0 ? 'brand' : undefined}
            />
          </section>

          <Uploader
            maxFileSizeBytes={constraints.maxFileSizeBytes}
            remainingQuotaBytes={remaining}
            acceptedExtensions={constraints.allowedExtensions}
            onUploaded={handleUploaded}
          />

          <FileBrowser
            registerHandle={registerHandle}
            onMutated={handleMutated}
            onStats={setStats}
          />
        </main>
      </div>
    </>
  );
}

/**
 * Summary tile. The accent border only appears when there is something to draw
 * attention to — a full quota, or live share links — so the row stays quiet in
 * the common case.
 */
function StatCard({
  icon,
  label,
  value,
  detail,
  accent,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  detail: string;
  accent?: 'brand' | 'warning' | 'danger';
  children?: React.ReactNode;
}) {
  const accents = {
    brand: 'border-brand-border',
    warning: 'border-warning/40',
    danger: 'border-danger-border',
  } as const;

  return (
    <div
      className={cx(
        'lift rounded-2xl border bg-surface p-4 shadow-soft',
        accent ? accents[accent] : 'border-border',
      )}
    >
      <div className="flex items-center gap-2 text-content-muted">
        <span className="grid size-7 place-items-center rounded-lg bg-surface-muted">{icon}</span>
        <span className="text-xs font-medium uppercase tracking-wide">{label}</span>
      </div>
      <p className="mt-3 text-2xl font-semibold tabular-nums tracking-tight text-content">
        {value}
      </p>
      <p className="mt-0.5 text-xs text-content-muted">{detail}</p>
      {children}
    </div>
  );
}
