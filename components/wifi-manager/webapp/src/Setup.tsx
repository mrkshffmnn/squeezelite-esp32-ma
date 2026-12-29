import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import * as api from './api';
import { accessPoints, config, refreshAccessPoints, status, fieldValue } from './state';
import { Card, Field, DerivedField, Notice, Bars } from './ui';
import { getFlag, setFlag, otherFlags, outputDevice } from './cmdline';

/* ------------------------------------------------------------------- player */

const KNOWN_FLAGS = ['n', 's', 'o', 'b', 'C'];

export function Player() {
  const line = fieldValue('autoexec1');
  const rest = otherFlags(line, KNOWN_FLAGS);
  const out = outputDevice(line);
  const name = getFlag(line, 'n') || '(unnamed)';

  return (
    <Card
      id="player"
      title="Player"
      subtitle={`${name} → ${getFlag(line, 's') || 'auto-discovered server'}`}
      defaultOpen={false}
    >
      <div class="grid2">
        <DerivedField
          nvsKey="autoexec1"
          part="n"
          read={getFlag}
          write={setFlag}
          label="Player name"
          placeholder="Living room"
          hint="Shown in Music Assistant. Needs a restart to take effect."
        />
        <DerivedField
          nvsKey="autoexec1"
          part="s"
          read={getFlag}
          write={setFlag}
          label="Server address"
          placeholder="192.168.1.10"
          hint="Optionally with :port. Leave empty to discover it automatically."
        />
      </div>
      <Field
        nvsKey="host_name"
        label="Hostname"
        hint="Used for mDNS and shown in the router's device list."
      />
      <div class="muted">
        Output <b>{out || 'not set'}</b>
        {rest.length > 0 && (
          <>
            {' · also in effect: '}
            <code>{rest.map((a) => `-${a.flag}${a.value ? ' ' + a.value : ''}`).join(' ')}</code>
          </>
        )}
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ network */

const scanning = signal(false);
const joining = signal<string | null>(null);
const joinError = signal<string | null>(null);
const pwd = signal('');
const selected = signal<api.AccessPoint | null>(null);
const scanned = signal(false);

export function Network() {
  const s = status.value;
  const connected = Boolean(s?.ssid && s?.ip);

  async function doScan() {
    scanning.value = true;
    scanned.value = true;
    try {
      await api.startScan();
      // The scan runs asynchronously on the device; results land in /ap.json.
      await new Promise((r) => setTimeout(r, 2500));
      await refreshAccessPoints();
    } catch {
      /* the list simply stays as it was */
    } finally {
      scanning.value = false;
    }
  }

  // Only scan unprompted when there is nothing to lose -- if the device is
  // already associated, a scan is disruptive and pointless.
  useEffect(() => {
    if (!connected && !scanned.value) void doScan();
  }, [connected]);

  async function join(ap: api.AccessPoint) {
    joining.value = ap.ssid;
    joinError.value = null;
    try {
      await api.connect(ap.ssid, ap.auth === 0 ? '' : pwd.value);
      selected.value = null;
      pwd.value = '';
    } catch (e) {
      joinError.value = (e as Error).message;
    } finally {
      joining.value = null;
    }
  }

  const aps = [...accessPoints.value].sort((a, b) => b.rssi - a.rssi);

  return (
    <Card
      id="network"
      title="Network"
      subtitle={connected ? `Connected to ${s!.ssid} · ${s!.ip}` : 'Not connected'}
      defaultOpen={!connected}
      badge={connected ? undefined : <span class="badge dirty">needs setup</span>}
      actions={
        <button class="sm" onClick={doScan} disabled={scanning.value}>
          {scanning.value ? 'scanning…' : 'Scan'}
        </button>
      }
    >
      {joinError.value && <Notice kind="err">{joinError.value}</Notice>}

      {connected && (
        <dl class="kv">
          <dt>Address</dt>
          <dd>{s!.ip}</dd>
          <dt>Gateway</dt>
          <dd>{s!.gw}</dd>
          <dt>Netmask</dt>
          <dd>{s!.netmask}</dd>
          {typeof s!.rssi === 'number' && (
            <>
              <dt>Signal</dt>
              <dd>{s!.rssi} dBm</dd>
            </>
          )}
        </dl>
      )}

      {aps.length === 0 ? (
        <div class="muted">
          {scanning.value
            ? 'Looking for networks…'
            : connected
              ? 'Scan to see other networks in range.'
              : 'No networks found yet. Try scanning.'}
        </div>
      ) : (
        <div class="aplist">
          {aps.map((ap) => {
            const isCurrent = ap.ssid === s?.ssid;
            const isOpen = selected.value?.ssid === ap.ssid;
            return (
              <div key={ap.ssid}>
                <button
                  class="ap"
                  onClick={() => {
                    selected.value = isOpen ? null : ap;
                    joinError.value = null;
                  }}
                >
                  <span class="ap-name">{ap.ssid || '(hidden)'}</span>
                  <span class="ap-meta">
                    {isCurrent && <span class="badge saved">current</span>}
                    {ap.known && !isCurrent && <span class="badge saving">known</span>}
                    {ap.auth === 0 && <span title="Open network">open</span>}
                    <Bars rssi={ap.rssi} />
                  </span>
                </button>

                {isOpen && !isCurrent && (
                  <div class="card-body" style="padding:0.6rem 0 0.2rem">
                    {ap.auth !== 0 && (
                      <div class="field">
                        <label for="ap-pwd">Password for {ap.ssid}</label>
                        <input
                          id="ap-pwd"
                          type="password"
                          value={pwd.value}
                          autoComplete="off"
                          onInput={(e) => (pwd.value = (e.target as HTMLInputElement).value)}
                          onKeyDown={(e) => e.key === 'Enter' && void join(ap)}
                        />
                      </div>
                    )}
                    <div class="actions">
                      <button class="primary" onClick={() => void join(ap)} disabled={joining.value === ap.ssid}>
                        {joining.value === ap.ssid ? 'Connecting…' : 'Connect'}
                      </button>
                      <button class="ghost" onClick={() => (selected.value = null)}>
                        Cancel
                      </button>
                    </div>
                    <div class="muted">
                      The device drops its current connection while joining. If it cannot join, it
                      falls back to its own access point.
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {config.value['pollmx'] && (
        <>
          <h3>Reconnect behaviour</h3>
          <div class="grid2">
            <Field
              nvsKey="pollmin"
              label="First retry delay"
              hint="Seconds before the first reconnect attempt after a drop."
            />
            <Field
              nvsKey="pollmx"
              label="Retry back-off ceiling"
              hint="Seconds. The longest the device will wait between retries during an outage."
            />
          </div>
        </>
      )}
    </Card>
  );
}
