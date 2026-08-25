'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, files as filesApi } from '@/lib/api';
import { fileKind, formatBytes, formatRelative, type FileKind } from '@/lib/format';
import type { StoredFile } from '@/lib/types';
import { Badge, Button, IconButton, cx } from './ui';
import { Modal } from './Modal';
import {
  DownloadIcon,
  FileTypeIcon,
  GlobeIcon,
  LinkIcon,
  LockIcon,
  PencilIcon,
  RefreshIcon,
  TrashIcon,
  CheckIcon,
  XIcon,
} from './Icons';
import { useToast } from './Toaster';

/**
 * Icon tint per file family. Colour-coding the list makes it scannable at a
 * glance — the eye finds "the image" far faster than it reads eight filenames.
 * Every pairing keeps a text-contrast-safe foreground on its own tinted
 * background, and the badge beside it carries the same meaning in words.
 */
const KIND_STYLES: Record<FileKind, string> = {
  image: 'bg-violet-500/12 text-violet-600 dark:text-violet-400',
  video: 'bg-rose-500/12 text-rose-600 dark:text-rose-400',
  audio: 'bg-amber-500/12 text-amber-600 dark:text-amber-400',
  pdf: 'bg-red-500/12 text-red-600 dark:text-red-400',
  archive: 'bg-orange-500/12 text-orange-600 dark:text-orange-400',
  text: 'bg-sky-500/12 text-sky-600 dark:text-sky-400',
  code: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
  file: 'bg-slate-500/12 text-slate-600 dark:text-slate-400',
};

export interface FileRowProps {
  file: StoredFile;
  onChanged: (file: StoredFile) => void;
  onDeleted: (id: string) => void;
}

export function FileRow({ file, onChanged, onDeleted }: FileRowProps) {
  const [busy, setBusy] = useState<null | 'visibility' | 'delete' | 'rename' | 'rotate'>(null);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(file.name);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [justCopied, setJustCopied] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const { notify } = useToast();

  useEffect(() => {
    if (renaming) renameInputRef.current?.select();
  }, [renaming]);

  // Reset the copy affordance so it can be used again.
  useEffect(() => {
    if (!justCopied) return;
    const timer = setTimeout(() => setJustCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [justCopied]);

  function reportError(error: unknown, fallback: string) {
    notify(error instanceof ApiError ? error.message : fallback, 'error');
  }

  async function toggleVisibility() {
    setBusy('visibility');
    const next = file.visibility === 'public' ? 'private' : 'public';
    try {
      const updated = await filesApi.update(file.id, { visibility: next });
      onChanged(updated);
      notify(
        next === 'public'
          ? 'Share link created. Anyone with the link can download this file.'
          : 'File is private again. The previous link no longer works.',
        'success',
      );
    } catch (error) {
      reportError(error, 'Could not change the visibility.');
    } finally {
      setBusy(null);
    }
  }

  async function rotateLink() {
    setBusy('rotate');
    try {
      const updated = await filesApi.rotateShareLink(file.id);
      onChanged(updated);
      notify('New share link generated. The old one has been revoked.', 'success');
    } catch (error) {
      reportError(error, 'Could not rotate the share link.');
    } finally {
      setBusy(null);
    }
  }

  async function copyLink() {
    if (!file.shareUrl) return;
    try {
      await navigator.clipboard.writeText(file.shareUrl);
      setJustCopied(true);
    } catch {
      // Clipboard access needs a secure context and can be denied; surface the
      // link so it can be copied by hand rather than failing silently.
      notify(`Copy this link: ${file.shareUrl}`, 'info');
    }
  }

  async function submitRename(event: FormEvent) {
    event.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed || trimmed === file.name) {
      setRenaming(false);
      setDraftName(file.name);
      return;
    }

    setBusy('rename');
    try {
      const updated = await filesApi.update(file.id, { name: trimmed });
      onChanged(updated);
      setRenaming(false);
      notify('File renamed.', 'success');
    } catch (error) {
      reportError(error, 'Could not rename the file.');
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy('delete');
    try {
      await filesApi.remove(file.id);
      setConfirmingDelete(false);
      onDeleted(file.id);
      notify(`"${file.name}" was deleted.`, 'success');
    } catch (error) {
      reportError(error, 'Could not delete the file.');
      setBusy(null);
      setConfirmingDelete(false);
    }
  }

  const kind = fileKind(file.mimeType, file.extension);
  const isPublic = file.visibility === 'public';

  return (
    <>
      <li
        className={cx(
          'group relative flex flex-col gap-3 border-b border-border px-4 py-3.5 last:border-b-0',
          'transition-colors duration-200 hover:bg-surface-muted/60',
          'sm:flex-row sm:items-center',
        )}
      >
        {/* Accent rail that slides in on hover — a lightweight "this row is
            focused" cue that costs no layout. */}
        <span
          aria-hidden="true"
          className={cx(
            'absolute inset-y-0 left-0 w-0.5 origin-top scale-y-0 bg-linear-to-b from-brand to-accent',
            'transition-transform duration-300 group-hover:scale-y-100',
          )}
        />

        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            className={cx(
              'grid size-10 shrink-0 place-items-center rounded-xl',
              'transition-transform duration-300 group-hover:scale-105',
              KIND_STYLES[kind],
            )}
          >
            <FileTypeIcon kind={kind} className="size-5" />
          </span>

          <div className="min-w-0 flex-1">
            {renaming ? (
              <form onSubmit={submitRename} className="flex items-center gap-1.5">
                <input
                  ref={renameInputRef}
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setRenaming(false);
                      setDraftName(file.name);
                    }
                  }}
                  aria-label={`New name for ${file.name}`}
                  maxLength={255}
                  className={cx(
                    'w-full rounded-lg border border-brand bg-surface px-2.5 py-1.5 text-sm text-content',
                    'outline-none ring-4 ring-brand/12',
                  )}
                />
                <IconButton label="Save name" type="submit" tone="brand" disabled={busy === 'rename'}>
                  <CheckIcon className="size-4" />
                </IconButton>
                <IconButton
                  label="Cancel rename"
                  onClick={() => {
                    setRenaming(false);
                    setDraftName(file.name);
                  }}
                >
                  <XIcon className="size-4" />
                </IconButton>
              </form>
            ) : (
              <p className="truncate text-sm font-medium text-content" title={file.name}>
                {file.name}
              </p>
            )}

            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-content-muted">
              <span className="tabular-nums">{formatBytes(file.sizeBytes)}</span>
              <span aria-hidden="true" className="text-content-subtle">·</span>
              <time dateTime={file.createdAt}>{formatRelative(file.createdAt)}</time>
              {file.downloadCount > 0 && (
                <>
                  <span aria-hidden="true" className="text-content-subtle">·</span>
                  <span className="tabular-nums">
                    {file.downloadCount} download{file.downloadCount === 1 ? '' : 's'}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-1">
          <Badge tone={isPublic ? 'brand' : 'neutral'}>
            {isPublic ? <GlobeIcon className="size-3" /> : <LockIcon className="size-3" />}
            {isPublic ? 'Shared' : 'Private'}
          </Badge>

          {/* On desktop the actions fade in on hover/focus to keep the list
              calm; on touch there is no hover, so they stay visible. */}
          <div
            className={cx(
              'ml-auto flex items-center sm:ml-0',
              'sm:opacity-0 sm:transition-opacity sm:duration-200',
              'sm:group-hover:opacity-100 sm:group-focus-within:opacity-100',
            )}
          >
            {isPublic && (
              <>
                <IconButton
                  label={justCopied ? 'Link copied' : `Copy share link for ${file.name}`}
                  tone={justCopied ? 'brand' : 'default'}
                  onClick={copyLink}
                >
                  {/* Icon swap doubles as the confirmation, so no toast is
                      needed for an action this small. */}
                  {justCopied ? (
                    <CheckIcon className="animate-pop-in size-4 text-success" />
                  ) : (
                    <LinkIcon className="size-4" />
                  )}
                </IconButton>
                <IconButton
                  label={`Generate a new share link for ${file.name}`}
                  onClick={rotateLink}
                  disabled={busy !== null}
                >
                  <RefreshIcon
                    className={cx('size-4', busy === 'rotate' && 'animate-spin')}
                  />
                </IconButton>
              </>
            )}

            <IconButton
              label={isPublic ? `Make ${file.name} private` : `Create a share link for ${file.name}`}
              tone={isPublic ? 'default' : 'brand'}
              onClick={toggleVisibility}
              disabled={busy !== null}
            >
              {isPublic ? <LockIcon className="size-4" /> : <GlobeIcon className="size-4" />}
            </IconButton>

            <IconButton
              label={`Rename ${file.name}`}
              onClick={() => setRenaming(true)}
              disabled={busy !== null || renaming}
            >
              <PencilIcon className="size-4" />
            </IconButton>

            <a
              href={filesApi.downloadUrl(file.id)}
              // The server sends Content-Disposition: attachment, so this is a
              // download rather than a navigation; `download` preserves the
              // filename if a browser ever decides to render it instead.
              download={file.name}
              aria-label={`Download ${file.name}`}
              title={`Download ${file.name}`}
              className={cx(
                'press inline-flex size-9 items-center justify-center rounded-lg text-content-muted',
                'transition-[background-color,color,transform] duration-200',
                'hover:-translate-y-px hover:bg-surface-muted hover:text-content',
              )}
            >
              <DownloadIcon className="size-4" />
            </a>

            <IconButton
              label={`Delete ${file.name}`}
              tone="danger"
              onClick={() => setConfirmingDelete(true)}
              disabled={busy !== null}
            >
              <TrashIcon className="size-4" />
            </IconButton>
          </div>
        </div>
      </li>

      <Modal
        open={confirmingDelete}
        onClose={() => setConfirmingDelete(false)}
        tone="danger"
        title="Delete this file?"
        description={`"${file.name}" (${formatBytes(file.sizeBytes)}) will be removed permanently. ${
          isPublic ? 'Its share link will stop working immediately. ' : ''
        }This cannot be undone.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmingDelete(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={remove} loading={busy === 'delete'}>
              Delete file
            </Button>
          </>
        }
      />
    </>
  );
}
