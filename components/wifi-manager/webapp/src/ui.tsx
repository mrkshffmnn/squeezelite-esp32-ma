import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { fieldState, fieldValue, editField, saveField, revertField, type FieldState } from './state';

/**
 * Every card collapses. Open state is remembered per card so the page comes back
 * the way you left it -- there is no point re-collapsing the network list on
 * someone who is in the middle of using it.
 */
export function Card({
  id,
  title,
  subtitle,
  children,
  actions,
  defaultOpen = true,
  badge,
}: {
  id: string;
  title: string;
  subtitle?: string;
  children: ComponentChildren;
  actions?: ComponentChildren;
  defaultOpen?: boolean;
  badge?: ComponentChildren;
}) {
  const key = `open:${id}`;
  const [open, setOpen] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      if (v !== null) return v === '1';
    } catch {
      /* blocked site data: fall back to the default */
    }
    return defaultOpen;
  });

  const toggle = (e: Event) => {
    const next = (e.currentTarget as HTMLDetailsElement).open;
    setOpen(next);
    try {
      localStorage.setItem(key, next ? '1' : '0');
    } catch {
      /* nothing to persist to; the component state still works */
    }
  };

  return (
    <details class="card" open={open} onToggle={toggle}>
      <summary>
        <div class="sum-text">
          <span class="sum-title">
            {title}
            {badge}
          </span>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions && (
          // Clicks inside the actions area must not toggle the card.
          <div class="actions" onClick={(e) => e.preventDefault()}>
            {actions}
          </div>
        )}
      </summary>
      <div class="card-body">{children}</div>
    </details>
  );
}

export function Notice({ kind, children }: { kind: 'ok' | 'warn' | 'err'; children: ComponentChildren }) {
  return (
    <div class={`notice ${kind}`} role={kind === 'err' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

function badgeFor(f: FieldState) {
  switch (f.kind) {
    case 'dirty':
      return <span class="badge dirty">unsaved</span>;
    case 'saving':
      return <span class="badge saving">saving…</span>;
    case 'saved':
      return <span class="badge saved">saved</span>;
    case 'error':
      return <span class="badge error">failed</span>;
    default:
      return null;
  }
}

interface BaseFieldProps {
  label: string;
  hint?: string;
  placeholder?: string;
  type?: string;
  options?: { value: string; label: string }[];
  multiline?: boolean;
  datalist?: string[];
}

function Editor({
  id,
  value,
  state,
  onEdit,
  commit,
  label,
  hint,
  placeholder,
  type = 'text',
  options,
  multiline,
  datalist,
}: BaseFieldProps & {
  id: string;
  value: string;
  state: FieldState;
  onEdit: (v: string) => void;
  commit: () => void;
}) {
  const busy = state.kind === 'saving';
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !multiline) {
      e.preventDefault();
      (e.target as HTMLElement).blur();
    } else if (e.key === 'Escape') {
      revertField(id.replace(/^f-/, ''));
    }
  };
  const listId = datalist ? `${id}-list` : undefined;

  return (
    <div class="field">
      <label for={id}>
        {label}
        {badgeFor(state)}
      </label>
      {options ? (
        <select
          id={id}
          value={value}
          disabled={busy}
          onChange={(e) => {
            onEdit((e.target as HTMLSelectElement).value);
            queueMicrotask(commit);
          }}
        >
          {options.some((o) => o.value === value) ? null : <option value={value}>{value || '—'}</option>}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : multiline ? (
        <textarea
          id={id}
          value={value}
          disabled={busy}
          placeholder={placeholder}
          onInput={(e) => onEdit((e.target as HTMLTextAreaElement).value)}
          onBlur={commit}
          onKeyDown={onKeyDown}
        />
      ) : (
        <>
          <input
            id={id}
            type={type}
            value={value}
            disabled={busy}
            placeholder={placeholder}
            list={listId}
            aria-invalid={state.kind === 'error'}
            onInput={(e) => onEdit((e.target as HTMLInputElement).value)}
            onBlur={commit}
            onKeyDown={onKeyDown}
          />
          {datalist && (
            <datalist id={listId}>
              {datalist.map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
          )}
        </>
      )}
      {state.kind === 'error' && <div class="hint" style="color:var(--err)">{state.error}</div>}
      {hint && state.kind !== 'error' && <div class="hint">{hint}</div>}
    </div>
  );
}

/** A field bound directly to an NVS key. */
export function Field({ nvsKey, ...rest }: BaseFieldProps & { nvsKey: string }) {
  return (
    <Editor
      {...rest}
      id={`f-${nvsKey}`}
      value={fieldValue(nvsKey)}
      state={fieldState(nvsKey)}
      onEdit={(v) => editField(nvsKey, v)}
      commit={() => void saveField(nvsKey)}
    />
  );
}

/**
 * A field bound to one piece *inside* an NVS value -- a flag in the squeezelite
 * command line, or a key in a `k=v,k=v` hardware string. `read` and `write`
 * do the extraction and substitution, so everything else in the stored string
 * survives editing untouched.
 */
export function DerivedField({
  nvsKey,
  part,
  read,
  write,
  ...rest
}: BaseFieldProps & {
  nvsKey: string;
  part: string;
  read: (stored: string, part: string) => string | undefined;
  write: (stored: string, part: string, value: string) => string;
}) {
  const stored = fieldValue(nvsKey);
  return (
    <Editor
      {...rest}
      id={`f-${nvsKey}-${part}`}
      value={read(stored, part) ?? ''}
      state={fieldState(nvsKey)}
      onEdit={(v) => editField(nvsKey, write(stored, part, v))}
      commit={() => void saveField(nvsKey)}
    />
  );
}

/** Four-bar signal strength. RSSI is dBm: -50 excellent, -90 unusable. */
export function Bars({ rssi }: { rssi: number }) {
  const level = rssi >= -55 ? 4 : rssi >= -67 ? 3 : rssi >= -78 ? 2 : rssi >= -88 ? 1 : 0;
  return (
    <span class="bars" title={`${rssi} dBm`} aria-label={`Signal ${level} of 4`}>
      {[1, 2, 3, 4].map((n) => (
        <i key={n} class={n <= level ? 'on' : ''} />
      ))}
    </span>
  );
}
