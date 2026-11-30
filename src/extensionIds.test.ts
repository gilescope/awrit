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
