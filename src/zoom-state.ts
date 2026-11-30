import fs from 'node:fs';
import path from 'node:path';
import { getAppDataPath } from './paths';
import { console_ } from './console';

type ZoomState = Record<string, number>;

const zoomMap = new Map<string, number>();

type Env = Record<string, string | undefined>;

/** A zoom from the environment: between 0.5 and 3, anything else is 1. */
function zoomSetting(raw: string | undefined): number {
  const zoom = Number.parseFloat(raw ?? '');
  return zoom >= 0.5 && zoom <= 3 ? zoom : 1;
}

/** `AWRIT_DEFAULT_ZOOM`: the zoom of a site that has none saved, for eyes that want bigger text. */
export const defaultZoom = (env: Env = process.env) => zoomSetting(env.AWRIT_DEFAULT_ZOOM);

/** `AWRIT_UI_ZOOM`: the zoom of awrit's own interface (the top bar, the address palette). */
export const uiZoom = (env: Env = process.env) => zoomSetting(env.AWRIT_UI_ZOOM);

const getZoomStateFile = () => path.join(getAppDataPath(), 'zoom-state.json');

/**
 * Returns the cached zoom factor for an origin, or `defaultZoom()`.
 * Falls back to reading the JSON file directly so the cache doesn't need
 * to be populated at startup — config.js writes directly to the file.
 */
export function getZoomFactor(origin: string): number {
  const cached = zoomMap.get(origin);
  if (cached !== undefined) return cached;
  // Fallback: read directly from JSON file if cache miss
  try {
    const data = fs.readFileSync(getZoomStateFile(), 'utf-8');
    const state: ZoomState = JSON.parse(data);
    return state[origin] ?? defaultZoom();
  } catch {
    return defaultZoom();
  }
}

/**
 * Updates the in-memory zoom factor for an origin.
 */
export function setZoomFactor(origin: string, factor: number): void {
  zoomMap.set(origin, factor);
}

/**
 * Persists changed origins to disk, keeping origins saved earlier (or written
 * by config.js) that this session never touched.
 * Errors are swallowed to avoid crashing the app on write failure.
 */
export async function saveZoomState(): Promise<void> {
  try {
    let saved: ZoomState = {};
    try {
      saved = JSON.parse(await fs.promises.readFile(getZoomStateFile(), 'utf-8'));
    } catch {
      // Missing or unreadable file: start from this session's values.
    }
    const state: ZoomState = { ...saved, ...Object.fromEntries(zoomMap) };
    await fs.promises.writeFile(getZoomStateFile(), JSON.stringify(state, null, 2), 'utf-8');
  } catch (err) {
    console_.error('[zoom-state] failed to save:', err);
  }
}
