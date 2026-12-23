import AVFoundation
import Foundation
import SafariServices
import UIKit
import WebKit

/// State and action bridge between the UIKit web view controller and SwiftUI navigation controls.
@MainActor
public final class WebNavigationBridge: ObservableObject {
    @Published public var canGoBack: Bool = false
    @Published public var canGoForward: Bool = false
    @Published public var isLoading: Bool = false
    @Published public var currentURL: URL?

    public var goBackAction: (() -> Void)?
    public var goForwardAction: (() -> Void)?
    public var reloadAction: (() -> Void)?
    public var stopLoadingAction: (() -> Void)?
    public var goHomeAction: (() -> Void)?
    public var scrollToTopAction: (() -> Void)?
    public var navigateAction: ((URL) -> Void)?

    public init() {}

    public func goBack() { goBackAction?() }
    public func goForward() { goForwardAction?() }
    public func reload() { reloadAction?() }
    public func stopLoading() { stopLoadingAction?() }
    public func goHome() { goHomeAction?() }
    public func scrollToTop() { scrollToTopAction?() }
    public func navigate(to url: URL) { navigateAction?(url) }
}

/// Retains live `WrappedWebViewController` instances per service across dismiss/reopen
/// so returning to Instagram or YouTube is instant with scroll position intact.
/// Bounded LRU cache (max 2 live WebViews) prevents unbounded WebKit RAM growth, and
/// automatically evicts offscreen controllers on memory warning or sign-out.
@MainActor
final class WebControllerCache {
    static let shared = WebControllerCache()

    private let maxCachedControllers = 2
    private var controllers: [String: WrappedWebViewController] = [:]
    private var accessOrder: [String] = []
    private var memoryWarningObserver: NSObjectProtocol?

    private init() {
        memoryWarningObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.evictOffscreen()
            }
        }
    }

    func controller(
        for session: WebSession,
        startURL: URL,
        homeURL: URL? = nil,
        dataStore: WKWebsiteDataStore,
        engineSource: String,
        bundleRaw: Data,
        settings: [String: Bool],
        telemetry: Bool,
        accentColor: UIColor,
        navBridge: WebNavigationBridge,
        onBridge: @escaping (BridgeMessage) -> Void
    ) -> WrappedWebViewController {
        if let existing = controllers[session.service],
           existing.parent == nil,
           existing.viewIfLoaded?.window == nil,
           existing.matchesArtifacts(engineSource: engineSource, bundleRaw: bundleRaw) {
            touch(session.service)
            existing.reattach(
                navBridge: navBridge,
                settings: settings,
                accentColor: accentColor,
                onBridge: onBridge
            )
            if WrappedWebViewController.isDeepLinkURL(startURL) {
                existing.navigate(to: startURL)
            }
            return existing
        }

        let fresh = WrappedWebViewController(
            session: session,
            startURL: startURL,
            homeURL: homeURL,
            dataStore: dataStore,
            engineSource: engineSource,
            bundleRaw: bundleRaw,
            settings: settings,
            telemetry: telemetry,
            accentColor: accentColor,
            navBridge: navBridge,
            onBridge: onBridge
        )
        // Only cache when no existing instance is still attached on screen.
        if controllers[session.service] == nil || controllers[session.service]?.viewIfLoaded?.window == nil {
            controllers[session.service]?.teardown()
            controllers[session.service] = fresh
            touch(session.service)
            evictExcessOffscreen()
        }
        return fresh
    }

    func evict(serviceID: String) {
        accessOrder.removeAll { $0 == serviceID }
        guard let existing = controllers.removeValue(forKey: serviceID) else { return }
        existing.teardown()
    }

    private func touch(_ serviceID: String) {
        accessOrder.removeAll { $0 == serviceID }
        accessOrder.append(serviceID)
    }

    private func evictExcessOffscreen() {
        while controllers.count > maxCachedControllers {
            guard let candidate = accessOrder.first(where: {
                controllers[$0]?.viewIfLoaded?.window == nil
            }) else { break }
            if let vc = controllers.removeValue(forKey: candidate) {
                vc.saveState()
                vc.teardown()
            }
            accessOrder.removeAll { $0 == candidate }
        }
    }

    private func evictOffscreen() {
        for (id, vc) in controllers where vc.viewIfLoaded?.window == nil {
            vc.saveState()
            vc.teardown()
            controllers.removeValue(forKey: id)
            accessOrder.removeAll { $0 == id }
        }
    }
}

/// The wrapped browser.
///
/// Most of this file exists because of specific, documented failures in wrapped
/// mobile web views. Each one is annotated with the symptom it prevents — none of
/// this is defensive boilerplate.
final class WrappedWebViewController: UIViewController {

    private let session: WebSession
    private let startURL: URL
    private let serviceHomeURL: URL?
    private let engineSource: String
    private let bundleRaw: Data
    private var settings: [String: Bool]
    private let telemetry: Bool
    private var accentColor: UIColor
    private var onBridge: (BridgeMessage) -> Void
    private weak var navBridge: WebNavigationBridge?

    private var webView: WKWebView!
    private var restorationState: Data?
    private var refreshControl: UIRefreshControl?
    private let refreshFeedback = UIImpactFeedbackGenerator(style: .light)
    /// Rubber-banded overscroll offset (points) needed to arm pull-to-refresh (~155pt natural thumb drag).
    /// WKWebView's default UIRefreshControl threshold often requires 500–640pt of finger drag; tracking
    /// the pan gesture directly gives crisp Safari-like pull-to-refresh responsiveness.
    private let pullToRefreshThreshold: CGFloat = 76
    private var armedForRefresh = false
    private var didTriggerRefreshForCurrentGesture = false
    private var progressView: UIProgressView!
    private var progressObservation: NSKeyValueObservation?
    private var loadingObservation: NSKeyValueObservation?
    private var backObservation: NSKeyValueObservation?
    private var forwardObservation: NSKeyValueObservation?
    private var urlObservation: NSKeyValueObservation?
    private var didTeardown = false

    init(session: WebSession,
         startURL: URL,
         homeURL: URL? = nil,
         dataStore: WKWebsiteDataStore,
         engineSource: String,
         bundleRaw: Data,
         settings: [String: Bool],
         telemetry: Bool,
         accentColor: UIColor = .label,
         navBridge: WebNavigationBridge? = nil,
         onBridge: @escaping (BridgeMessage) -> Void) {
        self.session = session
        self.startURL = startURL
        self.serviceHomeURL = homeURL
        self.engineSource = engineSource
        self.bundleRaw = bundleRaw
        self.settings = Self.filterSettings(settings, forService: session.service)
        self.telemetry = telemetry
        self.accentColor = accentColor
        self.navBridge = navBridge
        self.onBridge = onBridge
        super.init(nibName: nil, bundle: nil)
        configure(dataStore: dataStore)
    }

    private static func filterSettings(_ all: [String: Bool], forService service: String) -> [String: Bool] {
        let prefix = service + "."
        return all.filter { $0.key.hasPrefix(prefix) }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }

    func matchesArtifacts(engineSource: String, bundleRaw: Data) -> Bool {
        self.engineSource == engineSource && self.bundleRaw == bundleRaw
    }

    static func isDeepLinkURL(_ url: URL) -> Bool {
        let p = url.path
        return !p.isEmpty && p != "/"
    }

    // MARK: - Configuration

    private func configure(dataStore: WKWebsiteDataStore) {
        let controller = WKUserContentController()
        installUserScripts(on: controller)
        controller.add(WeakBridgeHandler(owner: self), name: "noscroll")

        let cfg = WKWebViewConfiguration()
        cfg.userContentController = controller
        cfg.websiteDataStore = dataStore

        // Without these, video plays fullscreen-only and is silent unless the
        // ringer is on.
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []

        // Apple 2.5.6: WKWebView only. We use the stock mobile user agent
        // unmodified — a custom UA is a fingerprint that raises the rate of
        // "suspicious login attempt" checkpoints against our users' accounts.
        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.backgroundColor = .systemBackground
        webView.scrollView.backgroundColor = .systemBackground
        webView.scrollView.bounces = true
        webView.scrollView.alwaysBounceVertical = true
        webView.scrollView.contentInsetAdjustmentBehavior = .scrollableAxes
    }

    private func installUserScripts(on controller: WKUserContentController) {
        controller.removeAllUserScripts()

        // The engine runs at documentStart so blocking CSS lands before first
        // paint. Injecting at documentEnd would let a Reel render and then
        // vanish, and that flicker is what makes a blocker feel broken.
        let config = engineConfigJSON()
        let bootstrap = """
        window.__NOSCROLL_CONFIG = \(config);
        \(engineSource)
        """
        controller.addUserScript(WKUserScript(source: bootstrap,
                                              injectionTime: .atDocumentStart,
                                              forMainFrameOnly: false))

        controller.addUserScript(WKUserScript(source: Self.nativeFeelStyleScript,
                                              injectionTime: .atDocumentStart,
                                              forMainFrameOnly: true))

        controller.addUserScript(WKUserScript(source: Self.mediaAudioScript,
                                              injectionTime: .atDocumentEnd,
                                              forMainFrameOnly: false))

        if session.service == "instagram" {
            controller.addUserScript(WKUserScript(source: Self.instagramCleanupScript,
                                                  injectionTime: .atDocumentEnd,
                                                  forMainFrameOnly: true))
        }
    }

    private static let nativeFeelStyleScript = """
    (function() {
        function isAuth() {
            if (document.querySelector('input[type="password"]')) return true;
            var h = (location.hostname || '').toLowerCase();
            var p = (location.pathname || '').toLowerCase();
            if (h === 'appleid.apple.com' || h === 'accounts.google.com' || h === 'consent.google.com' ||
                h === 'accounts.youtube.com' || h === 'login.microsoftonline.com' ||
                h.endsWith('.accounts.google.com')) return true;
            return /^\\/(accounts|challenge|oauth|signin|login|emailsignup|recover|two_factor|2fa|verify|dialog\\/oauth|checkpoint|two_step_verification|cookie\\/consent|servicelogin)/i.test(p);
        }

        function appendStyle(style) {
            var target = document.head || document.documentElement;
            if (target) {
                target.appendChild(style);
                return true;
            }
            return false;
        }

        var rootObserver = null;
        function syncStyle() {
            var el = document.getElementById('noscroll-native-feel');
            if (isAuth()) {
                if (rootObserver) {
                    rootObserver.disconnect();
                    rootObserver = null;
                }
                if (el) el.remove();
                return;
            }
            if (el) return;

            var h = (location.hostname || '').toLowerCase();
            var css = `
                html, body {
                    overscroll-behavior-y: auto !important;
                }
                * {
                    -webkit-tap-highlight-color: transparent !important;
                }
                nav, header, footer, [role="navigation"], [role="tablist"], [role="button"], button {
                    -webkit-touch-callout: none !important;
                }
            `;
            // Scope Instagram app-banner and Threads redirector hiding strictly to instagram.com.
            // Never hide any container holding a <video> or audio/mute controls.
            if (h.indexOf('instagram.com') !== -1) {
                css += `
                    div:has(> a[href*="app.adjust.com"]):not(:has(video)):not(:has(svg[aria-label*="Audio" i])):not(:has(button[aria-label*="Audio" i])):not(:has(button[aria-label*="Mute" i])),
                    div:has(> a[href*="apps.apple.com"]):not(:has(video)):not(:has(svg[aria-label*="Audio" i])):not(:has(button[aria-label*="Audio" i])):not(:has(button[aria-label*="Mute" i])),
                    div:has(> a[href*="play.google.com"]):not(:has(video)):not(:has(svg[aria-label*="Audio" i])):not(:has(button[aria-label*="Audio" i])):not(:has(button[aria-label*="Mute" i])),
                    div:has(> a[href^="instagram://"]):not(:has(video)):not(:has(svg[aria-label*="Audio" i])):not(:has(button[aria-label*="Audio" i])):not(:has(button[aria-label*="Mute" i])),
                    div[role="banner"]:has(a[href*="instagram.com/download"]):not(:has(video)),
                    [data-testid="mobile-app-upsell"]:not(:has(video)),
                    header a[href*="app.adjust.com"],
                    nav a[href*="app.adjust.com"],
                    header a[href*="apps.apple.com"],
                    a[href*="threads.net"],
                    a[href*="threads.com"],
                    a[href^="barcelona://"],
                    a[href^="threads://"],
                    a[href*="l.instagram.com"][href*="threads.net"],
                    a[href*="l.instagram.com"][href*="threads.com"],
                    nav a[aria-label*="Threads" i],
                    header a[aria-label*="Threads" i],
                    nav button[aria-label*="Threads" i],
                    header button[aria-label*="Threads" i],
                    [role="navigation"] a[aria-label*="Threads" i],
                    [role="navigation"] [role="button"][aria-label*="Threads" i],
                    a:has(svg[aria-label="Threads"]),
                    button:has(svg[aria-label="Threads"]),
                    [role="button"]:has(svg[aria-label="Threads"]),
                    [role="link"]:has(svg[aria-label="Threads"]),
                    [role="menuitem"]:has(a[href*="threads.net"]),
                    [role="menuitem"]:has(a[href*="threads.com"]),
                    [role="menuitem"]:has(svg[aria-label="Threads"]),
                    nav div:has(> a[href*="threads.net"]),
                    nav div:has(> a[href*="threads.com"]),
                    header div:has(> a[href*="threads.net"]),
                    header div:has(> a[href*="threads.com"]),
                    header div:has(> a:has(svg[aria-label="Threads"])),
                    header div:has(> [role="button"]:has(svg[aria-label="Threads"])),
                    [role="navigation"] div:has(> a[href*="threads.net"]),
                    [role="navigation"] div:has(> a[href*="threads.com"]),
                    [role="navigation"] div:has(> a:has(svg[aria-label="Threads"])) {
                        display: none !important;
                    }
                `;
            }

            var style = document.createElement('style');
            style.id = 'noscroll-native-feel';
            style.textContent = css;
            if (!appendStyle(style) && !rootObserver && window.MutationObserver) {
                // At documentStart, document.head and document.documentElement are null.
                rootObserver = new MutationObserver(function() {
                    if (document.documentElement) {
                        rootObserver.disconnect();
                        rootObserver = null;
                        syncStyle();
                    }
                });
                rootObserver.observe(document, { childList: true, subtree: true });
            }
        }

        // Sync on init, DOM readiness, and SPA navigation
        syncStyle();
        document.addEventListener('DOMContentLoaded', syncStyle);
        window.addEventListener('popstate', syncStyle);
        var origPush = history.pushState;
        var origReplace = history.replaceState;
        if (origPush) {
            history.pushState = function() {
                var ret = origPush.apply(this, arguments);
                syncStyle();
                return ret;
            };
        }
        if (origReplace) {
            history.replaceState = function() {
                var ret = origReplace.apply(this, arguments);
                syncStyle();
                return ret;
            };
        }
    })();
    """

    /// Ensures unmuted HTML5 video/audio playback activates the playback audio session
    /// (so sound works even when the iPhone hardware silent switch is on) without
    /// interrupting background music while silently reading DMs or browsing text.
    /// Completely inert on auth surfaces and carries no page data over the bridge.
    private static let mediaAudioScript = """
    (function() {
        function isAuth() {
            if (document.querySelector('input[type="password"]')) return true;
            var h = (location.hostname || '').toLowerCase();
            var p = (location.pathname || '').toLowerCase();
            if (h === 'appleid.apple.com' || h === 'accounts.google.com' || h === 'consent.google.com' ||
                h === 'accounts.youtube.com' || h === 'login.microsoftonline.com' ||
                h.endsWith('.accounts.google.com')) return true;
            return /^\\/(accounts|challenge|oauth|signin|login|emailsignup|recover|two_factor|2fa|verify|dialog\\/oauth|checkpoint|two_step_verification|cookie\\/consent|servicelogin)/i.test(p);
        }

        var lastActivate = 0;
        function activatePlaybackAudio() {
            if (isAuth()) return;
            try {
                if ('audioSession' in navigator && navigator.audioSession) {
                    navigator.audioSession.type = 'playback';
                }
            } catch (e) {}
            var now = Date.now();
            if (now - lastActivate < 400) return;
            lastActivate = now;
            try {
                if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.noscroll) {
                    window.webkit.messageHandlers.noscroll.postMessage({ type: 'audio-activate' });
                }
            } catch (e) {}
        }

        function onMediaEvent(e) {
            var el = e.target;
            if (!el || (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO')) return;
            if (!el.muted && el.volume > 0) {
                activatePlaybackAudio();
            }
        }

        function onAudioControlGesture(e) {
            if (isAuth()) return;
            var t = e.target;
            if (!t || typeof t.closest !== 'function') return;
            if (t.tagName === 'VIDEO' || t.tagName === 'AUDIO' ||
                t.closest('video, audio, button[aria-label*="Audio" i], button[aria-label*="Mute" i], button[aria-label*="Unmute" i], button[aria-label*="Sound" i], [role="button"][aria-label*="Audio" i], [role="button"][aria-label*="Mute" i], [role="button"][aria-label*="Unmute" i], [role="button"][aria-label*="Sound" i]') ||
                t.closest('button, [role="button"]')?.querySelector('svg[aria-label*="Audio" i], svg[aria-label*="Mute" i], svg[aria-label*="Sound" i]')) {
                activatePlaybackAudio();
            }
        }

        document.addEventListener('play', onMediaEvent, true);
        document.addEventListener('volumechange', onMediaEvent, true);
        document.addEventListener('click', onAudioControlGesture, true);
        document.addEventListener('touchend', onAudioControlGesture, { capture: true, passive: true });
    })();
    """

    private static let instagramCleanupScript = """
    (function() {
        var h = (location.hostname || '').toLowerCase();
        if (h.indexOf('instagram.com') === -1) return;

        function isAuth() {
            if (document.querySelector('input[type="password"]')) return true;
            var p = (location.pathname || '').toLowerCase();
            return /^\\/(accounts|challenge|oauth|signin|login|emailsignup|recover|two_factor|2fa|verify|dialog\\/oauth|checkpoint|two_step_verification|cookie\\/consent|servicelogin)/i.test(p);
        }

        var threadsNavSelector = [
            'nav a[href*="threads.net"]',
            'nav a[href*="threads.com"]',
            'header a[href*="threads.net"]',
            'header a[href*="threads.com"]',
            '[role="navigation"] a[href*="threads.net"]',
            '[role="navigation"] a[href*="threads.com"]',
            '[role="menuitem"] a[href*="threads.net"]',
            '[role="menuitem"] a[href*="threads.com"]',
            'nav a:has(svg[aria-label="Threads"])',
            'header a:has(svg[aria-label="Threads"])',
            'header button:has(svg[aria-label="Threads"])',
            'header [role="button"]:has(svg[aria-label="Threads"])',
            '[role="navigation"] a:has(svg[aria-label="Threads"])',
            '[role="menuitem"]:has(svg[aria-label="Threads"])'
        ].join(',');

        // Block JS window.open() popups to Threads outside auth pages.
        var origOpen = window.open;
        if (typeof origOpen === 'function') {
            window.open = function(url) {
                if (!isAuth() && typeof url === 'string' && /(^barcelona:|^threads:|threads\\.(net|com))/i.test(url)) {
                    return null;
                }
                return origOpen.apply(this, arguments);
            };
        }

        function removeThreadsNavButtons() {
            var toRemove = [];
            try {
                var direct = document.querySelectorAll(threadsNavSelector);
                for (var i = 0; i < direct.length; i++) toRemove.push(direct[i]);
            } catch (e) {}

            // Catch signed-in React buttons/menu items using <svg><title>Threads</title> or exact "Threads" text without an href.
            try {
                var titles = document.querySelectorAll('svg title');
                for (var t = 0; t < titles.length; t++) {
                    if ((titles[t].textContent || '').trim().toLowerCase() === 'threads') {
                        var owner = titles[t].closest('a, button, [role="button"], [role="link"], [role="menuitem"]');
                        if (owner && toRemove.indexOf(owner) === -1) toRemove.push(owner);
                    }
                }
                var navControls = document.querySelectorAll('nav a, nav button, nav [role="button"], header a, header button, header [role="button"], [role="navigation"] a, [role="navigation"] [role="button"], [role="menu"] a, [role="menu"] [role="button"], [role="menuitem"]');
                for (var c = 0; c < navControls.length; c++) {
                    var label = (navControls[c].textContent || '').trim().toLowerCase();
                    if (label === 'threads' || label === 'open threads' || label === 'switch to threads' || label === 'open in threads') {
                        if (toRemove.indexOf(navControls[c]) === -1) toRemove.push(navControls[c]);
                    }
                }
            } catch (e) {}

            if (!toRemove.length) return;
            var parents = [];
            for (var k = 0; k < toRemove.length; k++) {
                var node = toRemove[k];
                if (!node.isConnected) continue;
                var target = node.closest('[role="menuitem"]') || node;
                var parent = target.parentElement;
                target.remove();
                if (parent && parents.indexOf(parent) === -1) parents.push(parent);
            }
            for (var j = 0; j < parents.length; j++) {
                var style = getComputedStyle(parents[j]);
                if (style.display === 'flex' || style.display === 'inline-flex') {
                    parents[j].style.justifyContent = 'space-around';
                }
            }
        }

        function clickButtonByText(container, labels) {
            var buttons = container.querySelectorAll('button, [role="button"]');
            for (var i = 0; i < buttons.length; i++) {
                var txt = (buttons[i].textContent || '').trim().toLowerCase();
                if (labels.indexOf(txt) !== -1 && typeof buttons[i].click === 'function') {
                    buttons[i].click();
                    return true;
                }
            }
            return false;
        }

        function clickCloseButton(container) {
            var closeBtn = container.querySelector('button[aria-label="Close"], [role="button"][aria-label="Close"], svg[aria-label="Close"]');
            if (!closeBtn) return false;
            var clickable = closeBtn.closest('button, [role="button"]') || closeBtn;
            if (clickable && typeof clickable.click === 'function') {
                clickable.click();
                return true;
            }
            return false;
        }

        var rafPending = false;
        function runCleanup() {
            rafPending = false;
            if (isAuth()) return;

            removeThreadsNavButtons();

            var dialogs = document.querySelectorAll('div[role="dialog"]');
            for (var i = 0; i < dialogs.length; i++) {
                var dialog = dialogs[i];
                if (dialog.dataset.noscrollDismissed) continue;

                var text = dialog.textContent || '';
                // 1. "Turn on Notifications" modal nag -> safely click "Not Now"
                if (text.indexOf('Turn on Notifications') !== -1) {
                    if (clickButtonByText(dialog, ['not now'])) {
                        dialog.dataset.noscrollDismissed = '1';
                    }
                }
                // 2. "Open in the Instagram app" / "Experience the best version" bottom sheet -> click close
                else if (text.indexOf('Open in the Instagram app') !== -1 ||
                         text.indexOf('Experience the best version') !== -1) {
                    if (clickCloseButton(dialog)) {
                        dialog.dataset.noscrollDismissed = '1';
                    }
                }
                // 3. Threads upsell modal -> click close or Not Now
                else if (text.indexOf('Open in Threads') !== -1 ||
                         text.indexOf('Continue on Threads') !== -1 ||
                         text.indexOf('Get the Threads app') !== -1 ||
                         text.indexOf('Try Threads') !== -1) {
                    if (clickCloseButton(dialog) || clickButtonByText(dialog, ['not now', 'cancel', 'close'])) {
                        dialog.dataset.noscrollDismissed = '1';
                    }
                }
                // Note: Never intercept or auto-click "Save Your Login Info" — users need their session saved!
            }
        }

        function scheduleCleanup() {
            if (rafPending || isAuth()) return;
            rafPending = true;
            requestAnimationFrame(runCleanup);
        }

        var observer = null;
        function syncObserver() {
            if (isAuth()) {
                if (observer) {
                    observer.disconnect();
                    observer = null;
                }
                return;
            }
            if (!observer && window.MutationObserver) {
                observer = new MutationObserver(function(records) {
                    for (var i = 0; i < records.length; i++) {
                        if (records[i].type === 'childList' && records[i].addedNodes.length > 0) {
                            scheduleCleanup();
                            return;
                        }
                    }
                });
                var root = document.documentElement || document.body;
                if (root) observer.observe(root, { childList: true, subtree: true });
            }
            scheduleCleanup();
        }

        syncObserver();
        window.addEventListener('popstate', syncObserver);
        var origPush = history.pushState;
        var origReplace = history.replaceState;
        if (origPush) {
            history.pushState = function() {
                var ret = origPush.apply(this, arguments);
                syncObserver();
                return ret;
            };
        }
        if (origReplace) {
            history.replaceState = function() {
                var ret = origReplace.apply(this, arguments);
                syncObserver();
                return ret;
            };
        }
    })();
    """

    private func engineConfigJSON() -> String {
        let bundleJSON = String(data: bundleRaw, encoding: .utf8) ?? "{}"
        return """
        { "bundle": \(bundleJSON), "settings": \(settingsJSON()), "telemetry": \(telemetry) }
        """
    }

    private func settingsJSON() -> String {
        (try? JSONSerialization.data(withJSONObject: settings))
            .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    // MARK: - Lifecycle

    private let containerView = UIView()

    override func loadView() {
        containerView.backgroundColor = .systemBackground

        webView.translatesAutoresizingMaskIntoConstraints = false
        containerView.addSubview(webView)

        progressView = UIProgressView(progressViewStyle: .bar)
        progressView.translatesAutoresizingMaskIntoConstraints = false
        progressView.tintColor = accentColor
        progressView.trackTintColor = .clear
        progressView.alpha = 0
        containerView.addSubview(progressView)

        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: containerView.topAnchor),
            webView.bottomAnchor.constraint(equalTo: containerView.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: containerView.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: containerView.trailingAnchor),

            progressView.topAnchor.constraint(equalTo: containerView.safeAreaLayoutGuide.topAnchor),
            progressView.leadingAnchor.constraint(equalTo: containerView.leadingAnchor),
            progressView.trailingAnchor.constraint(equalTo: containerView.trailingAnchor),
            progressView.heightAnchor.constraint(equalToConstant: 2.5)
        ])

        view = containerView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        setupRefreshControl()
        setupProgressObserver()
        setupNavigationObservers()
        wireBridgeActions()
        configureAudioSession()
        restoreOrLoad()

        NotificationCenter.default.addObserver(
            self, selector: #selector(saveState),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        configureAudioSession()
        syncBridgeState()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        saveState()
        pauseMediaPlayback()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Release audio focus so background music/podcasts can resume cleanly.
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    // MARK: - Cache Reattachment & Live Settings

    func reattach(
        navBridge: WebNavigationBridge,
        settings newSettings: [String: Bool],
        accentColor: UIColor,
        onBridge: @escaping (BridgeMessage) -> Void
    ) {
        self.navBridge = navBridge
        self.onBridge = onBridge
        self.accentColor = accentColor
        if isViewLoaded {
            progressView.tintColor = accentColor
        }
        wireBridgeActions()
        applyUpdatedSettings(newSettings)
        let authActive = isAuthURL(webView.url)
        Task { @MainActor [weak self] in
            self?.syncBridgeState()
            onBridge(.authSurface(active: authActive))
        }
    }

    func updateNavBridge(_ bridge: WebNavigationBridge?) {
        let changed = self.navBridge !== bridge
        self.navBridge = bridge
        wireBridgeActions()
        if changed {
            Task { @MainActor [weak self] in
                self?.syncBridgeState()
            }
        }
    }

    /// Push updated blocking toggles to both future navigations (`WKUserScript`) and
    /// the currently loaded page (`window.NoScroll.updateSettings`). Reloads only when
    /// a previously-active `dom-remove` rule is turned off so removed elements reappear.
    func applyUpdatedSettings(_ newSettings: [String: Bool]) {
        let filtered = Self.filterSettings(newSettings, forService: session.service)
        guard filtered != settings else { return }
        let oldSettings = settings
        settings = filtered

        installUserScripts(on: webView.configuration.userContentController)

        let needsReloadForRemovedNodes = didDisableDomRemoveRule(from: oldSettings, to: filtered)
        if needsReloadForRemovedNodes {
            handleRefresh()
        } else {
            let js = "if (window.NoScroll && typeof window.NoScroll.updateSettings === 'function') { window.NoScroll.updateSettings(\(settingsJSON())); }"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func didDisableDomRemoveRule(from old: [String: Bool], to new: [String: Bool]) -> Bool {
        guard let svc = decodedBundle?.services[session.service] else { return false }
        for (name, surface) in svc.surfaces where surface.kind == "dom-remove" {
            let key = "\(session.service).\(name)"
            let wasOn = old[key] ?? (surface.defaultEnabled ?? false)
            let isOn = new[key] ?? (surface.defaultEnabled ?? false)
            if wasOn && !isOn { return true }
        }
        return false
    }

    func navigate(to url: URL) {
        webView.load(URLRequest(url: url))
    }

    func teardown() {
        guard !didTeardown else { return }
        didTeardown = true
        progressObservation?.invalidate()
        loadingObservation?.invalidate()
        backObservation?.invalidate()
        forwardObservation?.invalidate()
        urlObservation?.invalidate()
        progressObservation = nil
        loadingObservation = nil
        backObservation = nil
        forwardObservation = nil
        urlObservation = nil
        NotificationCenter.default.removeObserver(self)
        webView.scrollView.panGestureRecognizer.removeTarget(self, action: #selector(handleScrollPan(_:)))
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "noscroll")
        webView.configuration.userContentController.removeAllUserScripts()
        clearBridgeActions()
    }

    // MARK: - Observers & Actions

    private func setupNavigationObservers() {
        backObservation = webView.observe(\.canGoBack, options: [.initial, .new]) { [weak self] webView, _ in
            Task { @MainActor [weak self] in
                if let bridge = self?.navBridge, bridge.canGoBack != webView.canGoBack {
                    bridge.canGoBack = webView.canGoBack
                }
            }
        }
        forwardObservation = webView.observe(\.canGoForward, options: [.initial, .new]) { [weak self] webView, _ in
            Task { @MainActor [weak self] in
                if let bridge = self?.navBridge, bridge.canGoForward != webView.canGoForward {
                    bridge.canGoForward = webView.canGoForward
                }
            }
        }
        urlObservation = webView.observe(\.url, options: [.initial, .new]) { [weak self] webView, _ in
            Task { @MainActor [weak self] in
                if let bridge = self?.navBridge, bridge.currentURL != webView.url {
                    bridge.currentURL = webView.url
                }
                self?.checkAuthSurface(for: webView.url)
            }
        }
    }

    private func syncBridgeState() {
        guard let bridge = navBridge else { return }
        if bridge.canGoBack != webView.canGoBack { bridge.canGoBack = webView.canGoBack }
        if bridge.canGoForward != webView.canGoForward { bridge.canGoForward = webView.canGoForward }
        if bridge.isLoading != webView.isLoading { bridge.isLoading = webView.isLoading }
        if bridge.currentURL != webView.url { bridge.currentURL = webView.url }
    }

    private func isAuthURL(_ url: URL?) -> Bool {
        guard let url = url, let host = url.host?.lowercased() else { return false }
        let path = url.path.lowercased()
        let isAuthHost = host == "accounts.youtube.com" ||
                         ServiceLinks.signInHosts.contains(where: { host == $0 || host.hasSuffix("." + $0) })
        let isAuthPath = path.hasPrefix("/accounts/") || path.hasPrefix("/challenge/") || path.hasPrefix("/oauth/") ||
                         path.hasPrefix("/signin") || path.hasPrefix("/login") || path.hasPrefix("/emailsignup") ||
                         path.hasPrefix("/two_factor") || path.hasPrefix("/2fa") || path.hasPrefix("/recover") ||
                         path.hasPrefix("/dialog/oauth") || path.hasPrefix("/checkpoint") ||
                         path.hasPrefix("/two_step_verification") || path.hasPrefix("/cookie/consent") ||
                         path.hasPrefix("/servicelogin")
        return isAuthHost || isAuthPath
    }

    private func checkAuthSurface(for url: URL?) {
        if isAuthURL(url) {
            onBridge(.authSurface(active: true))
        }
    }

    private func wireBridgeActions() {
        navBridge?.goBackAction = { [weak self] in
            guard let self = self, self.webView.canGoBack else { return }
            self.webView.goBack()
        }
        navBridge?.goForwardAction = { [weak self] in
            guard let self = self, self.webView.canGoForward else { return }
            self.webView.goForward()
        }
        navBridge?.reloadAction = { [weak self] in
            self?.handleRefresh()
        }
        navBridge?.stopLoadingAction = { [weak self] in
            self?.webView.stopLoading()
            self?.refreshControl?.endRefreshing()
            self?.dismissProgress()
        }
        navBridge?.goHomeAction = { [weak self] in
            guard let self = self else { return }
            self.handleGoHome()
        }
        navBridge?.scrollToTopAction = { [weak self] in
            self?.scrollToTop()
        }
        navBridge?.navigateAction = { [weak self] url in
            guard let self = self else { return }
            self.webView.load(URLRequest(url: url))
        }
    }

    private func clearBridgeActions() {
        navBridge?.goBackAction = nil
        navBridge?.goForwardAction = nil
        navBridge?.reloadAction = nil
        navBridge?.stopLoadingAction = nil
        navBridge?.goHomeAction = nil
        navBridge?.scrollToTopAction = nil
        navBridge?.navigateAction = nil
    }

    private func scrollToTop() {
        let topOffset = CGPoint(x: 0, y: -webView.scrollView.adjustedContentInset.top)
        webView.scrollView.setContentOffset(topOffset, animated: true)
        webView.evaluateJavaScript("window.scrollTo({ top: 0, behavior: 'smooth' });", completionHandler: nil)
    }

    private func pauseMediaPlayback() {
        webView.evaluateJavaScript(
            "document.querySelectorAll('video,audio').forEach(function(m){try{m.pause();}catch(e){}});",
            completionHandler: nil
        )
    }

    /// Native-app Home tap behavior: if already on the service home path and scrolled down,
    /// smoothly scroll back to the top instead of discarding the feed with a full HTTP reload;
    /// otherwise navigate home (or reload if already at the top of home).
    private func handleGoHome() {
        let home = homeURL()
        let currentPath = webView.url?.path ?? ""
        let isAtHomeRoute = (webView.url?.host?.lowercased() == home.host?.lowercased()) &&
                            (currentPath.isEmpty || currentPath == "/" || currentPath == home.path) &&
                            (webView.url?.query == nil)
        let scrolledDown = (webView.scrollView.contentOffset.y + webView.scrollView.adjustedContentInset.top) > 20
        if isAtHomeRoute && scrolledDown {
            scrollToTop()
        } else {
            webView.load(URLRequest(url: home))
        }
    }

    private func setupRefreshControl() {
        let refresh = UIRefreshControl()
        refresh.addTarget(self, action: #selector(handlePullToRefresh), for: .valueChanged)
        webView.scrollView.refreshControl = refresh
        webView.scrollView.panGestureRecognizer.addTarget(self, action: #selector(handleScrollPan(_:)))
        self.refreshControl = refresh
    }

    @objc private func handleScrollPan(_ gesture: UIPanGestureRecognizer) {
        guard let refreshControl else { return }
        let pullDistance = -(webView.scrollView.contentOffset.y + webView.scrollView.adjustedContentInset.top)

        switch gesture.state {
        case .began:
            armedForRefresh = false
            didTriggerRefreshForCurrentGesture = false
            refreshFeedback.prepare()
        case .changed:
            if !refreshControl.isRefreshing && !didTriggerRefreshForCurrentGesture {
                if pullDistance >= pullToRefreshThreshold && !armedForRefresh {
                    armedForRefresh = true
                    refreshFeedback.impactOccurred()
                } else if pullDistance < pullToRefreshThreshold * 0.5 && armedForRefresh {
                    armedForRefresh = false
                }
            }
        case .ended:
            if armedForRefresh && !didTriggerRefreshForCurrentGesture && !refreshControl.isRefreshing &&
               pullDistance >= pullToRefreshThreshold * 0.7 {
                didTriggerRefreshForCurrentGesture = true
                refreshControl.beginRefreshing()
                handleRefresh()
            }
            armedForRefresh = false
        case .cancelled, .failed:
            armedForRefresh = false
        default:
            break
        }
    }

    @objc private func handlePullToRefresh() {
        guard !didTriggerRefreshForCurrentGesture else { return }
        didTriggerRefreshForCurrentGesture = true
        if !armedForRefresh {
            refreshFeedback.impactOccurred()
        }
        armedForRefresh = false
        handleRefresh()
    }

    @objc private func handleRefresh() {
        guard let url = webView.url,
              let host = url.host,
              !host.isEmpty,
              url.absoluteString != "about:blank" else {
            if webView.isLoading { webView.stopLoading() }
            if webView.load(URLRequest(url: homeURL())) == nil {
                refreshControl?.endRefreshing()
            }
            return
        }
        if webView.isLoading { webView.stopLoading() }
        if webView.reload() == nil {
            refreshControl?.endRefreshing()
        }
    }

    private func setupProgressObserver() {
        progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] webView, _ in
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                self.updateProgress(Float(webView.estimatedProgress))
            }
        }
        loadingObservation = webView.observe(\.isLoading, options: [.initial, .new]) { [weak self] webView, _ in
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                if let bridge = self.navBridge, bridge.isLoading != webView.isLoading {
                    bridge.isLoading = webView.isLoading
                }
                if !webView.isLoading {
                    self.refreshControl?.endRefreshing()
                }
            }
        }
    }

    private func updateProgress(_ progress: Float) {
        if progress >= 1.0 {
            progressView.setProgress(1.0, animated: true)
            UIView.animate(withDuration: 0.25, delay: 0.1, options: .curveEaseOut, animations: { [weak self] in
                self?.progressView.alpha = 0.0
            }, completion: { [weak self] _ in
                guard let self = self else { return }
                if self.progressView.alpha == 0.0 {
                    self.progressView.setProgress(0.0, animated: false)
                }
            })
        } else if progress > 0.0 {
            progressView.layer.removeAllAnimations()
            progressView.alpha = 1.0
            progressView.setProgress(progress, animated: true)
        }
    }

    private func dismissProgress() {
        Task { @MainActor [weak self] in
            guard let self = self else { return }
            UIView.animate(withDuration: 0.2, animations: {
                self.progressView.alpha = 0.0
            }, completion: { [weak self] _ in
                guard let self = self else { return }
                if self.progressView.alpha == 0.0 {
                    self.progressView.setProgress(0.0, animated: false)
                }
            })
        }
    }

    deinit {
        progressObservation?.invalidate()
        loadingObservation?.invalidate()
        backObservation?.invalidate()
        forwardObservation?.invalidate()
        urlObservation?.invalidate()
        NotificationCenter.default.removeObserver(self)
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                clearBridgeActions()
            }
        }
    }

    /// Video that plays silently unless the ringer is on is an audio-session
    /// problem, not a WebKit one. Setting `.playback` without forcing `setActive(true)`
    /// upfront avoids interrupting background music while silently reading DMs;
    /// `activateAudioSession()` then calls `setActive(true)` on demand the moment
    /// the user unmutes or plays media with sound.
    private func configureAudioSession() {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
    }

    fileprivate func activateAudioSession() {
        let audio = AVAudioSession.sharedInstance()
        try? audio.setCategory(.playback, mode: .moviePlayback)
        try? audio.setActive(true)
    }

    /// iOS reaps the WebView process under memory pressure. Without restoration,
    /// switching to an authenticator app during 2FA and coming back produces a
    /// white screen and forces a restart — which blocks login entirely. That is
    /// the worst failure of a wrapped web app, because the user cannot get past it.
    private func restoreOrLoad() {
        if Self.isDeepLinkURL(startURL) {
            webView.load(URLRequest(url: startURL))
            return
        }
        if let state = restorationState ?? UserDefaults.standard.data(forKey: stateKey) {
            webView.interactionState = state
            return
        }
        webView.load(URLRequest(url: homeURL()))
    }

    private var stateKey: String { "noscroll.state.\(session.id.uuidString)" }

    @objc func saveState() {
        if let state = webView.interactionState as? Data {
            restorationState = state
            UserDefaults.standard.set(state, forKey: stateKey)
        }
    }

    /// Supplied by the caller from the service definition (preserving paths like TikTok `/following` or LinkedIn `/feed/`).
    private func homeURL() -> URL {
        if let serviceHomeURL { return serviceHomeURL }
        return URL(string: "\(startURL.scheme ?? "https")://\(startURL.host ?? "www.instagram.com")/") ?? startURL
    }

    private lazy var decodedBundle: RuleBundle? = {
        try? JSONDecoder().decode(RuleBundle.self, from: bundleRaw)
    }()

    /// The service's own domains, from the `match` patterns of its rule bundle (ServiceLinks, NoScrollCore).
    private lazy var serviceDomains: [String] = {
        let match = decodedBundle?.services[session.service]?.match ?? []
        let domains = ServiceLinks.domains(fromMatch: match)
        return domains.isEmpty ? [startURL.host?.lowercased() ?? ""].filter { !$0.isEmpty } : domains
    }()

    /// A link that leaves the service: the in-app Safari sheet shows it. The web view never shows another site.
    private func openOutside(_ url: URL) {
        guard presentedViewController == nil,
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else { return }
        let safari = SFSafariViewController(url: url)
        safari.dismissButtonStyle = .close
        present(safari, animated: true)
    }

    fileprivate func deliverBridgeMessage(_ message: BridgeMessage) {
        onBridge(message)
    }
}

// MARK: - Navigation

extension WrappedWebViewController: WKNavigationDelegate {

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {

        guard let url = navigationAction.request.url else {
            decisionHandler(.allow); return
        }

        let mainFrame = navigationAction.targetFrame?.isMainFrame ?? true

        // Suppress Instagram's Threads redirectors (direct links, app schemes, and l.instagram.com shims).
        if session.service == "instagram", mainFrame, ServiceLinks.isThreadsRedirector(url) {
            refreshControl?.endRefreshing()
            decisionHandler(.cancel)
            return
        }

        // Cancel app-scheme navigations. Instagram's web pages try hard to hand
        // off to the native app; since we have that app shielded, following the
        // link would eject the user into a shield screen mid-flow and look like
        // the wrapper crashed.
        if let scheme = url.scheme?.lowercased(),
           !["http", "https", "about", "data", "blob"].contains(scheme) {
            if mainFrame { refreshControl?.endRefreshing() }
            decisionHandler(.cancel); return
        }

        // Unwrap Instagram's slow `l.instagram.com/?u=...` outbound link shim so external
        // links open straight in the Safari sheet without loading the interstitial page.
        if session.service == "instagram", mainFrame,
           let unwrapped = ServiceLinks.unwrapInstagramShim(url) {
            if ServiceLinks.isThreadsRedirector(unwrapped) {
                refreshControl?.endRefreshing()
                decisionHandler(.cancel)
                return
            }
            if !ServiceLinks.staysInApp(unwrapped, serviceDomains: serviceDomains) {
                refreshControl?.endRefreshing()
                decisionHandler(.cancel)
                openOutside(unwrapped)
                return
            }
        }

        // A page of another site (a link in a post, a profile's web site, a redirect of a link shim) opens in
        // the in-app Safari sheet, not here: the web view shows only the service and its sign-in pages, so the
        // app gives no unrestricted web access. Frames inside a page of the service are not checked.
        if mainFrame, !ServiceLinks.staysInApp(url, serviceDomains: serviceDomains) {
            refreshControl?.endRefreshing()
            decisionHandler(.cancel)
            openOutside(url)
            return
        }

        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        checkAuthSurface(for: webView.url)
        Task { @MainActor [weak self] in
            self?.syncBridgeState()
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        refreshControl?.endRefreshing()
        dismissProgress()
        Task { @MainActor [weak self] in
            self?.syncBridgeState()
        }
        saveState()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled && webView.isLoading {
            return
        }
        refreshControl?.endRefreshing()
        dismissProgress()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled && webView.isLoading {
            return
        }
        refreshControl?.endRefreshing()
        dismissProgress()
        let connectivityCodes: Set<Int> = [
            NSURLErrorNotConnectedToInternet,
            NSURLErrorTimedOut,
            NSURLErrorCannotFindHost,
            NSURLErrorCannotConnectToHost,
            NSURLErrorNetworkConnectionLost,
            NSURLErrorDNSLookupFailed,
            NSURLErrorDataNotAllowed
        ]
        if nsError.domain == NSURLErrorDomain && connectivityCodes.contains(nsError.code) {
            if let state = restorationState {
                webView.interactionState = state
            } else {
                webView.load(URLRequest(url: homeURL()))
            }
        }
    }

    /// A crashed WebView must recover, not sit blank.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        restoreOrLoad()
    }
}

// MARK: - UI delegate

/// WKUIDelegate is MANDATORY, not optional. Without these callbacks, `<input
/// type=file>` pickers and getUserMedia fail *silently*, and "upload a video to
/// a post or story" stops working. The feature looks broken rather than
/// unsupported.
extension WrappedWebViewController: WKUIDelegate {

    func webView(_ webView: WKWebView,
                 requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        // Prompt the user via the system permission sheet rather than silently
        // denying. Requires NSCameraUsageDescription / NSMicrophoneUsageDescription.
        decisionHandler(.prompt)
    }

    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        // target=_blank inside a wrapper should navigate in place, not vanish —
        // except Threads redirectors and non-web app schemes, which are dropped silently.
        if let url = navigationAction.request.url, navigationAction.targetFrame == nil {
            if session.service == "instagram", ServiceLinks.isThreadsRedirector(url) {
                return nil
            }
            guard let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https" else {
                return nil
            }
            if session.service == "instagram",
               let unwrapped = ServiceLinks.unwrapInstagramShim(url) {
                if ServiceLinks.isThreadsRedirector(unwrapped) { return nil }
                if !ServiceLinks.staysInApp(unwrapped, serviceDomains: serviceDomains) {
                    openOutside(unwrapped)
                    return nil
                }
            }
            if !ServiceLinks.staysInApp(url, serviceDomains: serviceDomains) {
                openOutside(url)
                return nil
            }
            webView.load(URLRequest(url: url))
        }
        return nil
    }
}

// MARK: - Bridge

enum BridgeMessage {
    case probe(ruleId: String, expected: Int, actual: Int, bundleVersion: Int)
    case blocked(ruleId: String, count: Int)
    case route(path: String, blocked: Bool)
    case authSurface(active: Bool)
    case breakage(ruleId: String, detail: String)
    case ready(bundleVersion: Int, service: String)
}

/// Weak-reference trampoline so WKUserContentController never creates a retain cycle
/// with `WrappedWebViewController`.
private final class WeakBridgeHandler: NSObject, WKScriptMessageHandler {
    private weak var owner: WrappedWebViewController?
    init(owner: WrappedWebViewController) { self.owner = owner }

    func userContentController(_ controller: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard let owner,
              let dict = message.body as? [String: Any],
              let type = dict["type"] as? String else { return }

        switch type {
        case "probe":
            owner.deliverBridgeMessage(.probe(ruleId: dict["ruleId"] as? String ?? "",
                                              expected: dict["expected"] as? Int ?? 0,
                                              actual: dict["actual"] as? Int ?? 0,
                                              bundleVersion: dict["bundleVersion"] as? Int ?? 0))
        case "blocked":
            owner.deliverBridgeMessage(.blocked(ruleId: dict["ruleId"] as? String ?? "",
                                                count: dict["count"] as? Int ?? 0))
        case "route":
            owner.deliverBridgeMessage(.route(path: dict["path"] as? String ?? "",
                                              blocked: dict["blocked"] as? Bool ?? false))
        case "auth-surface":
            owner.deliverBridgeMessage(.authSurface(active: dict["active"] as? Bool ?? false))
        case "breakage":
            owner.deliverBridgeMessage(.breakage(ruleId: dict["ruleId"] as? String ?? "",
                                                 detail: dict["detail"] as? String ?? ""))
        case "ready":
            owner.deliverBridgeMessage(.ready(bundleVersion: dict["bundleVersion"] as? Int ?? 0,
                                              service: dict["service"] as? String ?? ""))
        case "audio-activate":
            owner.activateAudioSession()
        default:
            break
        }
    }
}
