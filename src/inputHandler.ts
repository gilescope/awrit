import { createFrameInput } from './frameInput';
import { keyTrace } from './keyTrace';
import { type PixelWheel, parsePixelWheel } from './pixelWheel';
import { newSwipe, swipeSettings, swipeStep, swipeVertical } from './swipe';
import { mouseTarget } from './topBar';
import type { TermEvent } from 'awrit-native-rs';
import { options } from './args';
import { readLeaderKey } from './designKey';
import { createKeyBindingHandler, startsBinding } from './keybindings';
import { focusedView, managedViews, type WindowView } from './windows';
import { debuggerManager } from './browserOwner/debugger.js';
import { createSyntheticInputGuard } from './syntheticInput';
import { noteUserInput } from './browserOwner/tools/userActivity';

const WHEEL_DELTA = 100;
/** How far a wheel event moved, in device pixels. */
type Distance = { dx: number; dy: number };
/** A notch whose distance arrives in an event of its own: it counts towards a swipe only. */
const NO_DISTANCE: Distance = { dx: 0, dy: 0 };
type MouseKind = NonNullable<TermEvent['mouseEvent']>['kind'];
// SGR wheel reports are discrete ticks, even when they originate from a touchpad.
const ADB_WHEEL_DELTA = 24;
const NAVIGATION_COOLDOWN = 500;

export function createInputHandler(
  selectView: () => WindowView | null = () => focusedView.current,
  selectViews: () => WindowView[] = () => managedViews,
  overlay?: boolean,
  syntheticInput = createSyntheticInputGuard(),
) {
  const keyBindings = createKeyBindingHandler();
  const handleKeyBinding = keyBindings.handleEvent;
  // The phone page reads the leader from settings on each load; read it per key so a change in setup applies without a restart.
  const isAndroidLeaderKey = (keyEvent: NonNullable<TermEvent['keyEvent']>) => startsBinding(keyEvent, readLeaderKey());
  const swipe = newSwipe();
  const swipeConfig = swipeSettings();
  let lastNavigationTime = 0;

  let lastSentX = -1;
  let lastSentY = -1;
  let lastSentView: any = null;
  let lastSentMods = '';

  // Multi-click tracking
  const DOUBLE_CLICK_TIMEOUT = 500;
  const DOUBLE_CLICK_DISTANCE = 5; // Pixels
  let lastClickTime = 0;
  let lastClickX = -1;
  let lastClickY = -1;
  let lastClickButton: string | undefined;
  let lastClickTarget: any = null;
  let currentClickCount = 0;
  let activeMouseButton: string | undefined;

  let dismissOverlayHandler = () => {};
  function setDismissOverlayHandler(fn: () => void) {
    dismissOverlayHandler = fn;
  }
  let escapeDownActive = false;

  const mouseEventTypes = ['mouseDown', 'mouseUp', 'mouseMove'] as const;

  /**
   * Maps terminal modifier names to Electron-compatible names
   */
  function normalizeModifiers(modifiers: string[]): any[] {
    return (modifiers || []).map((m) => {
      const lower = m.toLowerCase();
      if (lower === 'ctrl') return 'control';
      if (lower === 'meta') return 'meta'; // 'command' or 'cmd' also works
      return lower;
    });
  }

  function isSimpleMouseEvent(kind: unknown): kind is (typeof mouseEventTypes)[number] {
    return mouseEventTypes.includes(kind as (typeof mouseEventTypes)[number]);
  }

  // Mouse input for the page goes through the frame router, which hands an event over a
  // cross-site frame to that frame: the page alone would swallow it.
  const frameInputs = new WeakMap<object, ReturnType<typeof createFrameInput> | null>();
  function sendMouse(view: WindowView, contents: Electron.WebContents, event: any): void {
    if (contents !== view.content.webContents || view.adbMode) return contents.sendInputEvent(event);
    let input = frameInputs.get(contents);
    if (input === undefined) {
      try {
        input = createFrameInput(debuggerManager.acquire(contents), contents);
      } catch {
        input = null; // no debugger to be had: the page gets everything, as before
      }
      frameInputs.set(contents, input);
    }
    if (input) input.send(event);
    else contents.sendInputEvent(event);
  }

  let lastUnlockTime = 0;
  function runDragCommand(
    webContents: Electron.WebContents,
    params: Record<string, unknown>,
  ): Promise<void> {
    try {
      const lease = debuggerManager.acquire(webContents);
      return lease
        .sendCommand('Input.dispatchDragEvent', params)
        .then(() => {})
        .catch(() => {})
        .finally(() => lease.release());
    } catch {
      return Promise.resolve();
    }
  }

  function ensureInputUnlocked(webContents: any) {
    const now = Date.now();
    if (now - lastUnlockTime < 2000) return;
    lastUnlockTime = now;

    try {
      const lease = debuggerManager.acquire(webContents);
      void Promise.all([
        lease.sendCommand('Input.setIgnoreInputEvents', { ignore: false }).catch(() => {}),
        lease
          .sendCommand('Emulation.setEmitTouchEventsForMouse', {
            enabled: false,
            configuration: 'mobile',
          })
          .catch(() => {}),
        lease.sendCommand('Debugger.resume').catch(() => {}),
      ]).finally(() => lease.release());
    } catch {
      // Input recovery is best effort; the next input event can retry.
    }
  }

  /**
   * Trackpad movement as a distance, which a page scrolls by exactly. The notches riding
   * along only count towards a swipe: sent to the page they would start an eased scroll
   * that fights the distances for its whole animation. A phone takes the notches instead.
   */
  function handlePixelWheel(wheel: PixelWheel): boolean {
    const at = { x: wheel.x, y: wheel.y, modifiers: [] };
    const send = (kind: MouseKind, distance?: Distance) =>
      handleInput({ eventType: 'mouse', mouseEvent: { kind, ...at } }, distance);
    const sideways = wheel.ticksX > 0 ? 'scrollLeft' : 'scrollRight';
    const vertical = wheel.dy > 0 ? 'scrollUp' : 'scrollDown';
    let handled = false;
    if (selectView()?.adbMode) {
      const notchY = wheel.ticksY > 0 ? 'scrollUp' : 'scrollDown';
      for (let i = 0; i < Math.abs(wheel.ticksX); i++) handled = send(sideways) || handled;
      for (let i = 0; i < Math.abs(wheel.ticksY); i++) handled = send(notchY) || handled;
      return handled;
    }
    for (let i = 0; i < Math.abs(wheel.ticksX); i++) handled = send(sideways, NO_DISTANCE) || handled;
    if (wheel.dx !== 0 || wheel.dy !== 0) {
      const across = Math.abs(wheel.dx) > Math.abs(wheel.dy);
      const kind = across ? (wheel.dx > 0 ? 'scrollLeft' : 'scrollRight') : vertical;
      handled = send(kind, { dx: wheel.dx, dy: wheel.dy }) || handled;
    }
    return handled;
  }

  /** `distance`: how far a wheel event moved, when the terminal reported one. */
  function handleInput(evt: TermEvent, distance?: Distance): boolean {
    if (evt.eventType === 'escape') {
      const wheel = parsePixelWheel(evt.escape);
      return wheel ? handlePixelWheel(wheel) : false;
    }
    const kind = evt.mouseEvent?.kind;
    if (
      (evt.eventType === 'key' && evt.keyEvent?.down) ||
      kind === 'mouseDown' ||
      kind === 'scrollUp' ||
      kind === 'scrollDown'
    ) {
      noteUserInput();
    }
    let view = selectView();
    if (!view || view.destroyed) {
      view = selectViews().find((candidate) => !candidate.destroyed) ?? null;
    }
    if (!view) {
      return handleKeyBinding(evt);
    }

    const isToolbarActive =
      view.omniboxVisible || view.keyHelpVisible || view.findVisible || view.designMode || view.permissionPending;

    switch (evt.eventType) {
      case 'key': {
        const adbInput = !!view.adbMode && !isToolbarActive;
        const keyCode = evt.keyEvent?.code.toLowerCase();
        const mods = normalizeModifiers(evt.keyEvent?.modifiers || []).filter((m) =>
          ['control', 'alt', 'shift', 'meta'].includes(m),
        );

        // Overlay dismissal & nested UI Escape handling
        if (
          (overlay ?? Boolean(options.overlay)) &&
          keyCode === 'escape' &&
          !view.permissionPending
        ) {
          if (!evt.keyEvent?.down) {
            escapeDownActive = false;
            return true;
          }

          if (mods.length === 0) {
            if (escapeDownActive) {
              // Auto-repeat in the same physical press: suppress
              return true;
            }
            escapeDownActive = true;

            // 1. Host toolbar UI takes priority (Omnibox, KeyHelp, Find, Design)
            if (view.designMode) {
              view.toggleDesignMode();
              return true;
            }
            if (view.omniboxVisible && view.siteInfoOpen) {
              view.toolbar.webContents.send('toolbar:close-site-info');
              return true;
            }
            if (view.omniboxVisible) {
              view.toggleOmnibox();
              return true;
            }
            if (view.findVisible) {
              view.toggleFind();
              return true;
            }
            if (view.keyHelpVisible) {
              view.toggleKeyHelp();
              return true;
            }

            // 2. In browser mode, if DOM input is focused, blur it first
            if (!view.adbMode && view.inputFocused) {
              view.content.webContents
                .executeJavaScript(`
              if (document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement) {
                document.activeElement.blur();
              }
            `)
                .catch(() => {});
              view.inputFocused = false;
              return true;
            }

            // 3. In ADB mode, if Android controls are visible, close controls first
            if (view.adbMode && view.adbControlsVisible) {
              view.adbControlsVisible = false;
              view.content.webContents.sendInputEvent({
                type: 'keyDown',
                keyCode: 'Escape',
                modifiers: [],
              });
              return true;
            }

            // 4. Idle overlay: dismiss overlay cleanly without leaking to Android or page
            dismissOverlayHandler();
            return true;
          }
        }
        // Unhandled Ctrl+C falls through to the quit handler in index.ts; the phone stream has nothing to copy.
        if (adbInput && keyCode === 'c' && mods.length === 1 && mods[0] === 'control') {
          return false;
        }
        // Phone typing has no DOM input for Vim bindings to detect; modifier shortcuts still reach Awrit first.
        // Terminal-style Ctrl+Shift+C copies on the phone; Awrit's page copy has no text to copy here.
        const phoneCopy =
          keyCode === 'c' &&
          mods.length === 2 &&
          mods.includes('control') &&
          mods.includes('shift');
        const phoneTyping = adbInput && (phoneCopy || mods.every((m) => m === 'shift'));
        // In designMode, allow Alt+D (or design toggle key) to toggle design mode off
        const isDesignToggle =
          mods.length === 1 &&
          mods[0] === 'alt' &&
          (keyCode === 'd' || evt.keyEvent?.code.toLowerCase() === 'd');
        if (view?.designMode && isDesignToggle && evt.keyEvent?.down) {
          view.toggleDesignMode();
          return true;
        }
        // Keep explicit quit bindings available while the review owns typing.
        if (view.designMode && mods.length === 1 &&
          ((mods[0] === 'control' && (keyCode === 'd' || keyCode === 'q')) ||
            (mods[0] === 'meta' && keyCode === 'q')) && handleKeyBinding(evt, view)) {
          return true;
        }
        // In designMode, other key events belong to the design overlay unless handled by design shortcuts (e.g. Escape)
        const androidLeaderPressed =
          adbInput && evt.keyEvent !== undefined && isAndroidLeaderKey(evt.keyEvent);
        if (
          !view?.designMode &&
          !(view.keyHelpVisible && mods.length === 0) &&
          // A pop-up takes the keys, and whether a field is focused is known only for the
          // page under it: there, a letter is a letter. Modifier shortcuts still apply.
          !(view.popup && mods.every((m) => m === 'shift')) &&
          !view.permissionPending &&
          !phoneTyping &&
          !androidLeaderPressed &&
          handleKeyBinding(evt, view)
        ) {
          if (keyTrace.enabled && evt.keyEvent)
            keyTrace.record(evt.keyEvent, 'binding', { inputFocused: !!view.inputFocused, pageFocused: view.content.webContents.isFocused?.() !== false });
          return true;
        }

        const webContents = isToolbarActive
          ? view.toolbar.webContents
          : (view.popup?.window.webContents ?? view.focusedContent);

        ensureInputUnlocked(webContents);

        // OPTIMIZED FOCUS: Only focus if not already focused
        // A popup is a real (invisible) window: focusing it would activate this app and take
        // the keyboard and mouse from the terminal. Its page has emulated focus instead.
        // The view's own record is not enough: every tab of an owner shares Chromium's one
        // focus, so another tab's page may hold it now. Letters went missing from fast
        // typing before this check and not after; an offscreen page reports no focus even
        // while it takes keys, so in practice this asks on every key.
        if (keyTrace.enabled && evt.keyEvent)
          keyTrace.record(evt.keyEvent, isToolbarActive ? 'toolbar' : 'page', { inputFocused: !!view.inputFocused, pageFocused: webContents.isFocused?.() !== false });
        const lostFocus = view.focusedContent !== webContents || webContents.isFocused?.() === false;
        if (lostFocus && webContents !== view.popup?.window.webContents) {
          webContents.focus();
          view.focusedContent = webContents;
        }

        const keyEvent = evt.keyEvent;
        if (!keyEvent) return false;
        const { code, modifiers, down, isCharEvent } = keyEvent;
        const electronMods = normalizeModifiers(modifiers);

        if (down) {
          // keyDown event
          syntheticInput.run(webContents, () => webContents.sendInputEvent({
            type: 'keyDown',
            keyCode: code,
            modifiers: electronMods,
          }));

          // char event for printable characters
          if (isCharEvent) {
            syntheticInput.run(webContents, () => webContents.sendInputEvent({
              type: 'char',
              keyCode: code,
              modifiers: electronMods,
            }));
          }
        } else {
          // keyUp event
          syntheticInput.run(webContents, () => webContents.sendInputEvent({
            type: 'keyUp',
            keyCode: code,
            modifiers: electronMods,
          }));
        }
        return adbInput;
      }

      case 'resize': {
        for (const v of selectViews()) {
          v.relayout();
        }
        return true;
      }

      case 'paste': {
        if (evt.paste) {
          const webContents = isToolbarActive
            ? view.toolbar.webContents
            : (view.popup?.window.webContents ?? view.content.webContents);
          const { clipboard } = require('electron');
          clipboard.writeText(evt.paste);
          webContents.paste();
        }
        return true;
      }

      case 'focus':
        if (evt.focusGained) {
          view.focusedContent.focus();
        }
        return true;

      case 'mouse': {
        ensureInputUnlocked(view.focusedContent);
        const mouseEvent = evt.mouseEvent;
        if (!mouseEvent) return false;
        const { kind, button, x, y, modifiers } = mouseEvent;
        const electronMods = normalizeModifiers(modifiers);

        if (kind === 'mouseDown') {
          activeMouseButton = button ?? undefined;
        } else if (kind === 'mouseUp') {
          if (button === activeMouseButton || !button) {
            activeMouseButton = undefined;
          }
        }

        const currentDragButton = button ?? activeMouseButton;
        if (kind === 'mouseMove' || kind === 'mouseDown') {
          if (currentDragButton === 'left') electronMods.push('leftButtonDown');
          else if (currentDragButton === 'middle') electronMods.push('middleButtonDown');
          else if (currentDragButton === 'right') electronMods.push('rightButtonDown');
        }

        if (
          (kind === 'mouseUp' || kind === 'mouseDown') &&
          button &&
          ['fourth', 'fifth'].includes(button ?? '')
        ) {
          return handleKeyBinding(evt, view);
        }

        const rawX = x ?? 0;
        const rawY = y ?? 0;

        const { toolbarNode, contentNode, layoutContainer } = view;
        const dpr = layoutContainer.devicePixelRatio;

        // The find bar keeps the keyboard, but the page under it still scrolls.
        const wheelToPage =
          kind.startsWith('scroll') &&
          view.findVisible &&
          !(view.omniboxVisible || view.keyHelpVisible || view.designMode || view.permissionPending);
        // The top bar's strip takes the mouse there without taking the keyboard from the page.
        const target = mouseTarget({
          y: rawY,
          barHeight: (view.topBarHeight ?? 0) * dpr,
          toolbarModal: isToolbarActive,
          popupOpen: !!view.popup,
          wheelToPage,
        });
        const targetWindow =
          target === 'toolbar' ? view.toolbar : target === 'popup' && view.popup ? view.popup.window : view.content;
        const targetContents = targetWindow.webContents;

        // OPTIMIZED FOCUS: Only focus if not already focused. Never a popup (see the key path),
        // nor the top bar's strip, which must leave the keyboard with the page.
        if (
          view.focusedContent !== targetContents &&
          (target === 'content' || isToolbarActive) &&
          !wheelToPage
        ) {
          targetContents.focus();
          view.focusedContent = targetContents;
        }

        const targetNode =
          target === 'toolbar' ? toolbarNode : target === 'popup' && view.popup ? view.popup.node : contentNode;
        const adjustedX = Math.floor((rawX - targetNode.deviceLayout.x) / dpr);
        const adjustedY = Math.floor((rawY - targetNode.deviceLayout.y) / dpr);

        if (kind === 'mouseDown') {
          const now = Date.now();
          const dist = Math.sqrt((adjustedX - lastClickX) ** 2 + (adjustedY - lastClickY) ** 2);

          if (
            now - lastClickTime < DOUBLE_CLICK_TIMEOUT &&
            dist < DOUBLE_CLICK_DISTANCE &&
            button === lastClickButton &&
            targetContents === lastClickTarget
          ) {
            currentClickCount++;
          } else {
            currentClickCount = 1;
          }

          lastClickTime = now;
          lastClickX = adjustedX;
          lastClickY = adjustedY;
          lastClickButton = button ?? undefined;
          lastClickTarget = targetContents;
        }

        if (kind === 'mouseMove') {
          const mods = electronMods.join(',');
          if (
            view === lastSentView &&
            adjustedX === lastSentX &&
            adjustedY === lastSentY &&
            mods === lastSentMods
          ) {
            return true;
          }
          lastSentX = adjustedX;
          lastSentY = adjustedY;
          lastSentView = view;
          lastSentMods = mods;
        }

        // When an overlay (omnibox/find/help) is open, scroll the toolbar's
        // dropdown via IPC. A synthetic mouseWheel sendInputEvent does not
        // reliably scroll an offscreen webview, so we scroll the container
        // programmatically in the toolbar. (Vertical wheel only; horizontal
        // wheel still drives page navigation below.)
        if (view.omniboxVisible && !view.permissionPending && (kind === 'scrollUp' || kind === 'scrollDown')) {
          const direction = kind === 'scrollDown' ? 1 : -1;
          const pixels = distance ? Math.abs(distance.dy) / dpr : WHEEL_DELTA;
          view.toolbar.webContents.send('toolbar:scroll-suggestions', direction * pixels);
          return true;
        }

        const scrolls = kind === 'scrollUp' || kind === 'scrollDown' || kind === 'scrollLeft' || kind === 'scrollRight';
        if (scrolls && distance && distance !== NO_DISTANCE) {
          // The distance as it is: Chromium eases a notch over several frames, and easing
          // a distance that already follows the fingers (and the system's slow-down after
          // them) would only blur it.
          if (kind === 'scrollUp' || kind === 'scrollDown') swipeVertical(swipe);
          const [deltaX, deltaY] = [distance.dx / dpr, distance.dy / dpr];
          sendMouse(view, targetContents, {
            type: 'mouseWheel',
            wheelTicksX: deltaX / WHEEL_DELTA,
            wheelTicksY: deltaY / WHEEL_DELTA,
            deltaX,
            deltaY,
            modifiers: electronMods,
            x: adjustedX,
            y: adjustedY,
            accelerationRatioX: 1,
            accelerationRatioY: 1,
            hasPreciseScrollingDeltas: true,
            canScroll: true,
          });
          return true;
        }

        if (kind === 'scrollUp' || kind === 'scrollDown') {
          swipeVertical(swipe);
          const sign = kind === 'scrollUp' ? 1 : -1;
          const deltaY = sign * (view.adbMode ? ADB_WHEEL_DELTA : WHEEL_DELTA);
          sendMouse(view, targetContents, {
            type: 'mouseWheel',
            wheelTicksY: sign,
            wheelTicksX: 0,
            deltaX: 0,
            deltaY,
            modifiers: electronMods,
            x: adjustedX,
            y: adjustedY,
            accelerationRatioY: 0.5,
            hasPreciseScrollingDeltas: false,
            canScroll: true,
          });
          return true;
        }

        if (kind === 'scrollLeft' || kind === 'scrollRight') {
          const now = Date.now();
          const direction = kind === 'scrollLeft' ? -1 : 1;
          // Electron's wheel deltaX is the opposite sign of the terminal's left/right,
          // as with deltaY above: a wheel-left must scroll content right.
          const wheelDirection = -direction;

          const swiped = !view.adbMode && swipeStep(swipe, direction, now, swipeConfig);

          if (swiped && !isToolbarActive && now - lastNavigationTime > NAVIGATION_COOLDOWN) {
            if (direction === -1) {
              view.back();
            } else {
              view.forward();
            }
            lastNavigationTime = now;
          }
          if (distance === NO_DISTANCE) return true;

          sendMouse(view, targetContents, {
            type: 'mouseWheel',
            wheelTicksY: 0,
            wheelTicksX: wheelDirection,
            deltaX: wheelDirection * (view.adbMode ? ADB_WHEEL_DELTA : WHEEL_DELTA),
            deltaY: 0,
            modifiers: electronMods,
            x: adjustedX,
            y: adjustedY,
            accelerationRatioX: 0.5,
            hasPreciseScrollingDeltas: false,
            canScroll: true,
          });
          return true;
        }

        if (!isSimpleMouseEvent(kind)) {
          return false;
        }
        if (!button && kind !== 'mouseMove') {
          return false;
        }

        const electronButton =
          currentDragButton === 'fourth' ||
          currentDragButton === 'fifth' ||
          currentDragButton == null
            ? undefined
            : (currentDragButton as 'left' | 'right' | 'middle');

        // @ts-expect-error
        targetContents.lastMousePos = { x: adjustedX, y: adjustedY };

        // @ts-expect-error
        const currentDragData = targetContents.currentDragData;
        if (currentDragData) {
          if (kind === 'mouseMove' && !activeMouseButton) {
            // Ghost drag caused by dragIntercepted firing after mouseUp
            // @ts-expect-error
            targetContents.currentDragData = null;
          } else if (kind === 'mouseMove') {
            const zoom = targetContents.getZoomFactor();
            void runDragCommand(targetContents, {
              type: 'dragOver',
              x: adjustedX / zoom,
              y: adjustedY / zoom,
              data: currentDragData,
            });
            return true;
          } else if (kind === 'mouseUp') {
            const zoom = targetContents.getZoomFactor();
            void runDragCommand(targetContents, {
              type: 'drop',
              x: adjustedX / zoom,
              y: adjustedY / zoom,
              data: currentDragData,
            });
            // @ts-expect-error
            targetContents.currentDragData = null;
            return true;
          }
        }

        sendMouse(view, targetContents, {
          type: kind,
          x: adjustedX,
          y: adjustedY,
          button: electronButton,
          modifiers: electronMods,
          clickCount: kind === 'mouseMove' ? 0 : currentClickCount,
        });

        if (kind === 'mouseDown' && button === 'left') {
          if (targetContents === view.content.webContents) {
            view.toolbar.blurWebView();
            view.content.focusOnWebView();
          } else {
            view.content.blurWebView();
            view.toolbar.focusOnWebView();
          }
        }
        return true;
      }
    }
    return false;
  }

  return {
    handleInput,
    setDismissOverlayHandler,
    dispose: keyBindings.dispose,
  };
}
const defaultInputHandler = createInputHandler();
export const setDismissOverlayHandler = defaultInputHandler.setDismissOverlayHandler;
export function handleInput(event: TermEvent): boolean {
  if (!focusedView.current || focusedView.current.destroyed) {
    focusedView.current = managedViews.find((view) => !view.destroyed) ?? null;
  }
  return defaultInputHandler.handleInput(event);
}
