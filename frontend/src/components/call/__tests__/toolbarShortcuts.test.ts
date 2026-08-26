// frontend/src/components/call/__tests__/toolbarShortcuts.test.ts
//
// The precedence rules are the whole point of this module: ⌘I must NOT
// steal italic from a writer, ⌘C must stay Copy, and ⌘⇧I has to work even
// with the caret in a document. Testing the matcher directly keeps those
// four facts pinned without a full render.

import { describe, it, expect, afterEach } from 'vitest';
import { matchToolbarShortcut, isTextEntryTarget } from '../toolbarShortcuts';

const made: HTMLElement[] = [];
afterEach(() => {
  for (const el of made) el.remove();
  made.length = 0;
});

function mount<T extends HTMLElement>(el: T): T {
  document.body.appendChild(el);
  made.push(el);
  return el;
}

function key(
  init: Partial<KeyboardEventInit> & { code: string },
  target?: EventTarget,
): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { metaKey: true, ...init });
  if (target) Object.defineProperty(e, 'target', { value: target });
  return e;
}

describe('matchToolbarShortcut', () => {
  it('plain ⌘I transcribes when focus is not in a text surface', () => {
    expect(matchToolbarShortcut(key({ code: 'KeyI', key: 'i' }, mount(document.createElement('div')))))
      .toBe('transcribe');
  });

  it('plain ⌘I yields to italic inside an editor, an input and a textarea', () => {
    const pm = mount(document.createElement('div'));
    pm.className = 'ProseMirror';
    const caret = document.createElement('span');
    pm.appendChild(caret);

    for (const target of [caret, mount(document.createElement('input')), mount(document.createElement('textarea'))]) {
      expect(matchToolbarShortcut(key({ code: 'KeyI', key: 'i' }, target))).toBeNull();
    }
  });

  it('⌘⇧I transcribes even with the caret in an editor', () => {
    const pm = mount(document.createElement('div'));
    pm.className = 'ProseMirror';
    expect(matchToolbarShortcut(key({ code: 'KeyI', key: 'I', shiftKey: true }, pm)))
      .toBe('transcribe');
  });

  it('⌘⇧C opens the call picker but bare ⌘C is left alone for Copy', () => {
    const el = mount(document.createElement('div'));
    expect(matchToolbarShortcut(key({ code: 'KeyC', key: 'C', shiftKey: true }, el))).toBe('call');
    expect(matchToolbarShortcut(key({ code: 'KeyC', key: 'c' }, el))).toBeNull();
  });

  it('ignores auto-repeat, unmodified keys and Alt combinations', () => {
    const el = mount(document.createElement('div'));
    expect(matchToolbarShortcut(key({ code: 'KeyI', key: 'i', repeat: true }, el))).toBeNull();
    expect(matchToolbarShortcut(key({ code: 'KeyI', key: 'i', metaKey: false }, el))).toBeNull();
    expect(matchToolbarShortcut(key({ code: 'KeyI', key: 'i', altKey: true }, el))).toBeNull();
  });

  it('Ctrl stands in for Cmd off macOS', () => {
    const el = mount(document.createElement('div'));
    expect(matchToolbarShortcut(key({ code: 'KeyC', key: 'C', metaKey: false, ctrlKey: true, shiftKey: true }, el)))
      .toBe('call');
  });
});

describe('isTextEntryTarget', () => {
  it('recognises contenteditable ancestors, not just the element itself', () => {
    const host = mount(document.createElement('div'));
    host.setAttribute('contenteditable', 'true');
    const inner = document.createElement('em');
    host.appendChild(inner);
    expect(isTextEntryTarget(inner)).toBe(true);
    expect(isTextEntryTarget(mount(document.createElement('div')))).toBe(false);
    expect(isTextEntryTarget(null)).toBe(false);
  });
});
