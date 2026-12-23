/**
 * NoScroll engine — the interpreter for a rule bundle.
 *
 * Runs identically inside WKWebView (iOS) and Android WebView. Injected at
 * documentStart. Everything platform-specific lives in the native shells.
 *
 * Order of operations matters:
 *   1. auth check      — if this is a login/challenge surface, do NOTHING at all
 *   2. CSS first       — hide locked surfaces before first paint (no Reel flash)
 *   3. route rules     — rewrite/block, including SPA pushState navigation
 *   4. DOM sweep       — remove nodes for real
 *   5. observe         — repeat on every mutation, for content with no URL
 */

import { extendAuthAllowList, isAuthSurface, resetAuthAllowList } from './authguard.js';
import { configureBridge, send } from './bridge.js';
import { clearSweeps, registerSweep, startObserver, stopObserver, sweepNow } from './observer.js';
import { configureProbe, flush, record } from './probe.js';
import {
  compile,
  installRouteHooks,
  matchesAny,
  onRouteChange,
  rewrite,
  uninstallRouteHooks,
} from './routes.js';
import { disableIsolation, enableIsolation } from './gestures.js';
import type {
  DomRemoveSurface,
  EngineConfig,
  IsolateSurface,
  RouteAllowOnlySurface,
  RouteBlockSurface,
  RouteRewriteSurface,
  RuleBundle,
  Service,
  Settings,
  StyleSurface,
  Surface,
} from './types.js';

export const ENGINE_VERSION = 1;

const STYLE_ID = 'noscroll-css';

interface CompiledDomRule {
  id: string;
  name: string;
  rule: DomRemoveSurface;
  selectors: string[];
  onlyOnRoutes: RegExp[] | null;
}

interface CompiledBlockRule {
  rule: RouteBlockSurface;
  patterns: RegExp[];
}

interface CompiledAllowOnlyRule {
  rule: RouteAllowOnlySurface;
  allow: RegExp[];
}

interface CompiledIsolateRule {
  rule: IsolateSurface;
  patterns: RegExp[];
}

let cfg: EngineConfig | null = null;
let serviceName = '';
let service: Service | null = null;
let inert = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeRoute: (() => void) | null = null;
let cssBootObserver: MutationObserver | null = null;

let compiledDomRules: CompiledDomRule[] = [];
let compiledRewrites: RouteRewriteSurface[] = [];
let compiledBlocks: CompiledBlockRule[] = [];
let compiledAllowOnly: CompiledAllowOnlyRule[] = [];
let compiledIsolate: CompiledIsolateRule[] = [];

function clearCompiledRules(): void {
  compiledDomRules = [];
  compiledRewrites = [];
  compiledBlocks = [];
  compiledAllowOnly = [];
  compiledIsolate = [];
}

/**
 * Refine selectors that over-match legitimate single-video / Reel audio links.
 * Every Instagram Reel displays `<a href="/reels/audio/<id>/" role="link">`;
 * without excluding `/reels/audio/`, `reels-tray` matches and deletes the
 * `<section>` / `<article>` holding a Reel's controls or a friend's Reel post.
 */
function normalizeDomSelectors(name: string, selectors: string[]): string[] {
  if (serviceName === 'instagram' && name === 'reels-tray') {
    return selectors.map((sel) =>
      sel.replace(/a\[href\^='\/reels\/'\]/g, "a[href^='/reels/']:not([href^='/reels/audio/'])"),
    );
  }
  return selectors;
}

function rebuildCompiledRules(): void {
  clearCompiledRules();
  if (!service) return;
  for (const [name, s] of Object.entries(service.surfaces)) {
    if (!isEnabled(name, s)) continue;
    switch (s.kind) {
      case 'dom-remove': {
        const rule = s as DomRemoveSurface;
        compiledDomRules.push({
          id: surfaceId(name),
          name,
          rule,
          selectors: normalizeDomSelectors(name, rule.selectors),
          onlyOnRoutes: rule.onlyOnRoutes ? compile(rule.onlyOnRoutes) : null,
        });
        break;
      }
      case 'route-rewrite':
        compiledRewrites.push(s as RouteRewriteSurface);
        break;
      case 'route-block': {
        const rule = s as RouteBlockSurface;
        compiledBlocks.push({ rule, patterns: compile(rule.patterns) });
        break;
      }
      case 'route-allow-only': {
        const rule = s as RouteAllowOnlySurface;
        compiledAllowOnly.push({ rule, allow: compile(rule.allow) });
        break;
      }
      case 'isolate': {
        const rule = s as IsolateSurface;
        compiledIsolate.push({ rule, patterns: compile(rule.patterns) });
        break;
      }
    }
  }
}

function isIsolatedRoute(path: string): boolean {
  return compiledIsolate.some(({ patterns }) => matchesAny(path, patterns));
}

function isDirectMessageRoute(path: string): boolean {
  return serviceName === 'instagram' && /^\/direct(\/|\?|$)/i.test(path);
}

/** Active selectors for a DOM rule on the current route. */
function effectiveDomSelectors(entry: CompiledDomRule, path: string): string[] {
  if (entry.onlyOnRoutes && !matchesAny(path, entry.onlyOnRoutes)) return [];
  if (serviceName === 'instagram') {
    const isolated = isIsolatedRoute(path);
    const inDms = isDirectMessageRoute(path);
    // Feed reels-tray rules must never hide single-item Reels (/reel/<id>/, /p/<id>/) or DMs.
    if (entry.name === 'reels-tray' && (isolated || inDms)) return [];
    // Bare `a[href^='/reels'][role='link']` strips shared Reel cards in DMs and audio links on Reels.
    if (entry.name === 'reels-tab' && (isolated || inDms)) {
      return entry.selectors.filter((sel) => sel.trim() !== "a[href^='/reels'][role='link']");
    }
  }
  return entry.selectors;
}

function matchesService(svc: Service): boolean {
  for (const pattern of svc.match) {
    // "*://*.instagram.com/*" -> hostname test
    const m = /^\*:\/\/(?:\*\.)?([^/]+)\/\*$/.exec(pattern);
    if (!m) continue;
    const host = m[1].toLowerCase();
    const h = location.hostname.toLowerCase();
    if (h === host || h.endsWith('.' + host)) return true;
  }
  return false;
}

function pickService(bundle: RuleBundle): [string, Service] | null {
  for (const [name, svc] of Object.entries(bundle.services)) {
    if (matchesService(svc)) return [name, svc];
  }
  return null;
}

function surfaceId(name: string): string {
  return `${serviceName}.${name}`;
}

/** Locked surfaces ignore user settings entirely — that is what "locked" means. */
function isEnabled(name: string, s: Surface): boolean {
  if (s.locked) return true;
  const explicit = cfg?.settings[surfaceId(name)];
  if (typeof explicit === 'boolean') return explicit;
  return s.defaultEnabled ?? false;
}

/* ------------------------------------------------------------------ CSS */

/**
 * CSS-first. Without this a Reel is painted and then removed, and the flicker is
 * exactly what makes a blocker feel broken. Injected at documentStart, before
 * the app has rendered anything.
 */
function buildCss(path = location.pathname + location.search): string {
  if (!service) return '';
  const chunks: string[] = [];
  for (const entry of compiledDomRules) {
    const selectors = effectiveDomSelectors(entry, path);
    const sel = selectors.join(',\n');
    if (sel.trim()) chunks.push(`${sel} { display: none !important; }`);
  }
  for (const [name, s] of Object.entries(service.surfaces)) {
    if (s.kind === 'style' && isEnabled(name, s)) {
      chunks.push((s as StyleSurface).css);
    }
  }
  return chunks.join('\n');
}

/**
 * At document-start — which is exactly when both shells inject us — `document`
 * has NO documentElement and NO head yet. Both are null. Touching either one
 * throws, and because that happens on the engine's first action, the whole
 * engine dies silently and nothing is ever blocked.
 *
 * This cannot be caught by the golden-DOM tests: a test DOM always has a
 * documentElement. It was found by the live probe against instagram.com, which
 * is the reason that probe exists.
 */
function whenRootExists(fn: () => void): void {
  if (document.documentElement) {
    fn();
    return;
  }
  if (cssBootObserver) return;
  cssBootObserver = new MutationObserver(() => {
    if (!document.documentElement) return;
    cssBootObserver?.disconnect();
    cssBootObserver = null;
    fn();
  });
  cssBootObserver.observe(document, { childList: true, subtree: true });
}

function applyCss(path = location.pathname + location.search): void {
  if (!service || inert) return;
  const host = document.head ?? document.documentElement;
  if (!host) {
    whenRootExists(() => applyCss());
    return;
  }
  const css = buildCss(path);
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = css;
    host.appendChild(el);
    return;
  }
  el.textContent = css;
}

function removeCss(): void {
  cssBootObserver?.disconnect();
  cssBootObserver = null;
  document.getElementById(STYLE_ID)?.remove();
}

/* ------------------------------------------------------------- DOM sweep */

/**
 * Cheap signed-out detection. A login link on the page is the reliable tell on
 * both Instagram and YouTube, and it needs no cookie access (session cookies are
 * httpOnly and invisible to us by design).
 */
function isSignedOut(): boolean {
  const hints = service?.signedOutWhen;
  if (!hints || hints.length === 0) return false;
  for (const sel of hints) {
    try {
      if (document.querySelector(sel)) return true;
    } catch {
      /* a malformed hint must not break probing */
    }
  }
  return false;
}

/**
 * A page with a password field is a sign-in page, whatever its address: Facebook, for one, serves its
 * login form at "/" to a signed-out visitor. The engine goes inert there exactly as on an auth route,
 * and the shell shows its "paused" sign. Only the presence of the field is checked; nothing in it is read.
 */
function hasPasswordField(): boolean {
  try {
    return document.querySelector("input[type='password']") !== null;
  } catch {
    return false;
  }
}

/** Stop everything at once: no CSS, no observer, no isolation. */
function goInert(): void {
  if (inert) return;
  inert = true;
  send({ type: 'auth-surface', active: true });
  removeCss();
  stopObserver();
  disableIsolation();
}

function rejustify(parent: Element | null): void {
  if (!parent) return;
  const style = getComputedStyle(parent);
  if (style.display === 'flex' || style.display === 'inline-flex') {
    (parent as HTMLElement).style.justifyContent = 'space-around';
  }
}

function sweepDom(): void {
  if (!service || inert) return;
  // A login form that appears after the page started (a single-page app, or a server page that
  // renders it late) turns this page into a sign-in page: stop before anything is removed.
  if (hasPasswordField()) {
    goInert();
    return;
  }
  const path = location.pathname + location.search;
  const isolated = isIsolatedRoute(path);
  const parentsToRejustify = new Set<Element>();

  for (const entry of compiledDomRules) {
    const { id, rule } = entry;
    const selectors = effectiveDomSelectors(entry, path);
    if (selectors.length === 0) continue;

    let count = 0;
    for (const sel of selectors) {
      let nodes: NodeListOf<Element>;
      try {
        nodes = document.querySelectorAll(sel);
      } catch {
        // An invalid selector in a bundle must not take down the sweep.
        continue;
      }
      for (const n of nodes) {
        // On a single-video isolated route (/reel/<id>/, /p/<id>/), never remove
        // or hide the video element or its ancestor container.
        if (isolated && (n.tagName.toUpperCase() === 'VIDEO' || n.querySelector('video') !== null)) {
          continue;
        }
        count++;
        const parent = n.parentElement;
        if (rule.suppression === 'hide') {
          const el = n as HTMLElement;
          if (el.dataset.noscrollHidden !== '1') {
            el.dataset.noscrollHidden = '1';
            el.style.setProperty('display', 'none', 'important');
            if (rule.afterRemove === 'rejustify' && parent) parentsToRejustify.add(parent);
          }
        } else {
          n.remove();
          // Removing one nav icon otherwise misaligns the rest and leaves a dead
          // tap zone where the icon used to be.
          if (rule.afterRemove === 'rejustify' && parent) parentsToRejustify.add(parent);
        }
      }
    }
    record(id, rule.probe, count);
    if (count > 0) send({ type: 'blocked', ruleId: id, count });
  }

  for (const parent of parentsToRejustify) {
    rejustify(parent);
  }
}

/* ------------------------------------------------------------- routing */

function handleRoute(path: string): void {
  if (!service) return;

  // Re-check on EVERY route change: an SPA can navigate from a feed into a
  // login challenge without a page load, and the engine must go inert.
  const nowInert = isAuthSurface(location) || hasPasswordField();
  if (nowInert !== inert) {
    inert = nowInert;
    send({ type: 'auth-surface', active: inert });
    if (inert) {
      removeCss();
      stopObserver();
      disableIsolation();
      return;
    }
    applyCss();
    startObserver();
  }
  if (inert) return;

  // 1. rewrites: an address changes to another address
  for (const r of compiledRewrites) {
    const next = rewrite(path, r.pattern, r.replacement);
    if (next) {
      send({ type: 'route', path, blocked: true });
      location.replace(next);
      return;
    }
  }

  // Instagram frequently shares single Reels as plural `/reels/<shortcode>/` (e.g. inside DMs).
  // Normalize single-reel plural URLs to singular `/reel/<shortcode>/` so they open in the
  // isolated player instead of being redirected home by `reels-route`, while keeping `/reels/`,
  // `/reels/audio/...`, and `/reels/video/...` blocked.
  if (serviceName === 'instagram' && compiledIsolate.length > 0) {
    const m = /^\/reels\/([^/?#]+)(.*)$/i.exec(path);
    if (m) {
      const segment = m[1].toLowerCase();
      if (segment !== 'audio' && segment !== 'video') {
        send({ type: 'route', path, blocked: false });
        location.replace(`/reel/${m[1]}${m[2]}`);
        return;
      }
    }
  }

  // 2. hard blocks.
  // Belt and braces: even though the engine is already inert on auth surfaces,
  // re-check the path here so a mistake in a future bundle (an over-broad
  // catch-all like DMs-Only, say) can never redirect a user away from a login
  // or security-challenge page.
  const barePath = path.split('?')[0];
  const routeIsAuth = isAuthSurface({ hostname: location.hostname, pathname: barePath });
  if (!routeIsAuth) {
    for (const { rule: r, patterns } of compiledBlocks) {
      if (matchesAny(path, patterns)) {
        send({ type: 'route', path, blocked: true });
        location.replace(r.redirect);
        return;
      }
    }

    // 3. allow-only ("DMs Only" and friends). The auth check above already
    //    returned, so an auth surface can never reach this loop.
    for (const { rule: r, allow } of compiledAllowOnly) {
      if (!matchesAny(path, allow)) {
        send({ type: 'route', path, blocked: true });
        location.replace(r.redirect);
        return;
      }
    }
  }

  // 4. isolation: one item plays, nothing advances
  let isolate: IsolateSurface | null = null;
  for (const { rule: r, patterns } of compiledIsolate) {
    if (matchesAny(path, patterns)) {
      isolate = r;
      break;
    }
  }
  if (isolate) {
    const target = isolate;
    enableIsolation({
      onAdvance: () => {
        if (target.onAdvance === 'redirect' && target.redirect) location.assign(target.redirect);
        else history.back();
      },
    });
  } else {
    disableIsolation();
  }

  // Refresh route-scoped CSS (onlyOnRoutes / isolated-route exclusions) on every navigation.
  applyCss(path);

  send({ type: 'route', path, blocked: false });
  // Synchronous first pass: CSS has already hidden the locked surfaces, but the
  // nodes must actually come out before the user can interact with them. rAF
  // batching then handles every subsequent mutation.
  sweepDom();
  sweepNow();
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush(isSignedOut());
  }, 2500);
}

/* ---------------------------------------------------------------- start */

export function start(config: EngineConfig): boolean {
  cfg = config;
  resetAuthAllowList();
  configureBridge(config.telemetry);
  configureProbe(config.bundle.version);

  if (config.bundle.minEngine > ENGINE_VERSION) return false;

  const picked = pickService(config.bundle);
  if (!picked) return false;
  [serviceName, service] = picked;

  extendAuthAllowList(service.authAllowList);
  rebuildCompiledRules();

  if (unsubscribeRoute) {
    unsubscribeRoute();
    unsubscribeRoute = null;
  }

  inert = isAuthSurface(location) || hasPasswordField();
  if (inert) {
    // Nothing is injected, nothing is observed, nothing is read. See authguard.ts.
    send({ type: 'auth-surface', active: true });
    installRouteHooks();
    unsubscribeRoute = onRouteChange(handleRoute);
    return true;
  }

  applyCss();
  clearSweeps();
  registerSweep(sweepDom);
  startObserver();
  installRouteHooks();
  unsubscribeRoute = onRouteChange(handleRoute);

  handleRoute(location.pathname + location.search);
  send({ type: 'ready', bundleVersion: config.bundle.version, service: serviceName });
  return true;
}

/** Live-update user settings without tearing down or reloading the WebView. */
export function updateSettings(nextSettings: Settings): void {
  if (!cfg || !service) return;
  cfg = { ...cfg, settings: nextSettings };
  rebuildCompiledRules();
  if (inert) return;
  applyCss();
  handleRoute(location.pathname + location.search);
}

export function stop(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (unsubscribeRoute) {
    unsubscribeRoute();
    unsubscribeRoute = null;
  }
  uninstallRouteHooks();
  stopObserver();
  disableIsolation();
  removeCss();
  clearSweeps();
  clearCompiledRules();
  cfg = null;
  service = null;
  serviceName = '';
  inert = false;
}

/** Test/debug surface. */
export const __internal = { sweepDom, handleRoute, buildCss, isEnabled, isInert: () => inert };
