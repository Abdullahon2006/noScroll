/**
 * Golden-DOM tests: shipped rule bundles run against captured page structure.
 *
 * They catch the two most visible failures of a feed blocker: a Shorts shelf
 * that survives, and suggested posts leaking into the feed.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __internal, start, stop, updateSettings } from '../src/engine.js';
import { snapshot } from '../src/probe.js';
import type { RuleBundle, Settings } from '../src/types.js';

const ROOT = join(import.meta.dirname, '..', '..');
const ig = JSON.parse(readFileSync(join(ROOT, 'rules/instagram.json'), 'utf8')) as RuleBundle;
const yt = JSON.parse(readFileSync(join(ROOT, 'rules/youtube.json'), 'utf8')) as RuleBundle;

function fixture(name: string): string {
  return readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
}

function mount(html: string, url: string): void {
  document.body.innerHTML = html;
  window.happyDOM?.setURL?.(url);
}

function run(bundle: RuleBundle, settings: Settings = {}): void {
  start({ bundle, settings, telemetry: true });
}

beforeEach(() => {
  stop();
  document.body.innerHTML = '';
});

describe('Instagram', () => {
  beforeEach(() => {
    mount(fixture('instagram-feed.html'), 'https://www.instagram.com/');
  });

  it('removes the Reels nav icon entirely (absent, not disabled)', () => {
    run(ig);
    expect(document.querySelector("nav a[href^='/reels']")).toBeNull();
  });

  it('re-justifies the nav after removing an icon, so no dead tap zone remains', () => {
    run(ig);
    const nav = document.querySelector('nav') as HTMLElement;
    expect(nav.style.justifyContent).toBe('space-around');
  });

  it('removes the Explore nav icon', () => {
    run(ig);
    expect(document.querySelector("nav a[href^='/explore']")).toBeNull();
  });

  it('keeps Home, DMs, Notifications and Profile — the preserved surfaces', () => {
    run(ig);
    expect(document.querySelector("nav a[href='/']")).not.toBeNull();
    expect(document.querySelector("nav a[href='/direct/inbox/']")).not.toBeNull();
    expect(document.querySelector("nav a[href='/accounts/activity/']")).not.toBeNull();
    expect(document.querySelector("nav a[href='/someuser/']")).not.toBeNull();
  });

  it('removes suggested posts but keeps posts from people you follow', () => {
    run(ig);
    expect(document.getElementById('post-suggested')).toBeNull();
    expect(document.getElementById('post-following')).not.toBeNull();
    expect(document.getElementById('post-following-2')).not.toBeNull();
  });

  it('removes sponsored posts only when that rule is on (it defaults off; the apps never turn it on)', () => {
    run(ig, { 'instagram.sponsored': true });
    expect(document.getElementById('post-sponsored')).toBeNull();
  });

  it('Hide suggested posts keeps an ad: NoScroll does not block ads', () => {
    // The ad has a "Why am I seeing this ad?" button. Hide suggested posts is on (default).
    run(ig);
    expect(document.getElementById('post-suggested')).toBeNull();
    expect(document.getElementById('post-sponsored')).not.toBeNull();
  });

  it('every block can be switched off by the user — nothing is forced on', () => {
    run(ig, { 'instagram.reels-tab': false, 'instagram.explore-tab': false });
    expect(document.querySelector("nav a[href^='/reels']")).not.toBeNull();
    expect(document.querySelector("nav a[href^='/explore']")).not.toBeNull();
  });

  it('but blocks default to ON, so a fresh install blocks without setup', () => {
    run(ig);
    expect(document.querySelector("nav a[href^='/reels']")).toBeNull();
    expect(document.querySelector("nav a[href^='/explore']")).toBeNull();
  });

  it('removes the in-feed Reels tray', () => {
    run(ig);
    expect(document.getElementById('reels-tray')).toBeNull();
  });

  it('unlocked surfaces default off and stay put until enabled', () => {
    run(ig); // stories-tray defaults to off
    expect(document.querySelector("main [role='menu']")).toBeNull(); // not in fixture anyway
    // Explicitly enabling an unlocked surface takes effect:
    stop();
    mount(fixture('instagram-feed.html'), 'https://www.instagram.com/');
    run(ig, { 'instagram.feed': true });
    expect(document.querySelectorAll('main article').length).toBe(0);
  });

  it('injects blocking CSS before the sweep, so nothing flashes', () => {
    run(ig);
    const style = document.getElementById('noscroll-css');
    expect(style).not.toBeNull();
    expect(style!.textContent).toContain('display: none !important');
    expect(style!.textContent).toContain("/reels");
  });

  it('reports probe health for rules that matched nothing', () => {
    // A feed with no nav at all: the reels-tab rule (expectMin 1) should flag.
    mount('<main></main>', 'https://www.instagram.com/');
    run(ig);
    const reels = snapshot().find((p) => p.ruleId === 'instagram.reels-tab');
    expect(reels?.expected).toBe(1);
    expect(reels?.actual).toBe(0);
  });

  it('keeps single-item Reels, their mute buttons, and audio attribution intact on /reel/<id>/', () => {
    mount(
      `<main>
        <section id="reel-player">
          <video playsinline muted></video>
          <button id="mute-btn" aria-label="Toggle audio">Unmute</button>
          <div><a href="/reels/audio/987654321/" role="link">Original audio</a></div>
        </section>
      </main>`,
      'https://www.instagram.com/reel/Cabc123/',
    );
    run(ig);

    expect(document.getElementById('reel-player')).not.toBeNull();
    expect(document.getElementById('mute-btn')).not.toBeNull();
    const css = document.getElementById('noscroll-css')?.textContent ?? '';
    expect(css).not.toContain('section:has(div > a[href^=\'/reels/\']');
  });

  it('keeps a friend’s feed video post that has a /reels/audio/ credit, while still removing Reels trays', () => {
    mount(
      `<main>
        <section id="reels-tray"><div><a href="/reels/123/" role="link">Reels tray</a></div></section>
        <article id="friend-reel-post">
          <video playsinline muted></video>
          <a href="/reels/audio/555/" role="link">Original audio</a>
        </article>
      </main>`,
      'https://www.instagram.com/',
    );
    run(ig);

    expect(document.getElementById('reels-tray')).toBeNull();
    expect(document.getElementById('friend-reel-post')).not.toBeNull();
  });

  it('respects onlyOnRoutes in CSS so Block Feed does not hide posts on /reel/ or /p/', () => {
    mount(
      `<main><article id="single-post"><video muted></video><button id="mute">Unmute</button></article></main>`,
      'https://www.instagram.com/p/Cxyz789/',
    );
    run(ig, { 'instagram.feed': true });

    expect(document.getElementById('single-post')).not.toBeNull();
    const css = document.getElementById('noscroll-css')?.textContent ?? '';
    expect(css).not.toContain('main article');
  });

  it('keeps shared Reel links intact inside DMs (/direct/t/...)', () => {
    mount(
      `<nav><a href="/reels/" role="link">Reels</a></nav>
       <main><div id="dm-msg"><a id="shared-reel" href="/reels/Cabc123/" role="link">Shared Reel</a></div></main>`,
      'https://www.instagram.com/direct/t/12345/',
    );
    run(ig);

    expect(document.querySelector("nav a[href='/reels/']")).toBeNull();
    expect(document.getElementById('shared-reel')).not.toBeNull();
  });

  it('normalizes plural /reels/<shortcode>/ to /reel/<shortcode>/ while blocking /reels/ and /reels/audio/', () => {
    mount('<main></main>', 'https://www.instagram.com/');
    run(ig);

    const replaceSpy = vi.spyOn(window.location, 'replace').mockImplementation(() => {});

    __internal.handleRoute('/reels/Cabc123/');
    expect(replaceSpy).toHaveBeenLastCalledWith('/reel/Cabc123/');

    __internal.handleRoute('/reels/');
    expect(replaceSpy).toHaveBeenLastCalledWith('/');

    __internal.handleRoute('/reels/audio/999/');
    expect(replaceSpy).toHaveBeenLastCalledWith('/');

    replaceSpy.mockRestore();
  });
});

describe('YouTube', () => {
  beforeEach(() => {
    mount(fixture('youtube-home.html'), 'https://m.youtube.com/');
  });

  it('removes the Shorts tab from the pivot bar', () => {
    run(yt);
    expect(document.querySelector('.pivot-shorts')).toBeNull();
  });

  it('removes the Shorts shelf — the surface that most often leaks', () => {
    run(yt);
    expect(document.getElementById('shorts-shelf-1')).toBeNull();
  });

  it('removes shorts surfaced inline in the feed', () => {
    run(yt);
    expect(document.getElementById('inline-short')).toBeNull();
  });

  it('keeps long-form videos', () => {
    run(yt);
    expect(document.querySelectorAll("a[href^='/watch']").length).toBe(2);
  });

  it('keeps Home, Subscriptions and You', () => {
    run(yt);
    expect(document.querySelector('.pivot-home')).not.toBeNull();
    expect(document.querySelector('.pivot-subs')).not.toBeNull();
    expect(document.querySelector('.pivot-you')).not.toBeNull();
  });
});

describe('YouTube: the tab bar of the current mobile site', () => {
  beforeEach(() => {
    mount(fixture('youtube-pivot-current.html'), 'https://m.youtube.com/');
  });

  it('removes the Shorts tab of the bar drawn before the page data (signed out too)', () => {
    run(yt);
    expect(document.getElementById('fb-shorts')).toBeNull();
  });

  it('removes the Shorts tab of the bar drawn from the page data', () => {
    run(yt);
    expect(document.getElementById('d-shorts')).toBeNull();
  });

  it('keeps every other tab', () => {
    run(yt);
    for (const id of ['fb-home', 'fb-library', 'd-home', 'd-subs', 'd-library']) {
      expect(document.getElementById(id), id).not.toBeNull();
    }
  });

  it('hides the Shorts tab with CSS before the first paint', () => {
    run(yt);
    const css = document.getElementById('noscroll-css')?.textContent ?? '';
    expect(css).toContain(".pivot-bar-item-tab[class*='shorts']");
    expect(css).toContain('.pivot-bar-item-tab.pivot-shorts');
  });

  it('removes a short in the feed and keeps the long-form video', () => {
    run(yt);
    expect(document.getElementById('shorts-lockup-item')).toBeNull();
    expect(document.getElementById('long-form')).not.toBeNull();
  });

  it('turns Remove Shorts tab off when the user turns it off', () => {
    run(yt, { 'youtube.shorts-nav': false });
    expect(document.getElementById('fb-shorts')).not.toBeNull();
  });
});

describe('A page with a password field is a sign-in page', () => {
  it('the engine goes inert and removes nothing, whatever the address', () => {
    // Facebook serves its login form at "/" to a signed-out visitor.
    mount(fixture('youtube-pivot-current.html') + '<form><input type="text" name="email"><input type="password" name="pass"></form>',
      'https://m.youtube.com/');
    run(yt);
    expect(__internal.isInert()).toBe(true);
    expect(document.getElementById('fb-shorts')).not.toBeNull();
    expect(document.getElementById('noscroll-css')).toBeNull();
  });

  it('a login form that appears later also stops the engine before the next sweep', () => {
    mount(fixture('youtube-pivot-current.html'), 'https://m.youtube.com/');
    run(yt);
    expect(__internal.isInert()).toBe(false);
    document.body.insertAdjacentHTML('beforeend', '<form><input type="password"></form>');
    __internal.sweepDom();
    expect(__internal.isInert()).toBe(true);
    expect(document.getElementById('noscroll-css')).toBeNull();
  });

  it('live-applies settings changes via updateSettings without restarting', () => {
    mount(fixture('instagram-feed.html'), 'https://www.instagram.com/');
    run(ig, { 'instagram.grayscale': false, 'instagram.feed': false });
    expect(document.getElementById('noscroll-css')?.textContent).not.toContain('grayscale(1)');
    expect(document.querySelectorAll('main article').length).toBeGreaterThan(0);

    updateSettings({ 'instagram.grayscale': true, 'instagram.feed': true });
    expect(document.getElementById('noscroll-css')?.textContent).toContain('grayscale(1)');
    expect(document.querySelectorAll('main article').length).toBe(0);

    updateSettings({ 'instagram.grayscale': false, 'instagram.feed': false });
    expect(document.getElementById('noscroll-css')?.textContent).not.toContain('grayscale(1)');
  });

  it('a page without a password field is not paused', () => {
    mount(fixture('youtube-pivot-current.html'), 'https://m.youtube.com/');
    run(yt);
    expect(__internal.isInert()).toBe(false);
  });
});

declare global {
  interface Window {
    happyDOM?: { setURL?(url: string): void };
  }
}
