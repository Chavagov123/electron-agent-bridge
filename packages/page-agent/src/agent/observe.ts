import type { Locator, WaitCondition } from '@electron-agent-bridge/core';

import { accessibleName } from './accname.js';
import { isDisabled } from './actionability.js';
import { resolveInDom, type FindContext } from './find.js';
import { clip } from './dom.js';
import type { RefTable } from './refs.js';
import { isHidden, roleOf } from './semantics.js';

/** What the page shows in live regions and dialogs right now (for "what did this action cause"). */
export interface LiveState {
  /** Live-region text by ref (status, alert, log, aria-live, output). */
  readonly regions: Readonly<Record<string, string>>;
  /** Visible dialogs as `role "name"`. */
  readonly dialogs: readonly string[];
}

const LIVE = '[role=status],[role=alert],[role=log],[aria-live]:not([aria-live=off]),output';
const DIALOGS = '[role=dialog],[role=alertdialog],dialog[open]';

export function liveState(doc: Document, refs: RefTable): LiveState {
  const regions: Record<string, string> = {};
  for (const el of Array.from(doc.querySelectorAll(LIVE))) {
    if (isHidden(el)) continue;
    const text = clip(el.textContent, 200);
    if (text !== '') regions[`e${refs.refOf(el)}`] = text;
  }
  const dialogs = Array.from(doc.querySelectorAll(DIALOGS))
    .filter((el) => !isHidden(el))
    .map((el) => {
      const role = roleOf(el) ?? 'dialog';
      return `${role} ${JSON.stringify(accessibleName(el, role))}`;
    });
  return { regions, dialogs };
}

/**
 * Style changes an element may make before it counts as animating: script-driven animations (a toast's
 * progress bar, a carousel) rewrite one element's `style` every frame, so the page is never quiet.
 */
const ANIMATING_AFTER = 3;

/**
 * Resolves once the DOM has been quiet for `idleMs` (no mutations), or after `capMs` at the latest.
 * Returns the time waited. Lets the page react to an action before its effects are reported.
 *
 * An element whose `style` keeps changing is animating from script: after its first few changes (which
 * still count, so a dialog shown with `style` is waited for), its further `style` changes do not, unless
 * they show or hide it: display, visibility or opacity (a popup fading in or out), or whether it has a
 * size and is in the viewport (a panel growing from no height). A dialog or fixed-position element (a
 * drawer or sheet sliding in) counts while its box still moves or resizes.
 */
export function quiet(win: Window, idleMs: number, capMs: number): Promise<number> {
  const started = win.performance.now();
  let last = started;
  const styleChanges = new WeakMap<Node, number>();
  const shown = new WeakMap<Node, string>();
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes' && record.attributeName === 'style') {
        const count = (styleChanges.get(record.target) ?? 0) + 1;
        styleChanges.set(record.target, count);
        // Read from the rendered element, not by parsing the attribute: no element is written to, which a
        // strict Content-Security-Policy could refuse.
        // Only from the last change that counts anyway: reading layout on every change costs a reflow.
        if (count >= ANIMATING_AFTER) {
          const now = shownState(win, record.target as Element);
          const before = shown.get(record.target);
          shown.set(record.target, now);
          if (count > ANIMATING_AFTER && before === now) continue;
        }
      }
      last = win.performance.now();
    }
  });
  observer.observe(win.document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
  });
  return new Promise((resolve) => {
    const tick = (): void => {
      const now = win.performance.now();
      if (now - last >= idleMs || now - started >= capMs) {
        observer.disconnect();
        resolve(Math.round(now - started));
        return;
      }
      win.setTimeout(tick, Math.min(idleMs, 25));
    };
    win.setTimeout(tick, Math.min(idleMs, 25));
  });
}

/**
 * What shows or hides an element: display, visibility, opacity, and whether it has a size in view. For a
 * dialog or fixed-position element, also its box, since it is usually moved or sized into view.
 */
function shownState(win: Window, el: Element): string {
  const style = win.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const inView =
    rect.width > 0 &&
    rect.height > 0 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < win.innerWidth &&
    rect.top < win.innerHeight;
  const shown = `${style.display}|${style.visibility}|${style.opacity}|${String(inView)}`;
  if (style.position !== 'fixed' && !el.matches(DIALOGS)) return shown;
  return `${shown}|${String(rect.left)},${String(rect.top)},${String(rect.width)},${String(rect.height)}`;
}

/** Fields whose suggestions (autocomplete, comboboxes) appear only after a debounce. */
const SUGGESTING = '[role="combobox"], [aria-autocomplete], [aria-haspopup="listbox"], input[list]';

/** Whether the focused element (through open shadow roots) is a field that shows suggestions. */
export function showsSuggestions(doc: Document): boolean {
  let focused = doc.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  return focused != null && focused !== doc.body && focused.closest(SUGGESTING) !== null;
}

/** Whether a wait condition holds now, with what was observed (for reasoned timeouts). */
export interface ConditionCheck {
  readonly met: boolean;
  readonly observed: string;
}

export function checkCondition(condition: WaitCondition, doc: Document, find: FindContext): ConditionCheck {
  switch (condition.kind) {
    case 'element':
      return elementState(condition.locator, condition.state ?? 'visible', find);
    case 'text': {
      const where = textShown(doc, condition.text);
      const wanted = condition.present ?? true;
      return {
        met: (where !== undefined) === wanted,
        observed: where === undefined ? 'the text is not shown' : `the text is shown${where}`,
      };
    }
    case 'url':
      return { met: doc.URL.includes(condition.contains), observed: `url is ${doc.URL}` };
    case 'ipc':
    case 'networkIdle':
    case 'state':
      return { met: false, observed: `${condition.kind} is checked outside the page` };
  }
}

/**
 * Where `text` shows: rendered text, else a visible element's name or value as snapshots show it. A
 * `title` counts only for an element without text of its own: otherwise it is a tooltip, not shown.
 */
function textShown(doc: Document, text: string): string | undefined {
  if (doc.body.innerText.includes(text)) return '';
  for (const el of doc.body.querySelectorAll(NAMED)) {
    if (!isHidden(el) && namesOf(el).some((name) => name.includes(text))) return ' as a name or value';
  }
  return undefined;
}

const NAMED = '[aria-label], [title], [alt], [placeholder], input, textarea, select';

function namesOf(el: Element): string[] {
  const shown = ['aria-label', 'alt', 'placeholder'];
  if (el.textContent.trim() === '') shown.push('title');
  const names = shown.map((name) => el.getAttribute(name) ?? '');
  if ('value' in el && typeof el.value === 'string') names.push(el.value);
  return names;
}

function elementState(
  locator: Locator,
  state: 'attached' | 'detached' | 'visible' | 'hidden' | 'enabled',
  find: FindContext,
): ConditionCheck {
  // The whole DOM, hidden elements included: 'attached' and 'detached' are about presence, not visibility.
  const matches = resolveInDom(locator, find);
  if (state === 'detached')
    return { met: matches.length === 0, observed: `${matches.length} matching element(s)` };
  if (matches.length === 0) return { met: state === 'hidden', observed: 'no matching element' };
  const visible = matches.filter((el) => !isHidden(el));
  const enabled = visible.filter((el) => !isDisabled(el));
  const observed = `${matches.length} match(es), ${visible.length} visible, ${enabled.length} enabled`;
  switch (state) {
    case 'attached':
      return { met: true, observed };
    case 'visible':
      return { met: visible.length > 0, observed };
    case 'hidden':
      return { met: visible.length === 0, observed };
    case 'enabled':
      return { met: enabled.length > 0, observed };
  }
}
