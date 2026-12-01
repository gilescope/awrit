import { expect, test } from 'bun:test';
import { extensionIds } from './extensionIds';

test('AWRIT_EXTENSIONS lists Chrome Web Store ids; anything else is ignored', () => {
  const dashlane = 'fdjamakpfbbddfjaooikfcpapjohcfmg';
  const wallet = 'nkbihfbeogaeaoehlefnkodbefgpgknn';
  expect(extensionIds({})).toEqual([]);
  expect(extensionIds({ AWRIT_EXTENSIONS: ` ${dashlane}, ${wallet} ` })).toEqual([dashlane, wallet]);
  expect(extensionIds({ AWRIT_EXTENSIONS: `${dashlane},${dashlane}` })).toEqual([dashlane]);
  expect(extensionIds({ AWRIT_EXTENSIONS: '../evil,https://x/y.crx,ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP,abc' })).toEqual([]);
});

test('an extension with a pop-up gets a button named by its first word', () => {
  const { extensionButtons } = require('./extensionIds');
  expect(
    extensionButtons([
      { id: 'a'.repeat(32), name: 'Dashlane — Password Manager', manifest: { action: { default_popup: 'popup/index.html' } } },
      { id: 'b'.repeat(32), name: 'MetaMask', manifest: { browser_action: { default_popup: '/home.html#x' } } },
      { id: 'c'.repeat(32), name: 'No pop-up', manifest: {} },
      { id: 'd'.repeat(32), name: 'Escapes', manifest: { action: { default_popup: 'https://evil.example/x' } } },
    ]),
  ).toEqual([
    { id: 'a'.repeat(32), label: 'Dashlane', url: `chrome-extension://${'a'.repeat(32)}/popup/index.html` },
    { id: 'b'.repeat(32), label: 'MetaMask', url: `chrome-extension://${'b'.repeat(32)}/home.html#x` },
  ]);
});

test('an extension may open web pages and its own pages in the tab, nothing else', () => {
  const { extensionTabUrl } = require('./extensionIds');
  const id = 'a'.repeat(32);
  expect(extensionTabUrl('https://app.dashlane.com/#/login')).toBe('https://app.dashlane.com/#/login');
  expect(extensionTabUrl(`chrome-extension://${id}/home.html`)).toBe(`chrome-extension://${id}/home.html`);
  expect(extensionTabUrl([`chrome-extension://${id}/a.html`, 'https://b.example'])).toBe(`chrome-extension://${id}/a.html`);
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', '', undefined, []]) {
    expect(extensionTabUrl(bad as any)).toBeUndefined();
  }
});
