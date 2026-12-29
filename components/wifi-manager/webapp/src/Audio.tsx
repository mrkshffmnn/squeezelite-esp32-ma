import { signal } from '@preact/signals';
import { config, fieldValue, editField, saveField } from './state';
import { Card, Field, DerivedField, Notice } from './ui';
import { getFlag, setFlag, outputDevice } from './cmdline';

/**
 * Output templates, carried over from the old UI's "Usage Templates". Picking an
 * output mode sets the buffer sizes, close timeout and maximum sample rate that
 * go with it, rather than making you remember that S/PDIF caps at 48 kHz and
 * Bluetooth at 44.1.
 */
const OUTPUT_TEMPLATES: Record<string, { label: string; note: string; flags: Record<string, string> }> = {
  I2S: {
    label: 'I²S DAC',
    note: 'The on-board codec. Highest sample rate of the three.',
    flags: { b: '500:2000', C: '30', Z: '96000' },
  },
  SPDIF: {
    label: 'S/PDIF',
    note: 'Digital output. Capped at 48 kHz.',
    flags: { b: '500:2000', C: '30', Z: '48000' },
  },
  BT: {
    label: 'Bluetooth out',
    note: 'Sends audio to a Bluetooth speaker. Capped at 44.1 kHz.',
    flags: { b: '500:2000', C: '30', Z: '44100' },
  },
};

const pendingTemplate = signal<string | null>(null);

function OutputTemplate() {
  const line = fieldValue('autoexec1');
  const current = outputDevice(line).toUpperCase();

  function applyTemplate(mode: string) {
    const t = OUTPUT_TEMPLATES[mode];
    let next = setFlag(line, 'o', mode);
    for (const [flag, value] of Object.entries(t.flags)) next = setFlag(next, flag, value);
    editField('autoexec1', next);
    void saveField('autoexec1');
    pendingTemplate.value = null;
  }

  return (
    <div class="field">
      <label>Output</label>
      <div class="actions">
        {Object.entries(OUTPUT_TEMPLATES).map(([mode, t]) => (
          <button
            key={mode}
            class={current === mode ? 'primary sm' : 'sm'}
            onClick={() => (current === mode ? undefined : (pendingTemplate.value = mode))}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div class="hint">{OUTPUT_TEMPLATES[current]?.note ?? 'No output mode set.'}</div>

      {pendingTemplate.value && (
        <Notice kind="warn">
          Switch to {OUTPUT_TEMPLATES[pendingTemplate.value].label}? This also sets the buffer
          sizes, close timeout and maximum sample rate for that mode.
          <div class="actions" style="margin-top:0.5rem">
            <button class="primary sm" onClick={() => applyTemplate(pendingTemplate.value!)}>
              Switch
            </button>
            <button class="ghost sm" onClick={() => (pendingTemplate.value = null)}>
              Cancel
            </button>
          </div>
        </Notice>
      )}
    </div>
  );
}

export function Sound() {
  const hasBt = 'enable_bt_sink' in config.value;
  const line = fieldValue('autoexec1');

  return (
    <Card id="sound" title="Sound" subtitle="Output mode, tuning and Bluetooth." defaultOpen={false}>
      <OutputTemplate />

      <div class="grid2">
        <DerivedField
          nvsKey="autoexec1"
          part="b"
          read={getFlag}
          write={setFlag}
          label="Buffers"
          hint="stream:output in KB. Larger survives a worse network, at the cost of RAM."
        />
        <DerivedField
          nvsKey="autoexec1"
          part="C"
          read={getFlag}
          write={setFlag}
          label="Close output after"
          hint="Seconds of silence before the output device is released. Empty keeps it open."
        />
      </div>

      <div class="grid2">
        <Field
          nvsKey="jack_mutes_amp"
          label="Headphone jack mutes the amplifier"
          options={[
            { value: 'y', label: 'Yes' },
            { value: 'n', label: 'No' },
          ]}
          hint="Silences the speaker terminals when a jack is inserted."
        />
        <Field nvsKey="loudness" label="Loudness" hint="0 to 10. 0 disables loudness compensation." />
      </div>

      <Field
        nvsKey="equalizer"
        label="Equalizer"
        hint="Ten comma-separated gains in dB, 60 Hz to 16 kHz. Empty means flat."
      />

      {hasBt && (
        <>
          <h3>Bluetooth receiver</h3>
          <div class="muted">
            Lets anything that can send audio over Bluetooth pair with this speaker and play
            to it — phone, tablet, laptop, or anything else.
          </div>
          <div class="grid2">
            <Field
              nvsKey="enable_bt_sink"
              label="Accept Bluetooth audio"
              options={[
                { value: 'Y', label: 'Enabled' },
                { value: 'N', label: 'Disabled' },
              ]}
            />
            <Field nvsKey="bt_name" label="Bluetooth name" hint="The name this speaker advertises when pairing." />
            <Field nvsKey="bt_sink_pin" label="Pairing PIN" hint="Usually 0000 or 1234." />
            <Field nvsKey="bt_sink_volume" label="Initial volume" hint="0 to 127." />
          </div>
        </>
      )}

      <div class="muted">
        Full command line: <code>{line || '(not set)'}</code>
      </div>
    </Card>
  );
}
