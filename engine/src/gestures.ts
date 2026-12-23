/**
 * Gesture suppression for the isolated player.
 *
 * The signature feature: a friend sends you a reel in a DM. You can watch THAT
 * video. You cannot scroll to the next one. That is the difference between a
 * 30-second check-in and a 30-minute spiral.
 *
 * Every advance path must be made inert, not just vertical touch:
 *   - touch swipe          - wheel / trackpad
 *   - arrow keys, space, PageDown/PageUp, j/k
 *   - CSS scroll-snap paging
 *   - autoplay-next timers and <link rel=prefetch> of the next item
 *
 * On an advance attempt we REDIRECT BACK to the thread rather than silently
 * eating the gesture. A dead gesture reads as a broken app; a redirect reads as
 * intentional.
 */

export interface IsolateOptions {
  onAdvance: () => void;
  /** px of movement before a touch counts as an advance attempt */
  threshold?: number;
}

const ADVANCE_KEYS = new Set([
  'ArrowDown',
  'ArrowUp',
  'PageDown',
  'PageUp',
  'j',
  'k',
]);

let teardown: Array<() => void> = [];
let active = false;

function stop(e: Event): void {
  e.preventDefault();
  e.stopPropagation();
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  const htmlEl = el as HTMLElement;
  if (htmlEl.isContentEditable) return true;
  if (el.getAttribute('contenteditable') === '' || el.getAttribute('contenteditable') === 'true') {
    return true;
  }
  return Boolean(el.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));
}

function isInsideDialog(el: Element | null): boolean {
  return Boolean(el?.closest?.('[role="dialog"], [aria-modal="true"]'));
}

function isInsideScrollableContainer(el: Element | null): boolean {
  let cur: Element | null = el;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const htmlEl = cur as HTMLElement;
    if (htmlEl.scrollHeight > htmlEl.clientHeight + 4 && typeof getComputedStyle === 'function') {
      const oy = getComputedStyle(cur).overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * True when a touch begins on a dedicated interactive control (mute/unmute button,
 * scrubber, form field, dialog, or nested scrollable comments sheet) rather than
 * on the full-screen video swipe surface.
 */
function isInteractiveControlTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Node).nodeType !== 'number') return false;
  const el =
    (target as Node).nodeType === 1
      ? (target as Element)
      : (target as Node).parentElement;
  if (!el) return false;

  if (isEditableElement(el) || isInsideDialog(el)) return true;

  // Dedicated native controls and sliders (e.g. mute button, seek bar)
  if (el.closest?.('button, [role="slider"], input, textarea, select, audio')) {
    return true;
  }

  // Compact ARIA buttons (speaker/mute icon, like, share, close) — distinguish from
  // Instagram's full-bleed <div role="button"> wrapper over the entire Reel video.
  const roleButton = el.closest?.('[role="button"]');
  if (roleButton) {
    const rect = roleButton.getBoundingClientRect?.();
    const vh = typeof window !== 'undefined' ? window.innerHeight || 0 : 0;
    if (rect && rect.height > 0 && (vh === 0 || rect.height < vh * 0.5)) {
      return true;
    }
  }

  // Nested scrollable containers such as comments drawers or long captions
  if (isInsideScrollableContainer(el)) return true;

  return false;
}

export function isIsolationActive(): boolean {
  return active;
}

export function enableIsolation(opts: IsolateOptions): void {
  if (active) return;
  active = true;
  const threshold = opts.threshold ?? 48;
  let startX = 0;
  let startY = 0;
  let fired = false;
  let ignored = false;

  const fire = () => {
    if (fired) return;
    fired = true;
    // Debounce: one advance attempt should produce one navigation, not twenty.
    setTimeout(() => {
      fired = false;
    }, 800);
    opts.onAdvance();
  };

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length > 1 || isInteractiveControlTarget(e.target)) {
      ignored = true;
      return;
    }
    ignored = false;
    startX = e.touches[0]?.clientX ?? 0;
    startY = e.touches[0]?.clientY ?? 0;
    fired = false;
  };
  const onTouchMove = (e: TouchEvent) => {
    if (ignored || e.touches.length > 1) return;
    const x = e.touches[0]?.clientX ?? 0;
    const y = e.touches[0]?.clientY ?? 0;
    const dx = Math.abs(x - startX);
    const dy = startY - y; // positive when swiping up

    // Horizontal gestures (swipe-back navigation, scrubbers): do not intercept
    if (dx > Math.abs(dy)) return;

    // Swiping up advances to the next reel/short -> intercept and fire onAdvance
    if (dy > threshold) {
      stop(e);
      fire();
    }
    // Downward pulls are left alone so native pull-to-refresh and scrolling back up work naturally.
  };
  const onWheel = (e: WheelEvent) => {
    if (isInteractiveControlTarget(e.target)) return;
    if (e.deltaY > 4) {
      stop(e);
      fire();
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (!ADVANCE_KEYS.has(e.key)) return;
    const target = (e.target ?? document.activeElement) as Element | null;
    if (isEditableElement(target) || isInsideDialog(target)) return;
    const tag = target?.tagName?.toUpperCase();
    if (tag === 'VIDEO' || tag === 'AUDIO' || tag === 'BUTTON') return;
    stop(e);
    fire();
  };

  const add = <K extends keyof DocumentEventMap>(
    type: K,
    fn: (e: DocumentEventMap[K]) => void,
    passive = false,
  ) => {
    const wrapped = fn as EventListener;
    document.addEventListener(type, wrapped, { capture: true, passive });
    teardown.push(() => document.removeEventListener(type, wrapped, { capture: true }));
  };

  // touchstart never calls preventDefault — keep it passive so WebKit's native tap
  // and video control handling is never blocked or delayed.
  add('touchstart', onTouchStart, true);
  add('touchmove', onTouchMove, false);
  add('wheel', onWheel, false);
  add('keydown', onKey, false);

  // Reset residual scroll offset so pull-to-refresh at the top stays enabled.
  const scrollTop = window.scrollY || document.documentElement?.scrollTop || 0;
  if (scrollTop > 0 && typeof window.scrollTo === 'function') {
    window.scrollTo(0, 0);
  }

  // Install scroll-snap suppression and prefetch stripping once documentElement exists
  // (at documentStart, document.documentElement is null on a direct navigation).
  const installDomIsolation = () => {
    if (!active || !document.documentElement) return;

    // Kill scroll-snap paging without clipping video controls at the bottom of the viewport
    // (html/body overflow:hidden clips the mute/unmute icon on Reels inside WebViews with toolbars).
    const style = document.createElement('style');
    style.setAttribute('data-noscroll', 'isolation');
    style.textContent = `
      html, body { overscroll-behavior-y: auto !important; }
      * { scroll-snap-type: none !important; }
    `;
    document.documentElement.appendChild(style);
    teardown.push(() => style.remove());

    // Drop prefetch/preload hints for the next item immediately and on <head> insertions
    // without polling on a timer.
    const killPrefetch = () => {
      document
        .querySelectorAll('link[rel="prefetch"],link[rel="preload"][as="video"],link[rel="next"]')
        .forEach((n) => n.remove());
    };
    killPrefetch();
    if (typeof MutationObserver === 'function') {
      const headTarget = document.head ?? document.documentElement;
      if (headTarget) {
        const prefetchObserver = new MutationObserver((records) => {
          for (const r of records) {
            for (const node of r.addedNodes) {
              if (node.nodeType === 1 && (node as Element).tagName.toUpperCase() === 'LINK') {
                const el = node as Element;
                const rel = el.getAttribute('rel');
                if (
                  rel === 'prefetch' ||
                  rel === 'next' ||
                  (rel === 'preload' && el.getAttribute('as') === 'video')
                ) {
                  el.remove();
                }
              }
            }
          }
        });
        prefetchObserver.observe(headTarget, { childList: true });
        teardown.push(() => prefetchObserver.disconnect());
      }
    }
  };

  if (document.documentElement) {
    installDomIsolation();
  } else if (typeof MutationObserver === 'function') {
    const bootObserver = new MutationObserver(() => {
      if (!document.documentElement) return;
      bootObserver.disconnect();
      installDomIsolation();
    });
    bootObserver.observe(document, { childList: true, subtree: true });
    teardown.push(() => bootObserver.disconnect());
  }
}

export function disableIsolation(): void {
  if (!active) return;
  active = false;
  for (const fn of teardown) {
    try {
      fn();
    } catch {
      /* teardown must always complete */
    }
  }
  teardown = [];
}
