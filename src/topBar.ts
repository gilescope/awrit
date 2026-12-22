/**
 * The top bar: an optional strip above the page holding back, forward, reload and the address,
 * like a desktop browser's. The page is laid out below it; only clicks in the strip go to the
 * toolbar, so the page keeps the keyboard. Off unless asked for.
 */

import { uiZoom } from './zoom-state';

/** Height of the strip, in the layout's pixels, before the interface zoom. */
export const TOP_BAR_HEIGHT = 56;

/**
 * The strip's height: `TOP_BAR_HEIGHT` times the interface zoom when `AWRIT_URL_BAR=top` or the config has
 * `urlBar.position: 'top'`, else 0 (no bar). `AWRIT_URL_BAR=0` turns a configured bar off.
 */
export function topBarHeight(
  config: { urlBar?: { position?: string } },
  env: Record<string, string | undefined> = process.env,
): number {
  if (env.AWRIT_URL_BAR === '0') return 0;
  const shown = env.AWRIT_URL_BAR === 'top' || config.urlBar?.position === 'top';
  return shown ? Math.round(TOP_BAR_HEIGHT * uiZoom(env)) : 0;
}

/** Which surface a mouse event at device row `y` belongs to. `barHeight` is in device pixels. */
export function mouseTarget(at: {
  y: number;
  barHeight: number;
  /** The address palette, find bar, help or a permission prompt owns the whole pane. */
  toolbarModal?: boolean;
  popupOpen?: boolean;
  /** A wheel event while only the find bar is open: reading on while searching. */
  wheelToPage?: boolean;
}): 'toolbar' | 'popup' | 'content' {
  if (at.toolbarModal && !at.wheelToPage) return 'toolbar';
  // A popup is drawn inside the page, so the strip stays free: it is the way out of one.
  if (at.y < at.barHeight) return 'toolbar';
  return at.popupOpen ? 'popup' : 'content';
}

const LEAVES_PAGE = new Set(['navigate-back', 'navigate-forward', 'navigate-refresh', 'navigate-to']);

/** Bar actions that leave the page a popup was opened from: the popup goes with it. */
export function dismissesPopup(channel: string): boolean {
  return LEAVES_PAGE.has(channel.replace(/^toolbar:/, ''));
}
