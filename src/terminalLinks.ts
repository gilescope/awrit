/**
 * Terminal links in web pages: `tab://<org>/<clone>` (a terminal tab by its folder) and
 * `session://<id>` (a Claude session) are the terminal's own addresses. Clicked in a page,
 * awrit hands them to the terminal with a user variable (OSC 1337 SetUserVar
 * `awrit_open_link`), whose scripting opens them as it would a click in a pane.
 * The pattern matches wezterm's hyperlink rules for the same addresses, and
 * content-preload.js carries a copy of it (a test keeps the two equal).
 */

export const TERMINAL_LINK =
  /\b(?:tab:\/\/[\w~./-]*[\w~-]\/?|session:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-]))/g;
export const TERMINAL_LINK_SOURCE = TERMINAL_LINK.source;
// Longer than any folder or id needs: the terminal refuses more anyway.
const MAX_LEN = 300;

/** The terminal link in `text` that covers character `offset`, if any. */
export function terminalLinkAt(text: string, offset: number): string | undefined {
  for (const match of text.matchAll(new RegExp(TERMINAL_LINK_SOURCE, 'g'))) {
    if (match.index <= offset && offset < match.index + match[0].length) return match[0];
  }
  return undefined;
}

/** The terminal sequence asking it to open `uri`; empty for anything but one whole link. */
export function terminalLinkRequest(uri: string): string {
  if (uri.length > MAX_LEN) return '';
  const whole = new RegExp(`^(?:${TERMINAL_LINK_SOURCE})$`);
  if (!whole.test(uri)) return '';
  return `\x1b]1337;SetUserVar=awrit_open_link=${Buffer.from(uri).toString('base64')}\x07`;
}
