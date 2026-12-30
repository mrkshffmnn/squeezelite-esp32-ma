// Thin client over the firmware's HTTP contract. See wifi_manager_http_server.c
// for the routing table; every endpoint here maps 1:1 to an httpd_uri_t there.

export interface Status {
  ssid?: string;
  ip?: string;
  gw?: string;
  netmask?: string;
  rssi?: number;
  if?: string;
  recovery?: number;
  project_name?: string;
  version?: string;
  platform_name?: string;
  release_url?: string;
  Jack?: boolean;
  bt_status?: number;
  bt_sub_status?: number;
  disconnect_count?: number;
  avg_conn_time?: number;
  lms_ip?: string;
  lms_port?: number;
  lms_cport?: number;
  is_i2c_locked?: boolean;
  depth?: number;
  urc?: number;
  [k: string]: unknown;
}

/** NVS entry as config.json reports it. `type` is the nvs_type_t value. */
export interface ConfigEntry {
  type: number;
  value: string | number;
  chg?: boolean;
}

export interface GpioEntry {
  gpio: number;
  name: string;
  group: string;
  fixed: boolean;
}

export interface ConfigPayload {
  gpio: GpioEntry[];
  config: Record<string, ConfigEntry>;
}

export interface AccessPoint {
  ssid: string;
  chan: number;
  rssi: number;
  /** wifi_auth_mode_t: 0 = open, anything else needs a passphrase. */
  auth: number;
  known?: boolean;
}

export interface Message {
  message: string;
  type: string;
  class: string;
  sent_time: number;
  current_time?: number;
}

/** [sequence number, ms since boot, type, value, value], see components/tools/diag.h */
export type DiagEvent = [number, number, string, number, number];

export interface Diag {
  boot: number;
  uptime_ms: number;
  reset: string;
  wifi: { sleep: boolean; rssi?: number; channel?: number };
  heap: { int: number; int_min: number; int_block: number; ext: number; ext_min: number };
  /** The _min levels are the lowest of the last 10 s, -1 when not playing. */
  play: { running: boolean; rate: number; out_ms: number; out_ms_min: number; stream_bytes: number; stream_bytes_min: number };
  underrun_ms: number;
  skip_ms: number;
  max_ms: { i2s: number; server: number; stream: number };
  count: Record<string, number>;
  events: DiagEvent[];
  next: number;
  more: boolean;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(url: string, init?: RequestInit, parse = true): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    // fetch only rejects on a transport failure, which on this device almost
    // always means it rebooted or the WiFi dropped out from under us.
    throw new ApiError('No response from the device');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new ApiError(body.trim() || `${res.status} ${res.statusText}`, res.status);
  }
  if (!parse) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError('Device returned malformed JSON');
  }
}

export const getStatus = () => request<Status>('/status.json');
export const getConfig = () => request<ConfigPayload>('/config.json');
export const getAccessPoints = () => request<AccessPoint[]>('/ap.json');
export const getDiag = (since: number) => request<Diag>(`/diag.json?since=${since}`);
export const getMessages = () => request<Message[]>('/messages.json');
export const getCommands = () => request<unknown>('/commands.json');

/** Ask the firmware to start a fresh scan. The results arrive via /ap.json. */
export const startScan = () => request<unknown>('/scan.json');

/**
 * Writes NVS values. The handler walks the `config` object and stores each
 * entry, so a partial object updates only the keys it names -- which is what
 * makes per-field saving possible.
 */
export function setConfig(values: Record<string, { type: number; value: string | number }>) {
  return request<unknown>('/config.json', {
    method: 'POST',
    body: JSON.stringify({ config: values }),
  });
}

export const connect = (ssid: string, pwd: string, host_name?: string) =>
  request<unknown>('/connect.json', {
    method: 'POST',
    body: JSON.stringify(host_name ? { ssid, pwd, host_name } : { ssid, pwd }),
  });

export const forgetNetwork = () =>
  request<unknown>('/connect.json', { method: 'DELETE' }, false);

export const reboot = () => request<unknown>('/reboot.json', { method: 'POST' }, false);
export const rebootOta = () => request<unknown>('/reboot_ota.json', { method: 'POST' }, false);
export const bootRecovery = () => request<unknown>('/recovery.json', { method: 'POST' }, false);

export const runCommand = (payload: unknown) =>
  request<unknown>('/commands.json', { method: 'POST', body: JSON.stringify(payload) });

/**
 * Starts an OTA from a URL. `fwurl` is intercepted by config_post_handler
 * rather than being stored in NVS.
 */
export const startOtaFromUrl = (url: string) =>
  setConfig({ fwurl: { type: 33, value: url } });

/**
 * Uploads a firmware image to /flash.json. Uses XHR rather than fetch because
 * upload progress is the whole point here and fetch cannot report it.
 */
export function uploadFirmware(file: File, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/flash.json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new ApiError(xhr.responseText || `Upload failed (${xhr.status})`, xhr.status));
    xhr.onerror = () => reject(new ApiError('Upload failed: connection lost'));
    xhr.send(file);
  });
}
