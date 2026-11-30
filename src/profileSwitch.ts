/**
 * Browser profiles under a terminal that manages them: a pane shows its profile's label in
 * the top bar, and asks the terminal for the same address in the other profile, either when
 * the label is clicked or when the page turns out to belong to another account.
 *
 * awrit only asks, with a user variable (OSC 1337 SetUserVar) the terminal's own scripting
 * listens for; which profile comes next, and restarting the pane in it, is the terminal's.
 */

const MAX_URL_LEN = 2048;

/** Where a signed-in account that cannot see a page says so. */
const WRONG_ACCOUNT: Record<string, RegExp[]> = {
  'claude.ai': [/Page not found/, /You.re signed in as /, /Sign in with a different account/],
};

/** True when `text` (the page's visible text) says its account cannot see `url`. */
export function wrongAccountPage(url: string, text: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  const signs = WRONG_ACCOUNT[host];
  return signs !== undefined && signs.every((sign) => sign.test(text));
}

/**
 * The terminal sequence asking for `url` in the other profile: `switch` when the user asked,
 * `mismatch` when the page did (the terminal may refuse a second one for the same address).
 * Empty for anything but a web address.
 */
export function profileRequest(kind: 'switch' | 'mismatch', url: string): string {
  if (!/^https?:\/\//.test(url) || url.length > MAX_URL_LEN) return '';
  return `\x1b]1337;SetUserVar=awrit_profile_${kind}=${Buffer.from(url).toString('base64')}\x07`;
}
