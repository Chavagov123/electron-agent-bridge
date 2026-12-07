import { observable, runInAction } from 'mobx7';
import { describe, expect, it } from 'vitest';

import { StateRegistry, type StateReadResult } from './registry.js';

// MobX stores are recognised by an internal marker of the library: every major apps use must keep it
// (one file per major: two copies of MobX refuse to run in one module graph).
describe('MobX 7', () => {
  it('is detected as a MobX store and read as it changes', () => {
    const todos = observable({ items: [{ id: 1, title: 'Write docs', done: false }] });
    const registry = new StateRegistry();
    registry.register('todos', todos);
    expect(registry.list()).toEqual([{ name: 'todos', kind: 'mobx' }]);
    runInAction(() => {
      const first = todos.items[0];
      if (first) first.done = true;
    });
    const result = registry.read({ store: 'todos', path: 'items[0]' }) as StateReadResult;
    expect(result.value).toEqual({ id: 1, title: 'Write docs', done: true });
  });
});
