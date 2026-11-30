import type { DebuggerLease } from './browserOwner/debugger';

/**
 * Mouse and wheel input for frames embedded from another site.
 *
 * Such a frame runs in its own process, and an offscreen page does not pass it the events
 * sent to the page: clicks and scrolling over an embedded document did nothing. Here the
 * frame under the pointer is found with the debugger and the event dispatched to the frame's
 * own target. Only frames whose owner element is in the page's process are found; a
 * cross-site frame nested inside another one is not.
 */

type ElectronMouseEvent = {
  type: string;
  x: number;
  y: number;
  button?: string;
  clickCount?: number;
  deltaX?: number;
  deltaY?: number;
  modifiers?: readonly string[];
  [key: string]: unknown;
};
type Page = { getZoomFactor(): number; sendInputEvent(event: any): void };
type Point = { x: number; y: number };

const TYPES: Record<string, string> = {
  mouseDown: 'mousePressed',
  mouseUp: 'mouseReleased',
  mouseMove: 'mouseMoved',
  mouseWheel: 'mouseWheel',
};
const KEYS: Record<string, number> = { alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, shift: 8 };
const BUTTONS: Record<string, number> = { left: 1, right: 2, middle: 4 };
const HELD: Record<string, number> = { leftButtonDown: 1, rightButtonDown: 2, middleButtonDown: 4 };

/** `at`: the pointer in the frame's own CSS pixels. */
export function toCdpMouseEvent(event: ElectronMouseEvent, at: Point): Record<string, unknown> {
  const names = event.modifiers ?? [];
  const sum = (table: Record<string, number>) =>
    names.reduce((bits, name) => bits | (table[name.toLowerCase()] ?? table[name] ?? 0), 0);
  const button = event.type === 'mouseDown' || event.type === 'mouseUp' ? (event.button ?? 'left') : 'none';
  const pressed = event.type === 'mouseDown' ? (BUTTONS[button] ?? 0) : 0;
  return {
    type: TYPES[event.type],
    x: at.x,
    y: at.y,
    button,
    buttons: sum(HELD) | pressed,
    clickCount: event.clickCount ?? 0,
    modifiers: sum(KEYS),
    // Electron counts a wheel turned up as positive; the debugger counts down.
    ...(event.type === 'mouseWheel' ? { deltaX: -(event.deltaX ?? 0), deltaY: -(event.deltaY ?? 0) } : {}),
  };
}

/** How long a "which frame is under this point" answer stands: the page may scroll under a still pointer. */
const ANSWER_MS = 150;

export function createFrameInput(lease: DebuggerLease, page: Page) {
  /** Debugger session of each cross-site frame, by its target (= frame) id. */
  const sessions = new Map<string, string>();
  /** Session by the frame's owner element; emptied whenever the set of frames changes. */
  let owners: Map<number, string> | undefined;
  let last: { x: number; y: number; at: number; hit?: { session: string; origin: Point } } | undefined;
  let queue: Promise<void> = Promise.resolve();
  /** True while nothing is queued: an event may then go straight to the page. */
  let settled = false;

  lease.onMessage('Target.attachedToTarget', (params: any) => {
    if (params.targetInfo?.type !== 'iframe') return;
    sessions.set(params.targetInfo.targetId, params.sessionId);
    owners = last = undefined;
  });
  lease.onMessage('Target.detachedFromTarget', (params: any) => {
    for (const [target, session] of sessions) if (session === params.sessionId) sessions.delete(target);
    owners = last = undefined;
  });
  queue = queue
    .then(() => lease.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }))
    .then(() => {}, () => {})
    .then(() => {
      settled = true;
    });

  async function frameAt(x: number, y: number) {
    const now = Date.now();
    if (last && last.x === x && last.y === y && now - last.at < ANSWER_MS) return last.hit;
    const { backendNodeId } = (await lease.sendCommand('DOM.getNodeForLocation', { x, y })) as { backendNodeId: number };
    if (!owners) {
      owners = new Map();
      for (const [target, session] of sessions) {
        const owner = await lease.sendCommand('DOM.getFrameOwner', { frameId: target }).catch(() => undefined);
        if (owner) owners.set((owner as { backendNodeId: number }).backendNodeId, session);
      }
    }
    const session = owners.get(backendNodeId);
    let hit: { session: string; origin: Point } | undefined;
    if (session) {
      const { model } = (await lease.sendCommand('DOM.getBoxModel', { backendNodeId })) as { model: { content: number[] } };
      hit = { session, origin: { x: model.content[0], y: model.content[1] } };
    }
    last = { x, y, at: now, hit };
    return hit;
  }

  async function deliver(event: ElectronMouseEvent) {
    if (sessions.size > 0 && TYPES[event.type]) {
      try {
        // The window's pixels to the layout's: the debugger speaks CSS pixels.
        const zoom = page.getZoomFactor() || 1;
        const [x, y] = [Math.round(event.x / zoom), Math.round(event.y / zoom)];
        const hit = await frameAt(x, y);
        if (hit) {
          const at = { x: x - hit.origin.x, y: y - hit.origin.y };
          await lease.sendCommand('Input.dispatchMouseEvent', toCdpMouseEvent(event, at), hit.session);
          return;
        }
      } catch {
        // The frame went, or the debugger did: the page gets the event as before.
        owners = last = undefined;
      }
    }
    page.sendInputEvent(event);
  }

  return {
    /** Sends a mouse event to the frame under it, or to the page. Events keep their order. */
    send(event: ElectronMouseEvent): void {
      // No cross-site frame, nothing waiting: the page gets it at once, as it always did.
      if (sessions.size === 0 && settled) return page.sendInputEvent(event);
      settled = false;
      const mine = (queue = queue.then(() => deliver(event)).catch(() => {}));
      void mine.then(() => {
        if (queue === mine) settled = true;
      });
    },
    idle: () => queue,
  };
}
