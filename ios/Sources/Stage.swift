import SwiftUI
import WebKit

/// The TV page of the game, drawn by WebKit (WebGL on Metal).
struct Stage: UIViewRepresentable {
    let url: URL
    /// A new number loads the page again; `fresh` decides between a new game and the same room.
    let reload: Int
    let fresh: Bool
    /// Several tries in a row brought no picture back (true), or it is back (false).
    let onStuck: (Bool) -> Void

    func makeUIView(context: Context) -> StageView { StageView(url: url, reload: reload, onStuck: onStuck) }
    func updateUIView(_ stage: StageView, context: Context) { stage.show(url, reload: reload, fresh: fresh) }
}

/// Holds the web view and replaces it when it dies. Reloading a web view whose process is gone can
/// leave it black for good, so a lost page always gets another one; the room lives in the server.
///
/// A spare view with its process already running waits behind the curtain, as Safari does: right after
/// a crash iOS may refuse to start a new process for a minute, and a fight cannot wait that long.
final class StageView: UIView, WKNavigationDelegate {
    private var web: WKWebView?
    private var spare: WKWebView?
    private var spareReady = false
    private let onStuck: (Bool) -> Void
    private var url: URL
    private var reload: Int
    /// The page with its room code, learned once the page has made its room.
    private var room: URL?
    private var tries = 0
    private var pending: DispatchWorkItem?

    init(url: URL, reload: Int, onStuck: @escaping (Bool) -> Void) {
        self.onStuck = onStuck
        self.url = url
        self.reload = reload
        super.init(frame: .zero)
        backgroundColor = .black
        open(url)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func show(_ url: URL, reload: Int, fresh: Bool) {
        guard url != self.url || reload != self.reload else { return }
        self.url = url
        self.reload = reload
        tries = 0
        if fresh {
            room = nil
        } else if let here = room, var parts = URLComponents(url: here, resolvingAgainstBaseURL: false) {
            parts.port = url.port // same room; the server may have moved to another port
            room = parts.url
        }
        open(room ?? url)
    }

    private func open(_ target: URL) {
        web?.navigationDelegate = nil
        web?.stopLoading()
        web?.removeFromSuperview()

        let view = (spareReady ? spare : nil) ?? makeView()
        if view === spare { (spare, spareReady) = (nil, false) }
        view.navigationDelegate = self
        view.frame = bounds
        addSubview(view)
        web = view
        view.load(URLRequest(url: target))
        // Nothing on screen after a while counts as lost too: a process that cannot start says nothing.
        schedule(after: 12) { $0.lost("nothing loaded") }
    }

    /// Start the spare's process with a tiny page of the same server, so it can take over at once.
    private func warmSpare() {
        guard spare == nil, let page = URL(string: "/api/health", relativeTo: url) else { return }
        let view = makeView()
        view.navigationDelegate = self
        spare = view
        view.load(URLRequest(url: page))
    }

    private func dropSpare() {
        spare?.navigationDelegate = nil
        (spare, spareReady) = (nil, false)
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in self?.warmSpare() }
    }

    private func makeView() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.addUserScript(WKUserScript(source: Self.soundOn, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let view = WKWebView(frame: bounds, configuration: config)
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        view.isInspectable = true
        #endif
        return view
    }

    /// WebKit files Web Audio under "ambient", which Silent Mode mutes whatever session the app itself has:
    /// ask for "playback" by name. The page also waits for a first tap, as browsers demand; an app need not.
    /// And iOS stops the sound for a call, Siri or a trip to the Home Screen: start it again afterwards.
    private static let soundOn = """
    if (location.pathname === '/tv') {
      const loud = () => { try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {} };
      loud();
      const Real = window.AudioContext, all = window.__sounds = [];
      if (Real) window.AudioContext = class extends Real { constructor(...a) { loud(); super(...a); all.push(this); } };
      const wake = () => { for (const c of all) if (c.state !== 'running' && c.state !== 'closed') c.resume().catch(() => {}); };
      const tap = () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      addEventListener('DOMContentLoaded', () => { for (const ms of [800, 2500, 6000]) setTimeout(tap, ms); });
      document.addEventListener('visibilitychange', () => { if (!document.hidden) { loud(); wake(); } });
      setInterval(wake, 2000);
    }
    """

    private func schedule(after seconds: Double, _ work: @escaping (StageView) -> Void) {
        pending?.cancel()
        let item = DispatchWorkItem { [weak self] in self.map(work) }
        pending = item
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: item)
    }

    private func lost(_ why: String) {
        tries += 1
        NSLog("KAIJU page lost (%@), try %d", why, tries)
        if tries == 4 { onStuck(true) }
        schedule(after: min(0.5 * Double(tries), 5)) { $0.open($0.room ?? $0.url) }
    }

    func webView(_ web: WKWebView, didFinish _: WKNavigation!) {
        if web === spare {
            spareReady = true
            return
        }
        guard web === self.web else { return }
        onStuck(false)
        warmSpare()
        if let here = web.url, here.query()?.contains("room=") == true {
            room = here
            #if DEBUG
            NSLog("KAIJU page %@", here.absoluteString)
            #endif
        }
        // A page that stays up for a while has recovered.
        schedule(after: 20) { $0.tries = 0 }
    }

    func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
        if web === spare { dropSpare() } else if web === self.web { lost("process ended") }
    }

    func webView(_ web: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError error: Error) {
        if web === spare { dropSpare() } else if (error as NSError).code != NSURLErrorCancelled { lost(error.localizedDescription) }
    }

    // Only the game itself opens here.
    func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.request.url?.host() == "localhost" ? .allow : .cancel
    }
}
