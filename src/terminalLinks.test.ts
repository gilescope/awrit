import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TERMINAL_LINK_SOURCE, terminalLinkAt, terminalLinkRequest } from './terminalLinks';

const id = '8dd14a5d-6973-4673-826c-75b4471b175f';

test('tab:// and session:// addresses are found in page text, without the sentence around them', () => {
  const text = `Filed by Claude session \`${id}\` in tab://gilescope/x. See session://${id}, or tab://~/data/notes/.`;
  const at = (needle: string) => terminalLinkAt(text, text.indexOf(needle) + 2);
  expect(at('tab://gilescope')).toBe('tab://gilescope/x');
  expect(at('session://')).toBe(`session://${id}`);
  expect(at('tab://~')).toBe('tab://~/data/notes/');
  // A bare id, or a click beside a link, is no link.
  expect(terminalLinkAt(text, text.indexOf(id) + 2)).toBeUndefined();
  expect(terminalLinkAt(text, 0)).toBeUndefined();
  expect(terminalLinkAt('session://8dd14a5d', 3)).toBeUndefined();
});

test('the request to the terminal is a user variable, and only for a well-formed link', () => {
  expect(terminalLinkRequest('tab://gilescope/x')).toBe(`\x1b]1337;SetUserVar=awrit_open_link=${Buffer.from('tab://gilescope/x').toString('base64')}\x07`);
  expect(terminalLinkRequest(`session://${id}`)).toContain('awrit_open_link=');
  for (const bad of ['https://x.io', 'tab://', 'tab://a/b c', `session://${id}x`, `tab://${'a/'.repeat(200)}b`, 'tab://a/\x07b'])
    expect(terminalLinkRequest(bad)).toBe('');
});

test('the page script finds links with the same pattern', () => {
  const preload = readFileSync(join(import.meta.dir, 'content-preload.js'), 'utf8');
  expect(preload).toContain(TERMINAL_LINK_SOURCE);
});
