import { expect, test } from 'bun:test';
import { createFrameInput, toCdpMouseEvent } from './frameInput';

test('an Electron mouse event becomes the debugger form, relative to the frame', () => {
  expect(
    toCdpMouseEvent({ type: 'mouseDown', x: 0, y: 0, button: 'left', clickCount: 2, modifiers: ['shift', 'meta'] }, { x: 30, y: 40 }),
  ).toEqual({ type: 'mousePressed', x: 30, y: 40, button: 'left', buttons: 1, clickCount: 2, modifiers: 12 });
  expect(toCdpMouseEvent({ type: 'mouseMove', x: 0, y: 0, modifiers: ['leftButtonDown'] }, { x: 1, y: 2 })).toEqual({
    type: 'mouseMoved', x: 1, y: 2, button: 'none', buttons: 1, clickCount: 0, modifiers: 0,
  });
});

test('a wheel event keeps its distance: Electron counts up as positive, the debugger down', () => {
  expect(toCdpMouseEvent({ type: 'mouseWheel', x: 0, y: 0, deltaX: 5, deltaY: -120, modifiers: [] }, { x: 9, y: 9 })).toEqual({
    type: 'mouseWheel', x: 9, y: 9, button: 'none', buttons: 0, clickCount: 0, modifiers: 0, deltaX: -5, deltaY: 120,
  });
});

/** A page whose node 7 is the owner of the cross-site frame "F", drawn at (100,200) 600x300. */
function fakeLease(log: string[]) {
  const listeners = new Map<string, (params: any) => void>();
  return {
    listeners,
    lease: {
      onMessage: (method: string, listener: (params: any) => void) => { listeners.set(method, listener); return () => {}; },
      release: () => {},
      sendCommand: async (method: string, params: any = {}, sessionId?: string) => {
        if (method === 'DOM.getNodeForLocation')
          return { backendNodeId: params.x >= 100 && params.x < 700 && params.y >= 200 && params.y < 500 ? 7 : 1 };
        if (method === 'DOM.getFrameOwner') return { backendNodeId: 7 };
        if (method === 'DOM.getBoxModel') return { model: { content: [100, 200, 700, 200, 700, 500, 100, 500] } };
        if (method === 'Input.dispatchMouseEvent') log.push(`frame ${sessionId} ${params.type} ${params.x},${params.y}`);
        return {};
      },
    },
  };
}

test('events over a cross-site frame go to the frame, the rest to the page, in order', async () => {
  const log: string[] = [];
  const { lease, listeners } = fakeLease(log);
  const page = { getZoomFactor: () => 2, sendInputEvent: (e: any) => log.push(`page ${e.type} ${e.x},${e.y}`) };
  const input = createFrameInput(lease as any, page as any);
  listeners.get('Target.attachedToTarget')?.({ sessionId: 'S', targetInfo: { targetId: 'F', type: 'iframe' } });
  // Positions arrive in the window's pixels; the debugger and the page's layout use CSS pixels.
  input.send({ type: 'mouseMove', x: 20, y: 20, modifiers: [] });
  input.send({ type: 'mouseWheel', x: 400, y: 600, deltaX: 0, deltaY: -50, modifiers: [] });
  input.send({ type: 'mouseDown', x: 400, y: 600, button: 'left', clickCount: 1, modifiers: [] });
  await input.idle();
  expect(log).toEqual(['page mouseMove 20,20', 'frame S mouseWheel 100,100', 'frame S mousePressed 100,100']);
});

test('with no frame attached nothing is asked of the debugger', async () => {
  const log: string[] = [];
  const { lease } = fakeLease(log);
  const asked: string[] = [];
  const send = lease.sendCommand;
  lease.sendCommand = async (method: string, ...rest: any[]) => { asked.push(method); return (send as any)(method, ...rest); };
  const page = { getZoomFactor: () => 1, sendInputEvent: (e: any) => log.push(`page ${e.type}`) };
  const input = createFrameInput(lease as any, page as any);
  await input.idle();
  asked.length = 0;
  input.send({ type: 'mouseMove', x: 400, y: 300, modifiers: [] });
  await input.idle();
  expect(log).toEqual(['page mouseMove']);
  expect(asked).toEqual([]);
});

test('a frame that has gone is forgotten', async () => {
  const log: string[] = [];
  const { lease, listeners } = fakeLease(log);
  const page = { getZoomFactor: () => 1, sendInputEvent: (e: any) => log.push(`page ${e.type}`) };
  const input = createFrameInput(lease as any, page as any);
  listeners.get('Target.attachedToTarget')?.({ sessionId: 'S', targetInfo: { targetId: 'F', type: 'iframe' } });
  listeners.get('Target.detachedFromTarget')?.({ sessionId: 'S' });
  input.send({ type: 'mouseDown', x: 400, y: 300, button: 'left', clickCount: 1, modifiers: [] });
  await input.idle();
  expect(log).toEqual(['page mouseDown']);
});
