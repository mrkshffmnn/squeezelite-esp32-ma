import { status, online, lost, missedPolls, expectDisconnect, theme, setTheme, config } from './state';
import { Bars } from './ui';

/** bt_status maps to esp_a2d_connection_state_t. 2 == CONNECTED. */
const btLabel = (s?: number) => (s === 2 ? 'connected' : s === 1 ? 'connecting' : 'idle');

function Conn() {
  if (expectDisconnect.value) return <><span class="dot warn live" /> rebooting…</>;
  if (lost.value) return <><span class="dot err" /> no response</>;
  if (!online.value) return <><span class="dot warn live" /> reconnecting…</>;
  return <><span class="dot live" /> online</>;
}

export function Header() {
  const s = status.value;
  const name = String(config.value['host_name']?.value ?? s?.project_name ?? 'Squeezelite-ESP32');
  const t = theme.value;

  return (
    <header class="hdr">
      <div class="hdr-in">
        <div class="hdr-name">
          <span>{name}</span>
          {s?.recovery === 1 && <span class="badge dirty">recovery</span>}
        </div>
        <div class="actions">
          <button
            class="ghost sm"
            title="Switch between light, dark and system"
            aria-label={`Theme: ${t}`}
            onClick={() => setTheme(t === 'system' ? 'light' : t === 'light' ? 'dark' : 'system')}
          >
            {t === 'system' ? '◐ auto' : t === 'light' ? '☀ light' : '☾ dark'}
          </button>
        </div>
      </div>

      <div class="facts">
        <span class="fact"><Conn /></span>
        {s?.ssid && (
          <span class="fact">
            <b>{s.ssid}</b>
            {typeof s.rssi === 'number' && <Bars rssi={s.rssi} />}
          </span>
        )}
        {s?.ip && <span class="fact">IP <b>{s.ip}</b></span>}
        {s?.lms_ip && <span class="fact">server <b>{s.lms_ip}</b></span>}
        {typeof s?.bt_status === 'number' && (
          <span class="fact">bluetooth <b>{btLabel(s.bt_status)}</b></span>
        )}
        {typeof s?.Jack === 'boolean' && (
          <span class="fact">jack <b>{s.Jack ? 'in' : 'out'}</b></span>
        )}
        {typeof s?.disconnect_count === 'number' && s.disconnect_count > 0 && (
          <span class="fact" title="WiFi drops since boot">
            drops <b>{s.disconnect_count}</b>
          </span>
        )}
        {missedPolls.value > 0 && !lost.value && (
          <span class="fact">missed polls <b>{missedPolls.value}</b></span>
        )}
      </div>
    </header>
  );
}
