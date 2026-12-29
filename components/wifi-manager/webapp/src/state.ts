import { signal, computed } from '@preact/signals';
import * as api from './api';
import type { AccessPoint, ConfigEntry, GpioEntry, Message, Status } from './api';

/* ---------------------------------------------------------------- live state */

export const status = signal<Status | null>(null);
export const gpio = signal<GpioEntry[]>([]);
export const config = signal<Record<string, ConfigEntry>>({});
export const accessPoints = signal<AccessPoint[]>([]);
export const messages = signal<Message[]>([]);

/**
 * How many consecutive status polls have failed. The header shows "reconnecting"
 * rather than "offline" on the first miss, because a single dropped poll during
 * a channel scan is normal and flapping the whole UI on it is noise.
 */
export const missedPolls = signal(0);
export const online = computed(() => missedPolls.value === 0);
export const lost = computed(() => missedPolls.value >= 3);

/** Set while a reboot/OTA is expected to take the device away. */
export const expectDisconnect = signal(false);

/* ------------------------------------------------------- per-field save state */

export type FieldState =
  | { kind: 'clean' }
  | { kind: 'dirty'; value: string }
  | { kind: 'saving'; value: string }
  | { kind: 'saved' }
  | { kind: 'error'; error: string; value: string };

const fields = signal<Record<string, FieldState>>({});

export const fieldState = (key: string): FieldState => fields.value[key] ?? { kind: 'clean' };

function setField(key: string, state: FieldState) {
  fields.value = { ...fields.value, [key]: state };
}

/** Current editing value for a key: the pending edit if any, else what NVS holds. */
export function fieldValue(key: string): string {
  const f = fieldState(key);
  if (f.kind === 'dirty' || f.kind === 'saving' || f.kind === 'error') return f.value;
  return String(config.value[key]?.value ?? '');
}

export function editField(key: string, value: string) {
  if (value === String(config.value[key]?.value ?? '')) setField(key, { kind: 'clean' });
  else setField(key, { kind: 'dirty', value });
}

export function revertField(key: string) {
  setField(key, { kind: 'clean' });
}

export const dirtyKeys = computed(() =>
  Object.entries(fields.value)
    .filter(([, f]) => f.kind === 'dirty' || f.kind === 'error')
    .map(([k]) => k),
);

/**
 * Saves one key and reports the outcome on that field. The firmware stores each
 * entry independently, so a failure here is genuinely scoped to this key.
 */
export async function saveField(key: string) {
  const f = fieldState(key);
  if (f.kind !== 'dirty' && f.kind !== 'error') return;
  const value = f.value;
  const type = config.value[key]?.type ?? 33;
  setField(key, { kind: 'saving', value });
  try {
    await api.setConfig({ [key]: { type, value } });
    config.value = { ...config.value, [key]: { ...config.value[key], type, value } };
    setField(key, { kind: 'saved' });
    // Clear the confirmation after a moment, but only if nothing else has
    // happened to the field in the meantime.
    setTimeout(() => {
      if (fieldState(key).kind === 'saved') setField(key, { kind: 'clean' });
    }, 2500);
  } catch (e) {
    setField(key, { kind: 'error', error: (e as Error).message, value });
  }
}

export async function saveAllDirty() {
  await Promise.all(dirtyKeys.value.map(saveField));
}

/* ------------------------------------------------------------------- loading */

export async function refreshConfig() {
  const payload = await api.getConfig();
  config.value = payload.config ?? {};
  gpio.value = payload.gpio ?? [];
}

export async function refreshAccessPoints() {
  accessPoints.value = await api.getAccessPoints();
}

let pollTimer: number | undefined;

/**
 * Polls status.json. Slows down when the tab is hidden and when the device is
 * not answering -- there is no point hammering a device that is rebooting, and
 * the httpd only has a couple of worker sockets.
 */
export function startPolling() {
  const tick = async () => {
    try {
      status.value = await api.getStatus();
      missedPolls.value = 0;
      if (expectDisconnect.value) expectDisconnect.value = false;
    } catch {
      missedPolls.value = missedPolls.value + 1;
    }
    const delay = document.hidden ? 15000 : lost.value ? 5000 : 2000;
    pollTimer = window.setTimeout(tick, delay);
  };
  void tick();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      window.clearTimeout(pollTimer);
      void tick();
    }
  });
}

/* --------------------------------------------------------------------- theme */

export type Theme = 'system' | 'light' | 'dark';

const readTheme = (): Theme => {
  try {
    const t = localStorage.getItem('theme');
    return t === 'light' || t === 'dark' ? t : 'system';
  } catch {
    return 'system';
  }
};

export const theme = signal<Theme>(readTheme());

export function setTheme(next: Theme) {
  theme.value = next;
  try {
    if (next === 'system') localStorage.removeItem('theme');
    else localStorage.setItem('theme', next);
  } catch {
    // Private windows and blocked site data throw here; the in-memory signal
    // still drives this session correctly.
  }
  if (next === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
}
