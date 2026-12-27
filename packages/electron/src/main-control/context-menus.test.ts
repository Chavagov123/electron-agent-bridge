import { EventEmitter } from 'node:events';

import { describe, expect, it } from 'vitest';

import { ContextMenus, type PopupMenuLike } from './context-menus.js';
import { menuEntries, type MenuItemLike } from './menu.js';
import type { WindowLike, WindowsLike } from './windows.js';

function item(label: string, extra: Partial<MenuItemLike> = {}): MenuItemLike & { clicks: unknown[][] } {
  const clicks: unknown[][] = [];
  return {
    label,
    enabled: true,
    visible: true,
    type: 'normal',
    clicks,
    click: (...args: unknown[]) => clicks.push(args),
    ...extra,
  };
}

/** A stand-in for Electron's `Menu`, whose `popup` lives on the prototype. */
class FakeMenu extends EventEmitter implements PopupMenuLike {
  static shown: FakeMenu[] = [];
  closed = 0;
  options: unknown;

  constructor(readonly items: MenuItemLike[]) {
    super();
  }

  getMenuItemById(): null {
    return null;
  }

  popup(options?: { window?: unknown }): void {
    this.options = options;
    FakeMenu.shown.push(this);
  }

  closePopup(): void {
    this.closed++;
    this.emit('menu-will-close');
  }
}

const window = { id: 1, webContents: { id: 7 } } as unknown as WindowLike;
const windows: WindowsLike = {
  getAllWindows: () => [window],
  fromId: () => window,
  getFocusedWindow: () => window,
};

describe('ContextMenus', () => {
  it('lets popups show as before, remembers the open one, and clicks an item after closing it', () => {
    const contextMenus = new ContextMenus(FakeMenu.prototype, windows);
    const copy = item('Copy');
    const paid = item('Mark paid');
    const menu = new FakeMenu([
      copy,
      item('', { type: 'separator' }),
      item('Status', { type: 'submenu', submenu: { items: [paid], getMenuItemById: () => null } }),
    ]);
    contextMenus.start();
    try {
      expect(contextMenus.read().data).toEqual({ menu: 'context', open: false, items: [], truncated: false });
      expect(() => contextMenus.click({ path: ['Copy'] })).toThrow(
        expect.objectContaining({ code: 'NOT_FOUND' }),
      );
      menu.popup({ window });
      expect(FakeMenu.shown).toContain(menu);
      expect(menu.options).toEqual({ window });
      expect(contextMenus.read().data.items.map((entry) => entry.path)).toEqual([
        ['Copy'],
        ['Status'],
        ['Status', 'Mark paid'],
      ]);
      expect(contextMenus.click({ path: ['status', 'Mark paid'] }).data).toEqual({ label: 'Mark paid' });
      expect(menu.closed).toBe(1);
      expect(paid.clicks).toEqual([[{ triggeredByAccelerator: false }, window, window.webContents]]);
      expect(contextMenus.read().data.open).toBe(false);

      // Closed by the user: forgotten.
      menu.popup();
      menu.emit('menu-will-close');
      expect(contextMenus.read().data.open).toBe(false);
    } finally {
      contextMenus.stop();
    }
    expect(Object.hasOwn(FakeMenu.prototype, 'popup')).toBe(true);
    const before = FakeMenu.shown.length;
    menu.popup();
    expect(FakeMenu.shown).toHaveLength(before + 1);
    expect(contextMenus.read().data.open).toBe(false);
  });

  it('puts popup back on stop only if nobody replaced it since', () => {
    const proto = { popup: () => 'original' };
    const contextMenus = new ContextMenus(proto, windows);
    contextMenus.start();
    // Wrapped, and still delegating (bookkeeping that fails does not break the call).
    expect(Object.hasOwn(proto.popup, 'prototype')).toBe(true);
    expect(proto.popup()).toBe('original');
    contextMenus.stop();
    expect(proto.popup()).toBe('original');
    contextMenus.start();
    const other = (): string => 'other';
    proto.popup = other;
    contextMenus.stop();
    expect(proto.popup).toBe(other);
  });
});

describe('menuEntries', () => {
  it('lists items depth first with ids, state and accelerators, without separators', () => {
    const menu = {
      items: [
        item('&File', {
          type: 'submenu',
          submenu: {
            items: [
              item('Open…', { id: 'file.open', accelerator: 'CmdOrCtrl+O' }),
              item('', { type: 'separator' }),
              item('Autosave', { type: 'checkbox', checked: true }),
              item('Export', { enabled: false, id: '' }),
            ],
            getMenuItemById: () => null,
          },
        }),
      ],
      getMenuItemById: () => null,
    };
    expect(menuEntries(menu)).toEqual({
      truncated: false,
      items: [
        { path: ['&File'], type: 'submenu', enabled: true, visible: true },
        {
          path: ['&File', 'Open…'],
          id: 'file.open',
          type: 'normal',
          enabled: true,
          visible: true,
          accelerator: 'CmdOrCtrl+O',
        },
        { path: ['&File', 'Autosave'], type: 'checkbox', enabled: true, visible: true, checked: true },
        { path: ['&File', 'Export'], type: 'normal', enabled: false, visible: true },
      ],
    });
  });
});
