/**
 * Gesture isolation tests: swipe-up advances, downward pull at the top stays
 * unblocked for native pull-to-refresh.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { disableIsolation, enableIsolation } from '../src/gestures.js';

function dispatchTouch(
  type: 'touchstart' | 'touchmove',
  clientX: number,
  clientY: number,
  target: EventTarget = document,
): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    touches: Array<{ clientX: number; clientY: number }>;
  };
  ev.touches = [{ clientX, clientY }];
  target.dispatchEvent(ev);
  return ev;
}

afterEach(() => {
  disableIsolation();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('isolated gesture handling', () => {
  it('allows downward pull at the top without preventing default or firing onAdvance', () => {
    const onAdvance = vi.fn();
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true, writable: true });
    document.documentElement.scrollTop = 0;

    enableIsolation({ onAdvance, threshold: 24 });

    dispatchTouch('touchstart', 100, 120);
    const move = dispatchTouch('touchmove', 100, 220);

    expect(move.defaultPrevented).toBe(false);
    expect(onAdvance).not.toHaveBeenCalled();
  });

  it('resets residual scroll offset on isolation start so pull-to-refresh stays unblocked', () => {
    const onAdvance = vi.fn();
    let scrollY = 120;
    Object.defineProperty(window, 'scrollY', {
      get: () => scrollY,
      configurable: true,
    });
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation((_x, y) => {
      if (typeof y === 'number') scrollY = y;
    });

    enableIsolation({ onAdvance, threshold: 24 });

    expect(scrollToSpy).toHaveBeenCalledWith(0, 0);

    dispatchTouch('touchstart', 100, 120);
    const move = dispatchTouch('touchmove', 100, 220);

    expect(move.defaultPrevented).toBe(false);
    expect(onAdvance).not.toHaveBeenCalled();
  });

  it('intercepts upward swipe past threshold and calls onAdvance', () => {
    const onAdvance = vi.fn();
    enableIsolation({ onAdvance, threshold: 24 });

    dispatchTouch('touchstart', 100, 300);
    const move = dispatchTouch('touchmove', 100, 200);

    expect(move.defaultPrevented).toBe(true);
    expect(onAdvance).toHaveBeenCalledTimes(1);
  });

  it('strips dynamically inserted prefetch links via MutationObserver', async () => {
    const onAdvance = vi.fn();
    enableIsolation({ onAdvance, threshold: 24 });

    const link = document.createElement('link');
    link.setAttribute('rel', 'prefetch');
    link.setAttribute('href', '/reel/next-video');
    document.head.appendChild(link);

    await new Promise((r) => setTimeout(r, 0));
    expect(document.head.querySelector('link[rel="prefetch"]')).toBeNull();
  });

  it('does not clip html/body overflow so video mute controls stay reachable', () => {
    const onAdvance = vi.fn();
    enableIsolation({ onAdvance, threshold: 24 });

    const style = document.querySelector('style[data-noscroll="isolation"]');
    expect(style).not.toBeNull();
    expect(style!.textContent).toContain('scroll-snap-type: none !important');
    expect(style!.textContent).not.toContain('overflow: hidden');
  });

  it('allows interacting with mute/unmute buttons and dialogs without firing onAdvance', () => {
    const onAdvance = vi.fn();
    document.body.innerHTML = `
      <button id="mute-btn" aria-label="Toggle audio">Unmute</button>
      <div role="dialog"><div id="comment-list">Comments</div></div>
    `;
    enableIsolation({ onAdvance, threshold: 24 });

    const muteBtn = document.getElementById('mute-btn')!;
    dispatchTouch('touchstart', 100, 300, muteBtn);
    const btnMove = dispatchTouch('touchmove', 100, 200, muteBtn);
    expect(btnMove.defaultPrevented).toBe(false);
    expect(onAdvance).not.toHaveBeenCalled();

    const comments = document.getElementById('comment-list')!;
    dispatchTouch('touchstart', 100, 300, comments);
    const dlgMove = dispatchTouch('touchmove', 100, 200, comments);
    expect(dlgMove.defaultPrevented).toBe(false);
    expect(onAdvance).not.toHaveBeenCalled();
  });

  it('does not hijack Spacebar or keys inside inputs/video elements', () => {
    const onAdvance = vi.fn();
    document.body.innerHTML = `<input id="comment-input" type="text" /><video id="reel-vid"></video>`;
    enableIsolation({ onAdvance, threshold: 24 });

    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    document.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(false);
    expect(onAdvance).not.toHaveBeenCalled();

    const input = document.getElementById('comment-input')!;
    const jInInput = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true });
    input.dispatchEvent(jInInput);
    expect(jInInput.defaultPrevented).toBe(false);
    expect(onAdvance).not.toHaveBeenCalled();

    const arrowOnDoc = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    document.body.dispatchEvent(arrowOnDoc);
    expect(arrowOnDoc.defaultPrevented).toBe(true);
    expect(onAdvance).toHaveBeenCalledTimes(1);
  });
});
