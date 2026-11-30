import { expect, test } from 'bun:test';
import { keyTraceLine } from './keyTrace';

test('a traced key says what became of it and never which key it was', () => {
  const line = keyTraceLine(
    { code: 'p', modifiers: ['shift'], down: true, isCharEvent: true },
    'binding',
    { inputFocused: false, pageFocused: true },
    1234.5,
  );
  expect(JSON.parse(line)).toEqual({
    t: 1235, down: true, char: true, mods: 1, repeat: false, fate: 'binding', inputFocused: false, pageFocused: true,
  });
  expect(line).not.toContain('"p"');
  expect(line).not.toContain('code');
});
