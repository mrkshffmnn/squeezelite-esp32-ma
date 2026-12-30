import { useEffect, useState } from 'preact/hooks';
import { getDiag, type Diag, type DiagEvent } from './api';
import { Card } from './ui';

const SHOWN = 40;

function duration(ms: number) {
  const m = Math.floor(ms / 60000);
  const d = Math.floor(m / 1440);
  const h = Math.floor(m / 60) % 24;
  return d ? `${d} d ${h} h` : h ? `${h} h ${m % 60} min` : m ? `${m} min` : `${Math.floor(ms / 1000)} s`;
}

/** What each event means to someone who heard it. Values are described in diag.h. */
const EVENTS: Record<string, { bad?: boolean; text: (a: number, b: number) => string }> = {
  boot: { text: () => 'Started' },
  wifi_up: { text: (ch) => `WiFi connected, channel ${ch}` },
  wifi_down: { bad: true, text: (r) => `WiFi disconnected, reason ${r}` },
  wifi_beacon: { bad: true, text: () => 'Lost sight of the access point' },
  server_up: { text: () => 'Connected to the server' },
  server_down: { bad: true, text: (s) => `Server connection lost after ${duration(s * 1000)}` },
  server_gap: { bad: true, text: (ms) => `Nothing heard from the server for ${(ms / 1000).toFixed(1)} s` },
  send_fail: { bad: true, text: (e) => `Could not send to the server, error ${e}` },
  stream_start: { text: (c) => `Stream started, format ${String.fromCharCode(c)}` },
  stream_end: { text: (code, kb) => (code ? `Stream broke off, code ${code}, ${kb} KB` : `Stream complete, ${kb} KB`) },
  stream_stall: { bad: true, text: (ms, left) => `No audio data for ${ms} ms, ${Math.round(left / 1024)} KB left` },
  decode_error: { bad: true, text: () => 'Could not decode the stream' },
  play_start: { text: (ms) => (ms > 0 ? `Playback due in ${ms} ms` : 'Playback started') },
  underrun: {
    bad: true,
    text: (ms, left) => `Silent for ${ms} ms, ${left ? 'decoder too slow' : 'no data from the network'}`,
  },
  i2s_late: { bad: true, text: (ms, max) => `Audio output held up for ${ms} ms (limit ${max})` },
  sync_skip: { bad: true, text: (ms) => `Sync: skipped ${ms} ms of audio` },
  sync_pause: { text: (ms) => `Sync: paused, ${ms} ms to go` },
  sync_late: { bad: true, text: (ms) => `Sync: pause arrived ${-ms} ms too late, no effect` },
};

export function Diagnostics() {
  const [diag, setDiag] = useState<Diag | null>(null);
  const [events, setEvents] = useState<DiagEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    let next = 0;
    let boot = 0;
    const tick = async () => {
      let delay = document.hidden ? 30000 : 5000;
      try {
        const d = await getDiag(next);
        if (stopped) return;
        if (boot && d.boot !== boot) {
          // Restarted: sequence numbers start over, so ask again from the first.
          next = 0;
          delay = 0;
          setEvents([]);
        } else {
          next = d.next;
          if (d.more) delay = 0;
          setEvents((old) => [...old, ...d.events].slice(-SHOWN));
        }
        boot = d.boot;
        setDiag(d);
        setError(null);
      } catch (e) {
        if (stopped) return;
        setError((e as Error).message);
      }
      timer = window.setTimeout(tick, delay);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);

  if (!diag) {
    return (
      <Card id="diag" title="Diagnostics">
        <div class="muted">{error ?? 'Loading…'}</div>
      </Card>
    );
  }

  const c = diag.count;
  const audible = (c.underrun ?? 0) + (c.i2s_late ?? 0) + (c.sync_skip ?? 0);
  const low = diag.play.out_ms_min;

  return (
    <Card
      id="diag"
      title="Diagnostics"
      subtitle="Everything since the last start that can be heard as a dropout."
      badge={<span class={`badge ${audible ? 'dirty' : 'saved'}`}>{audible ? `${audible} audible` : 'clean'}</span>}
    >
      <div class="grid2">
        <div>
          <h3>Dropouts</h3>
          <dl class="kv">
            <dt>Silent, no audio</dt>
            <dd>{c.underrun ? `${c.underrun}×, ${diag.underrun_ms} ms` : 'none'}</dd>
            <dt>Output held up</dt>
            <dd>{c.i2s_late ? `${c.i2s_late}×` : 'none'}</dd>
            <dt>Skipped for sync</dt>
            <dd>{c.sync_skip ? `${c.sync_skip}×, ${diag.skip_ms} ms` : 'none'}</dd>
            <dt>Sync pauses</dt>
            <dd>
              {c.sync_pause ?? 0} worked, {c.sync_late ?? 0} too late
            </dd>
            <dt>Audio buffer</dt>
            <dd>
              {diag.play.running ? `${(diag.play.out_ms / 1000).toFixed(1)} s` : 'not playing'}
              {low >= 0 && ` (low ${(low / 1000).toFixed(1)} s)`}
            </dd>
          </dl>
        </div>
        <div>
          <h3>Device</h3>
          <dl class="kv">
            <dt>Running for</dt>
            <dd>{duration(diag.uptime_ms)}</dd>
            <dt>Last start</dt>
            <dd>{diag.reset}</dd>
            <dt>WiFi sleep</dt>
            <dd>{diag.wifi.sleep ? 'on, needed for Bluetooth' : 'off'}</dd>
            <dt>Server lost</dt>
            <dd>{c.server_down ?? 0}×</dd>
            <dt>Free memory</dt>
            <dd>
              {Math.round(diag.heap.int / 1024)} KB (low {Math.round(diag.heap.int_min / 1024)} KB)
            </dd>
          </dl>
        </div>
      </div>

      <div>
        <h3>Recent events</h3>
        {error && <div class="muted">{error}</div>}
        <div class="log">
          {[...events].reverse().map(([seq, ms, type, v1, v2]) => {
            const e = EVENTS[type];
            const bad = e?.bad || (type === 'stream_end' && v1 !== 0);
            return (
              <div key={seq} class={bad ? 't-WARNING' : 't-INFO'}>
                {new Date(Date.now() - (diag.uptime_ms - ms)).toLocaleTimeString()}{' '}
                {e ? e.text(v1, v2) : `${type} ${v1} ${v2}`}
              </div>
            );
          })}
        </div>
      </div>
    </Card>
  );
}
