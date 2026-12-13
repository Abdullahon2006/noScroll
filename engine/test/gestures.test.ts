/**
 * Gesture isolation tests: swipe-up advances, downward pull at the top stays
 * unblocked for native pull-to-refresh.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { disableIsolation, enableIsolation } from '../src/gestures.js';

function dispatchTouch(type: 'touchstart' | 'touchmove', clientX: number, clientY: number): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    touches: Array<{ clientX: number; clientY: number }>;
  };
  ev.touches = [{ clientX, clientY }];
  document.dispatchEvent(ev);
  return ev;
}

afterEach(() => {
  disableIsolation();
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
});
