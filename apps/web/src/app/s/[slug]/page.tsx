'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { ApiError, publicFiles } from '@/lib/api';
import { fileKind, formatBytes, formatDateTime, formatRelative } from '@/lib/format';
import type { PublicFile } from '@/lib/types';
import { Alert, EmptyState, cx } from '@/components/ui';
import { Aurora } from '@/components/Aurora';
import {
  DownloadIcon,
  FileTypeIcon,
  LockIcon,
  ShieldIcon,
  SpinnerIcon,
  ClockIcon,
} from '@/components/Icons';

/**
 * Public share page.
 *
 * Reachable by anyone holding the link and rendered without a session. The API
 * enforces that the file is still public and unexpired; this page only presents
 * what it is allowed to see, and shows one message for a revoked, expired, or
 * never-valid link so a visitor cannot probe which is which.
 */
export default function SharePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);

  const [file, setFile] = useState<PublicFile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const result = await publicFiles.get(slug);
        if (!cancelled) setFile(result);
      } catch (caught) {
        if (cancelled) return;
        setError(
          caught instanceof ApiError && caught.status === 404
            ? 'This link is no longer valid. It may have expired, been revoked, or the file may have been deleted.'
            : caught instanceof ApiError
              ? caught.message
              : 'Could not load this file.',
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [slug]);

  const kind = file ? fileKind(file.mimeType, file.name.split('.').pop() ?? null) : 'file';

  return (
    <>
      <Aurora />
      <main id="main" className="grid min-h-dvh place-items-center px-4 py-12">
        <div className="w-full max-w-md">
          <Link
            href="/"
            className="group mb-6 flex items-center justify-center gap-2.5"
            aria-label="Secure File Storage home"
          >
            <span className="sheen grid size-8 place-items-center rounded-lg bg-linear-to-br from-brand to-accent text-white shadow-soft transition-transform duration-300 group-hover:scale-105">
              <ShieldIcon className="size-4" />
            </span>
            <span className="text-sm font-semibold tracking-tight text-content">
              Secure File Storage
            </span>
          </Link>

          <div className="animate-pop-in overflow-hidden rounded-2xl border border-border bg-surface shadow-float">
            {loading ? (
              <div className="flex items-center justify-center gap-2.5 py-20 text-sm text-content-muted">
                <SpinnerIcon className="size-4 text-brand" />
                Loading…
              </div>
            ) : error ? (
              <EmptyState
                icon={<LockIcon className="size-7" />}
                title="Link unavailable"
                description={error}
              />
            ) : file ? (
              <>
                {/* Gradient header: gives a shared file a sense of occasion
                    without competing with the download button below. */}
                <div className="relative overflow-hidden border-b border-border bg-linear-to-br from-brand-soft via-surface to-accent-soft px-6 py-8">
                  <div className="relative flex flex-col items-center text-center">
                    <span
                      className={cx(
                        'animate-pulse-ring grid size-16 place-items-center rounded-2xl',
                        'bg-surface text-brand shadow-soft',
                      )}
                    >
                      <FileTypeIcon kind={kind} className="size-8" />
                    </span>
                    <h1
                      className="mt-4 max-w-full truncate text-lg font-semibold tracking-tight text-content"
                      title={file.name}
                    >
                      {file.name}
                    </h1>
                    <p className="mt-1 text-sm tabular-nums text-content-muted">
                      {formatBytes(file.sizeBytes)} · shared {formatRelative(file.createdAt)}
                    </p>
                  </div>
                </div>

                <div className="p-6">
                  {file.expiresAt && (
                    <div className="mb-4">
                      <Alert tone="warning">
                        <span className="inline-flex items-center gap-1.5">
                          <ClockIcon className="size-3.5 shrink-0" />
                          This link expires on {formatDateTime(file.expiresAt)}.
                        </span>
                      </Alert>
                    </div>
                  )}

                  <a
                    href={publicFiles.downloadUrl(slug)}
                    download={file.name}
                    onClick={() => {
                      // The browser takes over from here, so this is purely a
                      // visual acknowledgement that the click registered.
                      setDownloading(true);
                      setTimeout(() => setDownloading(false), 2500);
                    }}
                    className={cx(
                      'press sheen inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-xl',
                      'bg-linear-to-br from-brand to-accent px-4 text-sm font-semibold text-white',
                      'shadow-soft transition-shadow duration-200 hover:shadow-glow',
                    )}
                  >
                    <DownloadIcon
                      className={cx('size-4.5', downloading && 'animate-pulse')}
                    />
                    {downloading ? 'Starting download…' : 'Download file'}
                  </a>

                  <p className="mt-3.5 text-center text-xs leading-relaxed text-content-subtle">
                    Served as a download and never executed in your browser.
                  </p>
                </div>
              </>
            ) : null}
          </div>

          <p className="mt-6 text-center text-xs text-content-subtle">
            Want links like this?{' '}
            <Link
              href="/register"
              className="font-medium text-brand transition-colors hover:text-brand-strong hover:underline"
            >
              Create a free account
            </Link>
          </p>
        </div>
      </main>
    </>
  );
}
