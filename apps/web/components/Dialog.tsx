'use client';
/**
 * In-app dialogs that replace the browser's confirm() and prompt(): styled
 * like the rest of the app, keyboard friendly (focus is trapped inside,
 * Enter confirms, Escape cancels, focus returns to where it was), and
 * announced to screen readers.
 *
 *   if (await confirmDialog({ title: 'Delete project?', danger: true })) …
 *   const size = await promptDialog({ title: 'Custom size', defaultValue: '1080×1350' });
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { createStore, useStore } from '@/lib/store';
import { Button } from './ui';

interface DialogRequest {
  kind: 'confirm' | 'prompt';
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  defaultValue?: string;
  placeholder?: string;
  /** prompt: return an error message to keep the dialog open. */
  validate?: (value: string) => string | null;
  resolve: (value: string | boolean | null) => void;
}

const dialogs = createStore<{ request: DialogRequest | null }>({ request: null });

type Options = Omit<DialogRequest, 'kind' | 'resolve'>;

export function confirmDialog(opts: Options): Promise<boolean> {
  return new Promise((resolve) => {
    dialogs.getState().request?.resolve(false);
    dialogs.setState({
      request: { ...opts, kind: 'confirm', resolve: (v) => resolve(v === true) },
    });
  });
}

export function promptDialog(opts: Options): Promise<string | null> {
  return new Promise((resolve) => {
    dialogs.getState().request?.resolve(null);
    dialogs.setState({
      request: {
        ...opts,
        kind: 'prompt',
        resolve: (v) => resolve(typeof v === 'string' ? v : null),
      },
    });
  });
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keep Tab inside `ref` while `active`, and give focus back afterwards. */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active || !ref.current) return;
    const root = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    const first =
      root.querySelector<HTMLElement>('[data-autofocus]') ??
      root.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!items.length) return;
      const head = items[0]!;
      const tail = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === head) {
        e.preventDefault();
        tail.focus();
      } else if (!e.shiftKey && document.activeElement === tail) {
        e.preventDefault();
        head.focus();
      }
    };
    root.addEventListener('keydown', onKey);
    return () => {
      root.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [ref, active]);
}

/** Mounted once in the root layout. */
export function DialogHost() {
  const request = useStore(dialogs, (s) => s.request);
  const panel = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  useFocusTrap(panel, !!request);

  useEffect(() => {
    setValue(request?.defaultValue ?? '');
    setError(null);
  }, [request]);

  if (!request) return null;
  const close = (result: string | boolean | null) => {
    dialogs.setState({ request: null });
    request.resolve(result);
  };
  const cancel = () => close(request.kind === 'confirm' ? false : null);
  const submit = () => {
    if (request.kind === 'confirm') return close(true);
    const problem = request.validate?.(value) ?? null;
    if (problem) return setError(problem);
    close(value);
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
      onClick={cancel}
      onKeyDown={(e) => {
        // Keep editor shortcuts (Delete, S, Space…) from firing behind the dialog.
        e.stopPropagation();
        if (e.key === 'Escape') cancel();
        if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON') submit();
      }}
      data-testid="dialog"
    >
      <div
        ref={panel}
        role={request.danger ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby="dialog-title"
        className="w-full max-w-md rounded-[var(--radius-panel)] border border-border bg-surface p-5 shadow-[var(--shadow-panel)]"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="dialog-title" className="text-sm font-semibold">
          {request.title}
        </h2>
        {request.message && (
          <p className="mt-2 text-xs leading-relaxed whitespace-pre-line text-fg-muted">
            {request.message}
          </p>
        )}
        {request.kind === 'prompt' && (
          <>
            <input
              data-autofocus
              aria-label={request.title}
              value={value}
              placeholder={request.placeholder}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              className="mt-3 w-full rounded-lg border border-border bg-surface-2 px-2.5 py-1.5 text-sm outline-none focus:border-accent"
              data-testid="dialog-input"
            />
            {error && (
              <p className="mt-1.5 text-xs text-rec" role="alert">
                {error}
              </p>
            )}
          </>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={cancel} data-testid="dialog-cancel">
            {request.cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            variant={request.danger ? 'danger' : 'primary'}
            onClick={submit}
            data-testid="dialog-confirm"
            {...(request.kind === 'confirm' ? { 'data-autofocus': true } : {})}
          >
            {request.confirmLabel ?? 'OK'}
          </Button>
        </div>
      </div>
    </div>
  );
}
