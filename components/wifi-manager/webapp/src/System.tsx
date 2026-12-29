import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import * as api from './api';
import { config, status, messages, expectDisconnect, refreshConfig } from './state';
import { Card, Field, Notice } from './ui';

/* ----------------------------------------------------------------- firmware */

type Upload =
  | { kind: 'idle' }
  | { kind: 'sending'; pct: number }
  | { kind: 'applying' }
  | { kind: 'done' }
  | { kind: 'failed'; error: string };

const upload = signal<Upload>({ kind: 'idle' });
const otaUrl = signal('');

export function Firmware() {
  const s = status.value;
  const u = upload.value;
  const busy = u.kind === 'sending' || u.kind === 'applying';

  async function sendFile(file: File) {
    upload.value = { kind: 'sending', pct: 0 };
    try {
      await api.uploadFirmware(file, (pct) => {
        upload.value = pct >= 100 ? { kind: 'applying' } : { kind: 'sending', pct };
      });
      upload.value = { kind: 'done' };
      expectDisconnect.value = true;
    } catch (e) {
      upload.value = { kind: 'failed', error: (e as Error).message };
    }
  }

  async function sendUrl() {
    if (!otaUrl.value.trim()) return;
    upload.value = { kind: 'applying' };
    try {
      await api.startOtaFromUrl(otaUrl.value.trim());
      upload.value = { kind: 'done' };
      expectDisconnect.value = true;
    } catch (e) {
      upload.value = { kind: 'failed', error: (e as Error).message };
    }
  }

  return (
    <Card id="firmware" title="Firmware" subtitle={s?.version ? `Running ${s.version}` : undefined} defaultOpen={false}>
      {s?.recovery === 1 && (
        <Notice kind="warn">
          Running the recovery image. Audio is not available until you boot the application again.
        </Notice>
      )}

      {u.kind === 'sending' && (
        <div class="field">
          <label>Uploading… {u.pct}%</label>
          <div class="bar">
            <i style={`width:${u.pct}%`} />
          </div>
          <div class="hint">Do not power off the device.</div>
        </div>
      )}
      {u.kind === 'applying' && (
        <div class="field">
          <label>Writing to flash…</label>
          <div class="bar">
            <i style="width:100%" />
          </div>
          <div class="hint">
            The device reboots on its own when this finishes. Watch the status line above.
          </div>
        </div>
      )}
      {u.kind === 'done' && <Notice kind="ok">Image accepted. The device is restarting.</Notice>}
      {u.kind === 'failed' && <Notice kind="err">{u.error}</Notice>}

      <div class="field">
        <label for="fw-file">Upload an image</label>
        <input
          id="fw-file"
          type="file"
          accept=".bin"
          disabled={busy}
          onChange={(e) => {
            const f = (e.target as HTMLInputElement).files?.[0];
            if (f) void sendFile(f);
          }}
        />
        <div class="hint">Send squeezelite.bin built for this board.</div>
      </div>

      <div class="field">
        <label for="fw-url">…or fetch from a URL</label>
        <div class="field-row">
          <input
            id="fw-url"
            type="url"
            placeholder="http://…/squeezelite.bin"
            value={otaUrl.value}
            disabled={busy}
            onInput={(e) => (otaUrl.value = (e.target as HTMLInputElement).value)}
          />
          <button onClick={sendUrl} disabled={busy || !otaUrl.value.trim()}>
            Fetch
          </button>
        </div>
        <div class="hint">The device downloads it itself, so it must be reachable from the device.</div>
      </div>
    </Card>
  );
}

/* -------------------------------------------------------------------- power */

const pending = signal<null | 'reboot' | 'recovery' | 'app'>(null);

export function Power() {
  const act = pending.value;

  async function run() {
    const which = pending.value;
    pending.value = null;
    expectDisconnect.value = true;
    try {
      if (which === 'reboot') await api.reboot();
      else if (which === 'recovery') await api.bootRecovery();
      else if (which === 'app') await api.rebootOta();
    } catch {
      // The device usually drops the connection before answering; the status
      // poller is what tells us whether it came back.
    }
  }

  return (
    <Card id="restart" title="Restart" subtitle="Reboot, or switch between the application and recovery images." defaultOpen={false}>
      {act && (
        <Notice kind="warn">
          {act === 'reboot' && 'Restart the device now?'}
          {act === 'recovery' && 'Boot into recovery? Audio stops until you switch back.'}
          {act === 'app' && 'Boot the application image?'}
          <div class="actions" style="margin-top:0.5rem">
            <button class="primary" onClick={run}>
              Yes, do it
            </button>
            <button class="ghost" onClick={() => (pending.value = null)}>
              Cancel
            </button>
          </div>
        </Notice>
      )}
      <div class="actions">
        <button onClick={() => (pending.value = 'reboot')}>Restart</button>
        <button onClick={() => (pending.value = 'app')}>Boot application</button>
        <button class="danger" onClick={() => (pending.value = 'recovery')}>
          Boot recovery
        </button>
      </div>
    </Card>
  );
}

/* --------------------------------------------------------------------- logs */

export function Logs() {
  const box = useRef<HTMLPreElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const m = await api.getMessages();
        if (Array.isArray(m) && m.length) {
          // The device hands out only what is new since the last poll.
          messages.value = [...messages.value, ...m].slice(-500);
        }
      } catch {
        /* ignore: the status poller already reports connectivity */
      }
      if (!stop) setTimeout(tick, 3000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, []);

  useEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  });

  const lines = messages.value.filter((m) => m.class !== 'STATS');

  return (
    <Card id="log" title="Log" subtitle="Messages the device has reported since this page was opened." defaultOpen={true}>
      <div class="actions">
        <button class="sm ghost" onClick={() => (messages.value = [])}>
          Clear
        </button>
        <span class="muted spacer">{lines.length} messages</span>
      </div>
      <pre
        class="log"
        ref={box}
        onScroll={(e) => {
          const el = e.target as HTMLPreElement;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {lines.length === 0
          ? 'Nothing reported yet.'
          : lines.map((m, i) => (
              <div key={i} class={`t-${m.type}`}>
                {m.message}
              </div>
            ))}
      </pre>
    </Card>
  );
}

/* --------------------------------------------------------------- NVS editor */

const showAll = signal(false);

export function RawConfig() {
  const entries = Object.keys(config.value).sort();

  return (
    <Card
      id="rawconfig"
      title="All settings"
      subtitle="Every NVS key, edited directly. The escape hatch when something is not exposed above."
      defaultOpen={false}
    >
      <Notice kind="warn">
        These are stored exactly as typed, with no validation. A bad value here can stop the
        device from booting cleanly.
      </Notice>
      <div class="actions">
        <button class="sm" onClick={() => void refreshConfig()}>
          Reload from device
        </button>
        <button class="sm ghost" onClick={() => (showAll.value = !showAll.value)}>
          {showAll.value ? 'Hide' : `Show all ${entries.length} keys`}
        </button>
      </div>
      {showAll.value &&
        entries.map((k) => (
          <Field key={k} nvsKey={k} label={k} multiline={String(config.value[k]?.value ?? '').length > 60} />
        ))}
    </Card>
  );
}

/* -------------------------------------------------------------------- about */

export function About() {
  const s = status.value;
  return (
    <Card id="about" title="About this device" defaultOpen={false}>
      <dl class="kv">
        <dt>Project</dt>
        <dd>{s?.project_name ?? '—'}</dd>
        <dt>Version</dt>
        <dd>{s?.version ?? '—'}</dd>
        <dt>Platform</dt>
        <dd>{s?.platform_name ?? '—'}</dd>
        <dt>Image</dt>
        <dd>{s?.recovery === 1 ? 'recovery' : 'application'}</dd>
        <dt>Board</dt>
        <dd>{String(config.value['board_model']?.value ?? '—')}</dd>
      </dl>
      <h3>Credits</h3>
      <div class="muted">
        <p>
          This trimmed fork is maintained by <b>Markus Hoffmann</b>: a WiFi reconnection fix,
          the removal of features this hardware cannot use, and this web UI. Everything
          underneath is the work below.
        </p>
        <p>
          <b>squeezelite-esp32</b> &copy; 2020{' '}
          <a href="https://github.com/philippe44">philippe44</a>,{' '}
          <a href="https://github.com/sle118">sle118</a> and{' '}
          <a href="https://github.com/daduke">daduke</a> — the ESP32 port: audio pipeline,
          I&sup2;S and codec drivers, Bluetooth, multi-room synchronisation, and the
          recovery and OTA design. For the full-featured firmware, see{' '}
          <a href="https://github.com/sle118/squeezelite-esp32">their repository</a>.
        </p>
        <p>
          <b>squeezelite</b> &copy; 2012&ndash;2015 Adrian Smith, 2015&ndash;2019 Ralph
          Irving — the player itself and the slimproto implementation.
        </p>
        <p>GPL v3, following squeezelite.</p>
      </div>
    </Card>
  );
}
