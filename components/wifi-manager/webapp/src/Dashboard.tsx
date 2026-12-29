import type { ComponentChildren } from 'preact';
import { status, config, online, lost, missedPolls } from './state';
import { Card, Bars } from './ui';

const btLabel = (s?: number) => (s === 2 ? 'Connected' : s === 1 ? 'Connecting' : 'Idle');

function Row({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

export function Overview() {
  const s = status.value;
  if (!s) return <Card id="overview" title="Now"><div class="muted">Waiting for the device…</div></Card>;

  const health = lost.value
    ? { kind: 'err' as const, text: 'Not responding' }
    : !online.value
      ? { kind: 'warn' as const, text: `Reconnecting (${missedPolls.value} missed)` }
      : { kind: 'ok' as const, text: 'Online' };

  return (
    <Card
      id="overview"
      title="Now"
      subtitle="Live state, refreshed every couple of seconds."
      badge={<span class={`badge ${health.kind === 'ok' ? 'saved' : health.kind === 'warn' ? 'dirty' : 'error'}`}>{health.text}</span>}
    >
      <div class="grid2">
        <div>
          <h3>Network</h3>
          <dl class="kv">
            <Row label="Network">{s.ssid ?? '—'}</Row>
            <Row label="Signal">
              {typeof s.rssi === 'number' ? (
                <>
                  {s.rssi} dBm <Bars rssi={s.rssi} />
                </>
              ) : (
                '—'
              )}
            </Row>
            <Row label="Address">{s.ip ?? '—'}</Row>
            <Row label="Gateway">{s.gw ?? '—'}</Row>
            <Row label="Interface">{s.if ?? '—'}</Row>
            <Row label="Drops since boot">{s.disconnect_count ?? 0}</Row>
            {typeof s.avg_conn_time === 'number' && s.avg_conn_time > 0 && (
              <Row label="Avg. time connected">{s.avg_conn_time}s</Row>
            )}
          </dl>
        </div>

        <div>
          <h3>Playback</h3>
          <dl class="kv">
            <Row label="Server">{s.lms_ip ? `${s.lms_ip}:${s.lms_cport ?? ''}` : 'not connected'}</Row>
            <Row label="Bluetooth">{btLabel(s.bt_status)}</Row>
            <Row label="Headphone jack">{s.Jack ? 'inserted' : 'not inserted'}</Row>
            <Row label="Bit depth">{s.depth ? `${s.depth}-bit` : '—'}</Row>
            <Row label="Board">{String(config.value['board_model']?.value ?? '—')}</Row>
            <Row label="Preset">{String(config.value['model_config']?.value ?? 'none')}</Row>
          </dl>
        </div>
      </div>

      <div>
        <h3>Firmware</h3>
        <dl class="kv">
          <Row label="Version">{s.version ?? '—'}</Row>
          <Row label="Image">{s.recovery === 1 ? 'recovery' : 'application'}</Row>
          <Row label="Platform">{s.platform_name ?? '—'}</Row>
        </dl>
      </div>
    </Card>
  );
}
