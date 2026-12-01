import { appendFileSync } from 'node:fs';

/**
 * Where typed keys go, one line each in $AWRIT_TRACE_KEYS, for finding dropped letters: a key
 * taken by a shortcut, or sent to a page without focus, shows here. Never which key: this
 * file would otherwise hold passwords.
 */
const file = process.env.AWRIT_TRACE_KEYS;

type Key = { code: string; modifiers: string[]; down: boolean; isCharEvent: boolean };
/** `binding`: a shortcut took it. `page` / `toolbar`: sent on as input. */
export type KeyFate = 'binding' | 'page' | 'toolbar';

export function keyTraceLine(
  key: Key,
  fate: KeyFate,
  state: { inputFocused: boolean; pageFocused: boolean },
  now: number,
): string {
  return JSON.stringify({
    t: Math.round(now),
    down: key.down,
    char: key.isCharEvent,
    mods: key.modifiers.filter((m) => m !== 'isAutoRepeat').length,
    repeat: key.modifiers.includes('isAutoRepeat'),
    fate,
    ...state,
  });
}

export const keyTrace = {
  enabled: Boolean(file),
  record(key: Key, fate: KeyFate, state: { inputFocused: boolean; pageFocused: boolean }) {
    if (!file) return;
    try {
      appendFileSync(file, `${keyTraceLine(key, fate, state, performance.now())}\n`, { mode: 0o600 });
    } catch {
      // Tracing is best effort and must never affect typing.
    }
  },
};
