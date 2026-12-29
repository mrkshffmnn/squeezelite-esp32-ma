import { signal } from '@preact/signals';
import * as api from './api';
import { config, gpio, fieldValue, refreshConfig } from './state';
import { Card, Field, DerivedField, Notice } from './ui';
import { PRESETS, type Preset } from './presets';
import { getKv, setKv, unknownKv, parsePins, PIN_ROLES } from './kvconfig';

/* ------------------------------------------------------------------ presets */

const applying = signal<string | null>(null);
const applied = signal<string | null>(null);
const applyError = signal<string | null>(null);
const confirming = signal<Preset | null>(null);

const SUPPORT_BADGE = {
  supported: <span class="badge saved">supported</span>,
  partial: <span class="badge dirty">partial</span>,
  unsupported: <span class="badge error">not supported</span>,
};

export function Presets() {
  const current = String(config.value['model_config']?.value ?? '');

  async function apply(p: Preset) {
    confirming.value = null;
    applying.value = p.name;
    applyError.value = null;
    try {
      const payload: Record<string, { type: number; value: string }> = {
        model_config: { type: 33, value: p.name },
      };
      for (const [k, v] of Object.entries(p.config)) payload[k] = { type: 33, value: v };
      await api.setConfig(payload);
      await refreshConfig();
      applied.value = p.name;
    } catch (e) {
      applyError.value = (e as Error).message;
    } finally {
      applying.value = null;
    }
  }

  return (
    <Card
      id="hw-presets"
      title="Board preset"
      subtitle={current ? `Currently set to ${current}` : 'No preset applied'}
      defaultOpen={!current}
    >
      <div class="muted">
        A preset fills in the DAC wiring, GPIO roles and S/PDIF pins for a known board in one
        go. Support levels reflect this firmware, which has the display, LED strip, battery
        and per-board target code removed.
      </div>

      {applyError.value && <Notice kind="err">{applyError.value}</Notice>}
      {applied.value && (
        <Notice kind="ok">
          Applied <b>{applied.value}</b>. Restart the device for the new wiring to take effect.
        </Notice>
      )}

      {confirming.value && (
        <Notice kind="warn">
          Apply <b>{confirming.value.name}</b>? This overwrites{' '}
          {Object.keys(confirming.value.config).join(', ')}.
          {confirming.value.support !== 'supported' && <> {confirming.value.note}</>}
          <div class="actions" style="margin-top:0.5rem">
            <button class="primary" onClick={() => void apply(confirming.value!)}>
              Apply it
            </button>
            <button class="ghost" onClick={() => (confirming.value = null)}>
              Cancel
            </button>
          </div>
        </Notice>
      )}

      <div class="aplist">
        {PRESETS.map((p) => (
          <div key={p.name} class={`preset${p.support === 'unsupported' ? ' dim' : ''}`}>
            <div class="preset-main">
              <span class="ap-name">{p.name}</span>
              {SUPPORT_BADGE[p.support]}
              {p.name === current && <span class="badge saving">current</span>}
            </div>
            {p.note && <div class="hint">{p.note}</div>}
            {p.dropped.length > 0 && (
              <div class="hint">
                Not applied on this firmware: {p.dropped.join(', ')}.
              </div>
            )}
            <div class="actions">
              <button
                class="sm"
                disabled={applying.value !== null || p.support === 'unsupported'}
                onClick={() => (confirming.value = p)}
              >
                {applying.value === p.name ? 'Applying…' : 'Apply'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------------- DAC */

const DAC_MODELS = ['TAS57xx', 'TAS5713', 'AC101', 'WM8978', 'ES8388', 'I2S'];
const DAC_KNOWN = ['model', 'bck', 'ws', 'do', 'di', 'sda', 'scl', 'i2c', 'mute', 'mck'];

export function Dac() {
  const line = fieldValue('dac_config');
  const extra = unknownKv(line, DAC_KNOWN);
  const model = getKv(line, 'model') ?? '';

  return (
    <Card
      id="hw-dac"
      title="DAC / codec"
      subtitle={model ? `${model} on I²S` : 'Not configured'}
      defaultOpen={false}
    >
      <div class="muted">
        Which audio chip is fitted and which pins it is wired to. These come from the board
        design, so a preset above is usually the right way to set them.
      </div>

      <DerivedField
        nvsKey="dac_config"
        part="model"
        read={getKv}
        write={setKv}
        label="Model"
        options={DAC_MODELS.map((m) => ({ value: m, label: m }))}
        hint="I2S means a plain DAC with no control interface."
      />

      <h3>I²S audio pins</h3>
      <div class="grid2">
        <DerivedField nvsKey="dac_config" part="bck" read={getKv} write={setKv} label="Bit clock (BCK)" hint="e.g. 27" />
        <DerivedField nvsKey="dac_config" part="ws" read={getKv} write={setKv} label="Word select (WS / LRCK)" hint="e.g. 25" />
        <DerivedField nvsKey="dac_config" part="do" read={getKv} write={setKv} label="Data out (DO)" hint="ESP32 to DAC. e.g. 26" />
        <DerivedField nvsKey="dac_config" part="di" read={getKv} write={setKv} label="Data in (DI)" hint="DAC to ESP32, for codecs with a microphone input." />
      </div>

      <h3>Control interface (I²C)</h3>
      <div class="muted">Only needed for codecs that are configured over I²C, such as the ES8388 and AC101.</div>
      <div class="grid2">
        <DerivedField nvsKey="dac_config" part="sda" read={getKv} write={setKv} label="SDA" hint="e.g. 33" />
        <DerivedField nvsKey="dac_config" part="scl" read={getKv} write={setKv} label="SCL" hint="e.g. 32" />
        <DerivedField nvsKey="dac_config" part="i2c" read={getKv} write={setKv} label="I²C address" hint="Decimal, e.g. 16. Not hex." />
        <DerivedField nvsKey="dac_config" part="mute" read={getKv} write={setKv} label="Mute GPIO" hint="Append :0 or :1 for the active level, e.g. 14:0" />
      </div>

      {extra.length > 0 && (
        <div class="muted">
          Also set: {extra.map((p) => (p.value === undefined ? p.key : `${p.key}=${p.value}`)).join(', ')}
        </div>
      )}

      <Field
        nvsKey="dac_config"
        label="Raw dac_config"
        hint="The full string, if you would rather edit it directly."
      />
      <Field
        nvsKey="dac_controlset"
        label="Control sequence"
        multiline
        hint="JSON register writes for init, poweron and poweroff. Empty for most boards."
      />
    </Card>
  );
}

/* -------------------------------------------------------------------- SPDIF */

export function Spdif() {
  const line = fieldValue('spdif_config');
  return (
    <Card
      id="hw-spdif"
      title="S/PDIF output"
      subtitle={line ? 'Configured' : 'Not in use'}
      defaultOpen={false}
    >
      <div class="muted">
        Digital output on three pins. Leave empty unless the board actually has an S/PDIF
        transmitter wired up.
      </div>
      <div class="grid2">
        <DerivedField nvsKey="spdif_config" part="bck" read={getKv} write={setKv} label="Bit clock (BCK)" hint="e.g. 33" />
        <DerivedField nvsKey="spdif_config" part="ws" read={getKv} write={setKv} label="Word select (WS)" hint="e.g. 25" />
        <DerivedField nvsKey="spdif_config" part="do" read={getKv} write={setKv} label="Data out (DO)" hint="e.g. 15" />
      </div>
    </Card>
  );
}

/* ----------------------------------------------------------------- GPIO map */

export function Pins() {
  const roles = parsePins(fieldValue('set_GPIO'));

  return (
    <Card id="hw-pins" title="GPIO roles" subtitle={`${roles.length} assigned`} defaultOpen={false}>
      <div class="muted">
        Extra pins the firmware drives or watches, beyond the audio bus. Written as
        <code> gpio=role</code>, with <code>:0</code> or <code>:1</code> for the active level.
      </div>

      {roles.length > 0 && (
        <div class="scroll-x">
          <table class="tbl">
            <thead>
              <tr>
                <th>GPIO</th>
                <th>Role</th>
                <th>Active</th>
                <th>What it does</th>
              </tr>
            </thead>
            <tbody>
              {roles.map((p) => (
                <tr key={p.gpio}>
                  <td class="num">{p.gpio}</td>
                  <td>{p.role}</td>
                  <td class="num">{p.level ?? '—'}</td>
                  <td class="muted">{PIN_ROLES[p.role] ?? 'Board-specific'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Field
        nvsKey="set_GPIO"
        label="Assignments"
        hint="e.g. 21=amp,22=green:0,39=jack:0"
        datalist={Object.keys(PIN_ROLES)}
      />

      <h3>Reported by the device</h3>
      <div class="scroll-x">
        <table class="tbl">
          <thead>
            <tr>
              <th>GPIO</th>
              <th>Name</th>
              <th>Group</th>
              <th>Fixed</th>
            </tr>
          </thead>
          <tbody>
            {gpio.value
              .filter((p) => p.gpio >= 0)
              .sort((a, b) => a.gpio - b.gpio)
              .map((p) => (
                <tr key={`${p.group}-${p.name}-${p.gpio}`}>
                  <td class="num">{p.gpio}</td>
                  <td>{p.name}</td>
                  <td>{p.group}</td>
                  <td>{p.fixed ? 'yes' : ''}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/* -------------------------------------------------------------------- other */

export function OtherHardware() {
  return (
    <Card id="hw-other" title="Peripherals" subtitle="Buttons, encoders, expanders, sleep" defaultOpen={false}>
      <Field
        nvsKey="spi_config"
        label="SPI bus"
        hint="Drives GPIO expanders. e.g. dc=27,data=19,clk=18"
      />
      <Field nvsKey="gpio_exp_config" label="GPIO expander" hint="Leave empty unless one is fitted." />
      <Field nvsKey="rotary_config" label="Rotary encoder" hint="e.g. A=4,B=5,SW=6" />
      <Field nvsKey="volume_rotary" label="Volume encoder" />
      <Field nvsKey="actrls_config" label="Button actions" multiline hint="JSON describing button GPIOs and the actions they trigger." />
      <Field nvsKey="led_brightness" label="LED brightness" />
      <Field nvsKey="sleep_config" label="Sleep" hint="Wake sources and idle-sleep rules." />
      <Field nvsKey="i2c_config" label="System I²C bus" hint="Separate from the DAC's control pins above." />
    </Card>
  );
}
