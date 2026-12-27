import {
  BridgeError,
  ok,
  type Envelope,
  type MethodData,
  type MethodInput,
} from '@electron-agent-bridge/core';

import { menuEntries, usableItem, type MenuLike } from './menu.js';
import type { WindowLike, WindowsLike } from './windows.js';

/** A menu the app pops up (`Menu` in Electron). */
export interface PopupMenuLike extends MenuLike {
  closePopup(window?: unknown): void;
  once(event: 'menu-will-close', listener: () => void): unknown;
}

type Popup = (this: PopupMenuLike, options?: { window?: WindowLike }) => unknown;

interface OpenMenu {
  readonly menu: PopupMenuLike;
  readonly window: WindowLike | undefined;
}

/**
 * Context menus (FR9, 1.3): wraps `Menu.prototype.popup` and delegates, so the app's menus show as
 * before, and remembers the one open until it closes. The agent reads its items and clicks one; the
 * bridge closes the native popup first, then runs the item's click as Electron would.
 */
export class ContextMenus {
  readonly #prototype: Record<string, unknown>;
  readonly #windows: WindowsLike;
  #open: OpenMenu | undefined;
  #original: Popup | undefined;
  #wrapper: Popup | undefined;

  constructor(prototype: object, windows: WindowsLike) {
    this.#prototype = prototype as Record<string, unknown>;
    this.#windows = windows;
  }

  start(): void {
    const original = this.#prototype['popup'];
    if (typeof original !== 'function' || this.#wrapper !== undefined) return;
    // Shadowed in the closure: the wrapper must see this instance, not the menu it is called on.
    const remember = (menu: PopupMenuLike, window: WindowLike | undefined): void => {
      this.#remember(menu, window);
    };
    const popup = original as Popup;
    const wrapper: Popup = function (this: PopupMenuLike, options) {
      try {
        remember(this, options?.window);
      } catch {
        // Never break the app's menu over bookkeeping.
      }
      return popup.call(this, options);
    };
    this.#original = popup;
    this.#wrapper = wrapper;
    this.#prototype['popup'] = wrapper;
  }

  stop(): void {
    if (this.#wrapper !== undefined && this.#prototype['popup'] === this.#wrapper) {
      this.#prototype['popup'] = this.#original;
    }
    this.#wrapper = undefined;
    this.#original = undefined;
    this.#open = undefined;
  }

  read(): Envelope<MethodData<'menu.read'>> {
    const open = this.#open;
    if (open === undefined) return ok({ menu: 'context', open: false, items: [], truncated: false });
    return ok({ menu: 'context', open: true, ...menuEntries(open.menu) });
  }

  click(input: MethodInput<'menu.click'>): Envelope<MethodData<'menu.click'>> {
    const open = this.#open;
    if (open === undefined) {
      throw new BridgeError('NOT_FOUND', 'no context menu is open', {
        hint: 'Open it first: right-click the element with act (click with button "right").',
      });
    }
    const item = usableItem(open.menu, input);
    const window = open.window ?? this.#windows.getFocusedWindow() ?? this.#windows.getAllWindows()[0];
    // As for a user: the menu closes, then the item runs.
    this.#open = undefined;
    try {
      open.menu.closePopup(window);
    } catch {
      // Already closed.
    }
    item.click({ triggeredByAccelerator: false }, window, window?.webContents);
    return ok({ label: item.label });
  }

  #remember(menu: PopupMenuLike, window: WindowLike | undefined): void {
    const open: OpenMenu = { menu, window };
    this.#open = open;
    menu.once('menu-will-close', () => {
      if (this.#open === open) this.#open = undefined;
    });
  }
}
