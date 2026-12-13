/**
 * Route interception for single-page apps.
 *
 * Instagram and YouTube are SPAs. Clicking a post changes the URL via
 * history.pushState with NO HTTP navigation, which means the native layer's
 * WKNavigationDelegate.decidePolicyFor / WebViewClient.shouldOverrideUrlLoading
 * never fires. Native URL interception alone therefore cannot see most navigation
 * inside these apps — this shim is what makes route rules work at all.
 */

export type RouteListener = (path: string) => void;

const listeners = new Set<RouteListener>();
let installed = false;
let lastPath = '';
let pollTimer: ReturnType<typeof setInterval> | null = null;
let origPush: History['pushState'] | null = null;
let origReplace: History['replaceState'] | null = null;

function currentPath(): string {
  return location.pathname + location.search;
}

function emit(): void {
  const p = currentPath();
  if (p === lastPath) return;
  lastPath = p;
  for (const fn of listeners) {
    try {
      fn(p);
    } catch {
      /* one bad listener must not stop the others */
    }
  }
}

function startPolling(): void {
  if (pollTimer !== null || (typeof document !== 'undefined' && document.hidden)) return;
  // Belt and braces: some frameworks mutate history via internal paths we
  // haven't patched. A cheap poll catches those without a MutationObserver,
  // paused while backgrounded to save battery.
  pollTimer = setInterval(emit, 400);
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function onVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.hidden) {
    stopPolling();
  } else if (installed) {
    emit();
    startPolling();
  }
}

export function onRouteChange(fn: RouteListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function installRouteHooks(): void {
  if (installed) return;
  installed = true;
  lastPath = currentPath();

  origPush = history.pushState;
  origReplace = history.replaceState;

  history.pushState = function (this: History, ...args: Parameters<History['pushState']>) {
    const r = origPush!.apply(this, args);
    emit();
    return r;
  };

  history.replaceState = function (this: History, ...args: Parameters<History['replaceState']>) {
    const r = origReplace!.apply(this, args);
    emit();
    return r;
  };

  addEventListener('popstate', emit);
  addEventListener('hashchange', emit);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  startPolling();
}

export function uninstallRouteHooks(): void {
  if (!installed) return;
  installed = false;
  stopPolling();
  if (origPush) {
    history.pushState = origPush;
    origPush = null;
  }
  if (origReplace) {
    history.replaceState = origReplace;
    origReplace = null;
  }
  removeEventListener('popstate', emit);
  removeEventListener('hashchange', emit);
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  listeners.clear();
}

/** Compile a bundle's string patterns once. */
export function compile(patterns: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const p of patterns) {
    try {
      out.push(new RegExp(p, 'i'));
    } catch {
      /* skip malformed pattern rather than breaking the whole bundle */
    }
  }
  return out;
}

export function matchesAny(path: string, res: RegExp[]): boolean {
  return res.some((r) => r.test(path));
}

/**
 * Apply a rewrite: an address that matches `pattern` changes to `replacement`
 * (capture groups as $1, $2...). No shipped rule uses it now: the Shorts tab of
 * m.youtube.com opens /shorts/ with no video id, so YouTube uses a route block.
 */
export function rewrite(path: string, pattern: string, replacement: string): string | null {
  let re: RegExp;
  try {
    re = new RegExp(pattern, 'i');
  } catch {
    return null;
  }
  if (!re.test(path)) return null;
  const next = path.replace(re, replacement);
  return next === path ? null : next;
}
