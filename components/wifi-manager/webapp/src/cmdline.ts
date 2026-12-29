// The squeezelite command line lives in NVS as one opaque string, e.g.
//
//   squeezelite -o i2s -n Kitchen -s 192.168.1.42 -b 500:2000 -C 30 -d all=info
//
// The old UI made you edit that by hand, which is how a typo in -s takes a
// speaker off the network. These helpers pull individual flags out so the UI can
// present "Player name" and "Server" as ordinary fields, then put the value back
// without disturbing any of the other flags -- including ones this UI knows
// nothing about.

export type Arg = { flag: string; value?: string };

/** Splits a command line, honouring single and double quotes. */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
    }
  }
  if (cur || has) out.push(cur);
  return out;
}

const needsQuote = (s: string) => s === '' || /\s|"|'/.test(s);
const quote = (s: string) => (needsQuote(s) ? `"${s.replace(/"/g, '\\"')}"` : s);

/**
 * Reads the value of a single-dash flag. Returns undefined when the flag is
 * absent, and '' when it is present with no value.
 */
export function getFlag(line: string, flag: string): string | undefined {
  const t = tokenize(line);
  const i = t.indexOf(`-${flag}`);
  if (i === -1) return undefined;
  const next = t[i + 1];
  return next === undefined || next.startsWith('-') ? '' : next;
}

/**
 * Returns the line with `flag` set to `value`. Appends the flag when it was not
 * there, removes it when value is empty. Every other token keeps its position,
 * so flags this UI does not understand survive a round trip untouched.
 */
export function setFlag(line: string, flag: string, value: string): string {
  const t = tokenize(line);
  const i = t.indexOf(`-${flag}`);
  const v = value.trim();

  if (i === -1) {
    return v ? `${line.trim()} -${flag} ${quote(v)}` : line;
  }
  const hasValue = t[i + 1] !== undefined && !t[i + 1].startsWith('-');
  if (!v) {
    t.splice(i, hasValue ? 2 : 1);
  } else if (hasValue) {
    t[i + 1] = v;
  } else {
    t.splice(i + 1, 0, v);
  }
  return t.map(quote).join(' ');
}

/** The output device, e.g. "i2s" from `-o i2s`. */
export const outputDevice = (line: string) => getFlag(line, 'o') ?? '';

/**
 * Everything except the flags the UI surfaces as real fields -- shown read-only
 * so it is obvious what else is in effect without inviting a hand edit.
 */
export function otherFlags(line: string, known: string[]): Arg[] {
  const t = tokenize(line);
  const out: Arg[] = [];
  for (let i = 1; i < t.length; i++) {
    if (!t[i].startsWith('-')) continue;
    const flag = t[i].slice(1);
    const next = t[i + 1];
    const value = next !== undefined && !next.startsWith('-') ? next : undefined;
    if (!known.includes(flag)) out.push({ flag, value });
    if (value !== undefined) i++;
  }
  return out;
}
