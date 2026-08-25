'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, files as filesApi } from '@/lib/api';
import type { ListFilesParams, Pagination, StoredFile } from '@/lib/types';
import { Alert, Button, EmptyState, LiveRegion, SkeletonList, cx } from './ui';
import { ChevronLeftIcon, ChevronRightIcon, FolderIcon, SearchIcon, XIcon } from './Icons';
import { FileRow } from './FileRow';

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;

type SortKey = 'createdAt' | 'name' | 'size';
type VisibilityFilter = 'all' | 'private' | 'public';

export interface FileBrowserHandle {
  /** Called by the dashboard after an upload so the list stays current. */
  prepend: (file: StoredFile) => void;
}

export function FileBrowser({
  registerHandle,
  onMutated,
  onStats,
}: {
  registerHandle: (handle: FileBrowserHandle) => void;
  onMutated: () => void;
  /** Reports unfiltered totals so the dashboard tiles stay accurate. */
  onStats?: (stats: { total: number; shared: number }) => void;
}) {
  const [items, setItems] = useState<StoredFile[]>([]);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [visibility, setVisibility] = useState<VisibilityFilter>('all');
  const [sort, setSort] = useState<SortKey>('createdAt');
  const [order, setOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  // Debounce so typing does not fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const query = useMemo<ListFilesParams>(
    () => ({
      page,
      limit: PAGE_SIZE,
      sort,
      order,
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
      ...(visibility !== 'all' ? { visibility } : {}),
    }),
    [page, sort, order, debouncedSearch, visibility],
  );

  // Guards against an out-of-order response overwriting a newer one when the
  // user changes filters quickly.
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const response = await filesApi.list(query);
      if (seq !== requestSeq.current) return;
      setItems(response.data);
      setPagination(response.pagination);
    } catch (caught) {
      if (seq !== requestSeq.current) return;
      setError(caught instanceof ApiError ? caught.message : 'Could not load your files.');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Totals for the dashboard tiles.
   *
   * Fetched separately from the visible page because the list is filtered and
   * paginated — counting the rows on screen would report "3 files" whenever a
   * search was active. `limit=1` keeps it cheap: only the count is used.
   */
  const loadStats = useCallback(async () => {
    if (!onStats) return;
    try {
      const [all, shared] = await Promise.all([
        filesApi.list({ limit: 1, fields: 'id' }),
        filesApi.list({ limit: 1, visibility: 'public', fields: 'id' }),
      ]);
      onStats({ total: all.pagination.total, shared: shared.pagination.total });
    } catch {
      /* Tiles are informational; a failure here must not disturb the list. */
    }
  }, [onStats]);

  // Once on mount; after that only when the underlying set actually changes
  // (an upload or a delete), not on every filter or sort tweak.
  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  useEffect(() => {
    registerHandle({
      prepend: (file) => {
        // Only surface the new file when it belongs in the current view.
        const matchesFilter =
          (visibility === 'all' || file.visibility === visibility) &&
          (!debouncedSearch || file.name.toLowerCase().includes(debouncedSearch.toLowerCase()));

        if (page === 1 && sort === 'createdAt' && order === 'desc' && matchesFilter) {
          setItems((current) => [file, ...current].slice(0, PAGE_SIZE));
          setPagination((current) => (current ? { ...current, total: current.total + 1 } : current));
        } else {
          void load();
        }
        void loadStats();
      },
    });
  }, [registerHandle, load, loadStats, page, sort, order, visibility, debouncedSearch]);

  const handleChanged = useCallback(
    (updated: StoredFile) => {
      setItems((current) => current.map((f) => (f.id === updated.id ? updated : f)));
      // A visibility change can move a file out of the active filter, and it
      // always changes the "shared" tally.
      if (visibility !== 'all' && updated.visibility !== visibility) void load();
      void loadStats();
    },
    [visibility, load, loadStats],
  );

  const handleDeleted = useCallback(
    (id: string) => {
      setItems((current) => current.filter((f) => f.id !== id));
      setPagination((current) =>
        current ? { ...current, total: Math.max(0, current.total - 1) } : current,
      );
      onMutated();
      // Backfill the page so a delete does not leave a short list behind.
      void load();
      void loadStats();
    },
    [load, loadStats, onMutated],
  );

  const total = pagination?.total ?? 0;
  const totalPages = pagination?.totalPages ?? 1;
  const filtersActive = debouncedSearch !== '' || visibility !== 'all';

  return (
    <section aria-labelledby="files-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="files-heading" className="text-sm font-semibold text-content">
          Your files{' '}
          <span className="font-normal tabular-nums text-content-muted">
            ({total}
            {filtersActive ? ' matching' : ''})
          </span>
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          <div className="group relative">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-content-subtle transition-colors duration-200 group-focus-within:text-brand" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name"
              aria-label="Search files by name"
              className={cx(
                'h-9 w-44 rounded-xl border border-border bg-surface pl-9 pr-8 text-sm text-content',
                'placeholder:text-content-subtle',
                'transition-[width,border-color,box-shadow] duration-300',
                'focus:w-56 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/12',
                'sm:w-52 sm:focus:w-64',
              )}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-content-subtle transition-colors hover:text-content"
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>

          <select
            value={visibility}
            onChange={(e) => {
              setVisibility(e.target.value as VisibilityFilter);
              setPage(1);
            }}
            aria-label="Filter by visibility"
            className="h-9 cursor-pointer rounded-xl border border-border bg-surface px-2.5 text-sm text-content transition-colors duration-200 hover:border-border-strong focus:border-brand focus:outline-none"
          >
            <option value="all">All files</option>
            <option value="private">Private only</option>
            <option value="public">Shared only</option>
          </select>

          <select
            value={`${sort}:${order}`}
            onChange={(e) => {
              const [nextSort, nextOrder] = e.target.value.split(':') as [SortKey, 'asc' | 'desc'];
              setSort(nextSort);
              setOrder(nextOrder);
              setPage(1);
            }}
            aria-label="Sort files"
            className="h-9 cursor-pointer rounded-xl border border-border bg-surface px-2.5 text-sm text-content transition-colors duration-200 hover:border-border-strong focus:border-brand focus:outline-none"
          >
            <option value="createdAt:desc">Newest first</option>
            <option value="createdAt:asc">Oldest first</option>
            <option value="name:asc">Name A–Z</option>
            <option value="name:desc">Name Z–A</option>
            <option value="size:desc">Largest first</option>
            <option value="size:asc">Smallest first</option>
          </select>
        </div>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      <div
        className={cx(
          'overflow-hidden rounded-2xl border border-border bg-surface shadow-soft',
          'transition-opacity duration-200',
          loading && items.length > 0 && 'opacity-55',
        )}
      >
        {loading && items.length === 0 ? (
          // Placeholder rows mirror the real geometry, so nothing jumps when
          // the data lands.
          <SkeletonList rows={5} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<FolderIcon className="size-7" />}
            title={filtersActive ? 'No files match those filters' : 'No files yet'}
            description={
              filtersActive
                ? 'Try a different search term or clear the filters.'
                : 'Upload your first file to get started. Everything is private until you choose to share it.'
            }
            action={
              filtersActive ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setSearch('');
                    setVisibility('all');
                    setPage(1);
                  }}
                >
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="stagger-children">
            {items.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                onChanged={handleChanged}
                onDeleted={handleDeleted}
              />
            ))}
          </ul>
        )}
      </div>

      {totalPages > 1 && (
        <nav
          aria-label="File list pagination"
          className="flex items-center justify-between gap-3 text-sm"
        >
          <Button
            size="sm"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1 || loading}
          >
            <ChevronLeftIcon className="size-4" />
            Previous
          </Button>
          <span className="tabular-nums text-content-muted">
            Page {page} of {totalPages}
          </span>
          <Button
            size="sm"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages || loading}
          >
            Next
            <ChevronRightIcon className="size-4" />
          </Button>
        </nav>
      )}

      <LiveRegion message={loading ? 'Loading files' : `${total} files`} />
    </section>
  );
}
