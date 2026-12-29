// The hardware settings are stored as one comma-separated string each, e.g.
//
//   dac_config   model=ES8388,bck=27,ws=25,do=26,sda=33,scl=32,di=35,i2c=16
//   spdif_config bck=33,ws=25,do=15
//   set_GPIO     21=amp,22=green:0,39=jack:0
//
// Editing those by hand means knowing that "bck" is the bit clock and "do" is
// data out. These helpers split the string into pairs so the UI can label each
// one, and put it back together preserving order and any key the UI does not
// know about -- including bare flags like "mck" that have no value at all.

export interface Pair {
  key: string;
  /** undefined for a bare flag such as `mck`. */
  value?: string;
}

export function parseKv(s: string): Pair[] {
  return (s ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((tok) => {
      const eq = tok.indexOf('=');
      return eq === -1 ? { key: tok } : { key: tok.slice(0, eq), value: tok.slice(eq + 1) };
    });
}

export const formatKv = (pairs: Pair[]): string =>
  pairs.map((p) => (p.value === undefined ? p.key : `${p.key}=${p.value}`)).join(',');

export const getKv = (s: string, key: string): string | undefined =>
  parseKv(s).find((p) => p.key.toLowerCase() === key.toLowerCase())?.value;

/**
 * Sets one key, appending when absent and removing when the value is cleared.
 * Every other pair keeps its position.
 */
export function setKv(s: string, key: string, value: string): string {
  const pairs = parseKv(s);
  const i = pairs.findIndex((p) => p.key.toLowerCase() === key.toLowerCase());
  const v = value.trim();
  if (i === -1) {
    if (!v) return s;
    return formatKv([...pairs, { key, value: v }]);
  }
  if (!v) return formatKv(pairs.filter((_, n) => n !== i));
  const next = [...pairs];
  next[i] = { key: next[i].key, value: v };
  return formatKv(next);
}

/** Pairs whose key is not in `known`, so the UI can show what else is set. */
export const unknownKv = (s: string, known: string[]): Pair[] => {
  const lower = known.map((k) => k.toLowerCase());
  return parseKv(s).filter((p) => !lower.includes(p.key.toLowerCase()));
};

/* ------------------------------------------------------------------ set_GPIO */

/**
 * set_GPIO is the other way round: the GPIO number is the key and the role is
 * the value, e.g. "21=amp,22=green:0,39=jack:0". The ":0" suffix is the active
 * level.
 */
export interface PinRole {
  gpio: string;
  role: string;
  level?: string;
}

export const parsePins = (s: string): PinRole[] =>
  parseKv(s).map((p) => {
    const [role, level] = (p.value ?? '').split(':');
    return { gpio: p.key, role, level };
  });

export const formatPins = (pins: PinRole[]): string =>
  pins
    .filter((p) => p.gpio && p.role)
    .map((p) => `${p.gpio}=${p.role}${p.level ? ':' + p.level : ''}`)
    .join(',');

/** Roles the firmware understands, with what each one does. */
export const PIN_ROLES: Record<string, string> = {
  amp: 'Switches the amplifier on when audio plays',
  jack: 'Senses the headphone jack',
  green: 'Status LED, green',
  red: 'Status LED, red',
  spkfault: 'Amplifier fault input',
  ir: 'Infrared receiver',
  vcc: 'Driven permanently high',
  gnd: 'Driven permanently low',
};
