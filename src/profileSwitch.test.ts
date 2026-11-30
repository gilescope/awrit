import { expect, test } from 'bun:test';
import { profileRequest, wrongAccountPage } from './profileSwitch';

const NOT_FOUND = `Page not found
Claude can help with many things, but finding this page isn’t one of them.
Go back home
You’re signed in as someone@example.com. Sign in with a different account`;

test('a claude.ai page the signed-in account cannot see is a wrong-account page', () => {
  expect(wrongAccountPage('https://claude.ai/chat/abc', NOT_FOUND)).toBe(true);
  expect(wrongAccountPage('https://claude.ai/chat/abc', NOT_FOUND.replaceAll('’', "'"))).toBe(true);
});

test('the same words elsewhere, or an ordinary page, are not', () => {
  expect(wrongAccountPage('https://example.com/x', NOT_FOUND)).toBe(false);
  expect(wrongAccountPage('https://claude.ai.example.com/x', NOT_FOUND)).toBe(false);
  expect(wrongAccountPage('https://claude.ai/chat/abc', 'Page not found')).toBe(false);
  expect(wrongAccountPage('https://claude.ai/new', 'You’re signed in as a@b.c. How can I help?')).toBe(false);
  expect(wrongAccountPage('not a url', NOT_FOUND)).toBe(false);
});

test('a request to the terminal is a user variable carrying the address in base64', () => {
  const url = 'https://claude.ai/chat/abc?x=1';
  expect(profileRequest('switch', url)).toBe(
    `\x1b]1337;SetUserVar=awrit_profile_switch=${Buffer.from(url).toString('base64')}\x07`,
  );
  expect(profileRequest('mismatch', url)).toContain('SetUserVar=awrit_profile_mismatch=');
});

test('only a web address of sane length is sent', () => {
  expect(profileRequest('switch', 'file:///etc/passwd')).toBe('');
  expect(profileRequest('switch', `https://a.b/${'x'.repeat(2100)}`)).toBe('');
});
