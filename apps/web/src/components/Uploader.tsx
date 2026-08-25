'use client';

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { ApiError, uploadFile, type UploadHandle } from '@/lib/api';
import { fileKind, formatBytes, percentage } from '@/lib/format';
import type { StoredFile } from '@/lib/types';
import { Button, IconButton, ProgressRing, cx } from './ui';
import {
  UploadIcon,
  XIcon,
  CheckIcon,
  LockIcon,
  GlobeIcon,
  FileTypeIcon,
  RefreshIcon,
} from './Icons';
import { useToast } from './Toaster';

/**
 * Upload surface: drag-and-drop plus a file picker, with per-file progress,
 * cancellation, and retry.
 *
 * Uploads run concurrently but capped, because a browser keeps only ~6
 * connections per origin — firing twenty at once starves them all and makes
 * every progress ring crawl.
 */
const MAX_CONCURRENT_UPLOADS = 3;

type UploadStatus = 'queued' | 'uploading' | 'done' | 'error' | 'cancelled';

interface UploadItem {
  id: string;
  file: File;
  status: UploadStatus;
  loaded: number;
  total: number;
  error?: string;
  handle?: UploadHandle;
}

export interface UploaderProps {
  maxFileSizeBytes: number;
  remainingQuotaBytes: number;
  acceptedExtensions: readonly string[];
  onUploaded: (file: StoredFile) => void;
}

export function Uploader({
  maxFileSizeBytes,
  remainingQuotaBytes,
  acceptedExtensions,
  onUploaded,
}: UploaderProps) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [dragging, setDragging] = useState(false);
  const inputId = useId();
  const { notify } = useToast();

  // A drag over nested children fires dragleave at every boundary; counting
  // enter/leave pairs keeps the highlight from flickering.
  const dragDepth = useRef(0);

  // Guards a double start: React re-runs effects in development, and the
  // scheduler effect re-fires on every change to `items`.
  const startedRef = useRef<Set<string>>(new Set());

  const patch = useCallback((id: string, changes: Partial<UploadItem>) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...changes } : item)));
  }, []);

  const start = useCallback(
    (item: UploadItem) => {
      if (startedRef.current.has(item.id)) return;
      startedRef.current.add(item.id);

      const handle = uploadFile(item.file, {
        visibility,
        onProgress: (loaded, total) => patch(item.id, { loaded, total, status: 'uploading' }),
      });

      patch(item.id, { status: 'uploading', handle });

      handle.promise
        .then((stored) => {
          patch(item.id, { status: 'done', loaded: item.file.size, total: item.file.size });
          onUploaded(stored);
          // Clear the finished row after a beat, so the tick is actually seen.
          setTimeout(() => setItems((current) => current.filter((i) => i.id !== item.id)), 2200);
        })
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.code === 'ABORTED') {
            patch(item.id, { status: 'cancelled' });
            return;
          }
          const message =
            error instanceof ApiError ? error.message : 'The upload failed unexpectedly.';
          patch(item.id, { status: 'error', error: message });
          notify(`${item.file.name}: ${message}`, 'error');
        });
    },
    [visibility, patch, onUploaded, notify],
  );

  /** Validates locally so an obviously doomed upload never leaves the browser. */
  const enqueue = useCallback(
    (fileList: FileList | File[]) => {
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;

      const accepted: UploadItem[] = [];
      let projectedUsage = 0;

      for (const file of incoming) {
        const extension = file.name.split('.').pop()?.toLowerCase() ?? '';

        if (file.size === 0) {
          notify(`${file.name} is empty and was skipped.`, 'error');
          continue;
        }
        if (
          !acceptedExtensions.includes('*') &&
          (!extension || !acceptedExtensions.includes(extension))
        ) {
          notify(`${file.name} is not an accepted file type.`, 'error');
          continue;
        }
        if (file.size > maxFileSizeBytes) {
          notify(
            `${file.name} is ${formatBytes(file.size)}, above the ${formatBytes(maxFileSizeBytes)} limit.`,
            'error',
          );
          continue;
        }
        if (projectedUsage + file.size > remainingQuotaBytes) {
          notify(
            `${file.name} would exceed your remaining storage (${formatBytes(remainingQuotaBytes)} left).`,
            'error',
          );
          continue;
        }

        projectedUsage += file.size;
        accepted.push({
          id: `${file.name}-${file.size}-${Date.now()}-${Math.random()}`,
          file,
          status: 'queued',
          loaded: 0,
          total: file.size,
        });
      }

      if (accepted.length === 0) return;
      // Queue only; the scheduler effect decides when each one starts.
      setItems((current) => [...current, ...accepted]);
    },
    [maxFileSizeBytes, remainingQuotaBytes, acceptedExtensions, notify],
  );

  /**
   * Concurrency scheduler: promotes queued uploads whenever a slot frees up.
   * An effect rather than render-time work, so starting an upload is a
   * committed side effect instead of something React may discard or repeat.
   */
  useEffect(() => {
    const running = items.filter((item) => item.status === 'uploading').length;
    const free = MAX_CONCURRENT_UPLOADS - running;
    if (free <= 0) return;

    items
      .filter((item) => item.status === 'queued' && !startedRef.current.has(item.id))
      .slice(0, free)
      .forEach(start);
  }, [items, start]);

  const retry = useCallback((item: UploadItem) => {
    startedRef.current.delete(item.id);
    setItems((current) =>
      current.map((i) =>
        i.id === item.id ? { ...i, status: 'queued', loaded: 0, error: undefined } : i,
      ),
    );
  }, []);

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (event.dataTransfer.files.length > 0) enqueue(event.dataTransfer.files);
  }

  function handleSelect(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) enqueue(event.target.files);
    // Reset so picking the same file twice still fires a change event.
    event.target.value = '';
  }

  const activeCount = items.filter(
    (i) => i.status === 'uploading' || i.status === 'queued',
  ).length;
  const finishedCount = items.filter(
    (i) => i.status === 'error' || i.status === 'cancelled',
  ).length;

  return (
    <section aria-labelledby="uploader-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="uploader-heading" className="text-sm font-semibold text-content">
          Upload
          {activeCount > 0 && (
            <span className="ml-2 text-xs font-normal text-content-muted">
              {activeCount} in progress
            </span>
          )}
        </h2>

        {/* Segmented control. The sliding pill is a single absolutely
            positioned element so only `transform` animates. */}
        <fieldset className="relative flex items-center rounded-xl border border-border bg-surface p-1">
          <legend className="sr-only">Visibility for new uploads</legend>
          <span
            aria-hidden="true"
            className={cx(
              'absolute inset-y-1 w-[calc(50%-0.25rem)] rounded-lg bg-linear-to-br from-brand to-accent shadow-soft',
              'transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]',
              visibility === 'public' ? 'translate-x-full' : 'translate-x-0',
            )}
            style={{ left: '0.25rem' }}
          />
          {(
            [
              ['private', 'Private', LockIcon],
              ['public', 'Public', GlobeIcon],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              onClick={() => setVisibility(value)}
              aria-pressed={visibility === value}
              className={cx(
                'relative z-10 inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5',
                'text-xs font-semibold transition-colors duration-200',
                visibility === value ? 'text-white' : 'text-content-muted hover:text-content',
              )}
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
        </fieldset>
      </div>

      <div
        onDragEnter={(e) => {
          e.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          dragDepth.current -= 1;
          if (dragDepth.current <= 0) setDragging(false);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleDrop}
        className={cx(
          'group relative overflow-hidden rounded-2xl border-2 border-dashed p-9 text-center',
          'transition-[border-color,background-color,transform] duration-300',
          dragging
            ? 'scale-[1.01] border-brand bg-brand-soft'
            : 'border-border bg-surface hover:border-brand-border hover:bg-brand-soft/25',
        )}
      >
        {/* Radial wash that only appears while a drag is over the target. */}
        <div
          aria-hidden="true"
          className={cx(
            'pointer-events-none absolute inset-0 transition-opacity duration-300',
            dragging ? 'opacity-100' : 'opacity-0',
          )}
          style={{
            background:
              'radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--color-brand) 12%, transparent), transparent 70%)',
          }}
        />

        <div className="relative">
          <span
            className={cx(
              'mx-auto grid size-14 place-items-center rounded-2xl',
              'bg-linear-to-br from-brand-soft to-accent-soft text-brand',
              'transition-transform duration-300',
              dragging ? 'scale-110' : 'group-hover:scale-105',
            )}
          >
            <UploadIcon className="size-6" />
          </span>

          <p className="mt-4 text-sm font-medium text-content">
            {dragging ? (
              'Drop to upload'
            ) : (
              <>
                Drag files here, or{' '}
                <label
                  htmlFor={inputId}
                  className="cursor-pointer text-brand underline decoration-brand/30 underline-offset-4 transition-colors hover:decoration-brand"
                >
                  browse
                </label>
              </>
            )}
          </p>
          <p className="mt-1.5 text-xs text-content-muted">
            Up to {formatBytes(maxFileSizeBytes)} per file · {formatBytes(remainingQuotaBytes)}{' '}
            remaining
          </p>

          <input
            id={inputId}
            type="file"
            multiple
            className="sr-only"
            onChange={handleSelect}
          />
        </div>
      </div>

      {items.length > 0 && (
        <ul className="stagger-children space-y-2" aria-label="Uploads">
          {items.map((item) => {
            const pct = percentage(item.loaded, item.total || item.file.size);
            const kind = fileKind(item.file.type, item.file.name.split('.').pop() ?? null);
            const failed = item.status === 'error' || item.status === 'cancelled';

            return (
              <li
                key={item.id}
                className={cx(
                  'flex items-center gap-3 rounded-xl border bg-surface px-3.5 py-3',
                  'transition-colors duration-300',
                  item.status === 'done' && 'border-success/30 bg-success-soft/40',
                  item.status === 'error' && 'border-danger-border bg-danger-soft/40',
                  !failed && item.status !== 'done' && 'border-border',
                  item.status === 'cancelled' && 'border-border opacity-70',
                )}
              >
                <span
                  className={cx(
                    'grid size-9 shrink-0 place-items-center rounded-lg transition-colors duration-300',
                    item.status === 'done'
                      ? 'bg-success-soft text-success'
                      : item.status === 'error'
                        ? 'bg-danger-soft text-danger'
                        : 'bg-surface-muted text-content-muted',
                  )}
                >
                  <FileTypeIcon kind={kind} className="size-4.5" />
                </span>

                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-content" title={item.file.name}>
                    {item.file.name}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-content-muted">
                    {item.status === 'error' && <span className="text-danger">{item.error}</span>}
                    {item.status === 'cancelled' && 'Cancelled'}
                    {item.status === 'done' && 'Uploaded'}
                    {item.status === 'queued' && 'Waiting…'}
                    {item.status === 'uploading' &&
                      `${formatBytes(item.loaded)} of ${formatBytes(item.total)}`}
                  </p>
                </div>

                {item.status === 'done' ? (
                  <span className="animate-pop-in grid size-9 place-items-center text-success">
                    <CheckIcon className="size-5" />
                  </span>
                ) : item.status === 'uploading' || item.status === 'queued' ? (
                  <div className="flex items-center gap-1">
                    <span className="relative grid size-9 place-items-center">
                      <ProgressRing value={pct} label={`Uploading ${item.file.name}`} />
                      <span className="absolute text-[0.625rem] font-semibold tabular-nums text-content-muted">
                        {Math.round(pct)}
                      </span>
                    </span>
                    <IconButton
                      label={`Cancel upload of ${item.file.name}`}
                      onClick={() => {
                        item.handle?.abort();
                        patch(item.id, { status: 'cancelled' });
                      }}
                    >
                      <XIcon className="size-4" />
                    </IconButton>
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    <IconButton
                      label={`Retry upload of ${item.file.name}`}
                      tone="brand"
                      onClick={() => retry(item)}
                    >
                      <RefreshIcon className="size-4" />
                    </IconButton>
                    <IconButton
                      label={`Dismiss ${item.file.name}`}
                      onClick={() =>
                        setItems((current) => current.filter((i) => i.id !== item.id))
                      }
                    >
                      <XIcon className="size-4" />
                    </IconButton>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {finishedCount > 0 && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            setItems((current) =>
              current.filter((i) => i.status !== 'error' && i.status !== 'cancelled'),
            )
          }
        >
          Clear {finishedCount} finished
        </Button>
      )}
    </section>
  );
}
