import AppKit
import WebKit

func emit(_ line: String) {
  FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

let cockpitDark = NSColor(srgbRed: 0x16 / 255.0, green: 0x15 / 255.0, blue: 0x14 / 255.0, alpha: 1)

extension NSColor {
  var srgb: NSColor { usingColorSpace(.sRGB) ?? self }

  var luminance: CGFloat {
    let c = srgb
    func lin(_ v: CGFloat) -> CGFloat { v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
    return 0.2126 * lin(c.redComponent) + 0.7152 * lin(c.greenComponent) + 0.0722 * lin(c.blueComponent)
  }

  var hex: String {
    let c = srgb
    let v = [c.redComponent, c.greenComponent, c.blueComponent].map { Int(($0 * 255).rounded()) }
    return String(format: "#%02x%02x%02x", v[0], v[1], v[2])
  }
}

struct Settings {
  let port: Int
  let selftest: Bool
  let launcher: URL
  let logFile: URL
  let downloadDir: URL

  static func load() -> Settings {
    let env = ProcessInfo.processInfo.environment
    let home = FileManager.default.homeDirectoryForCurrentUser
    let port = Int(env["COCKPIT_PORT"] ?? "") ?? 4790
    let logDir = env["COCKPIT_LOG_DIR"].map { URL(fileURLWithPath: $0) }
      ?? home.appendingPathComponent("Library/Logs/Agent Cockpit")
    let downloads = env["COCKPIT_DOWNLOAD_DIR"].map { URL(fileURLWithPath: $0) }
      ?? FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
      ?? home.appendingPathComponent("Downloads")
    let launcher = Bundle.main.resourceURL!.appendingPathComponent("launcher.sh")
    return Settings(
      port: port,
      selftest: env["COCKPIT_SELFTEST"] == "1",
      launcher: launcher,
      logFile: logDir.appendingPathComponent("cockpit.log"),
      downloadDir: downloads
    )
  }

  var origin: URL { URL(string: "http://127.0.0.1:\(port)/")! }

  func isCockpit(_ url: URL) -> Bool {
    guard url.scheme == "http", let host = url.host else { return false }
    return (host == "127.0.0.1" || host == "localhost") && url.port == port
  }
}

enum ServerState {
  case started(pid: Int32)
  case own(pid: Int32)
  case external
  case failed(log: String, detail: String)
}

final class ServerController {
  private let settings: Settings
  private let queue = DispatchQueue(label: "local.agentcockpit.server")
  private var owned = false

  init(settings: Settings) {
    self.settings = settings
  }

  private func runLauncher(_ action: String) -> (status: Int32, output: String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/bash")
    process.arguments = [settings.launcher.path, action]
    let out = Pipe()
    process.standardOutput = out
    process.standardError = out
    process.standardInput = FileHandle.nullDevice
    do {
      try process.run()
    } catch {
      return (127, "failed \(settings.logFile.path)\n\(error.localizedDescription)")
    }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    return (process.terminationStatus, String(decoding: data, as: UTF8.self))
  }

  static func parse(_ output: String, status: Int32, fallbackLog: String) -> ServerState {
    let lines = output.split(whereSeparator: \.isNewline).map(String.init)
    for line in lines.reversed() {
      let parts = line.split(separator: " ", maxSplits: 1).map(String.init)
      guard let word = parts.first else { continue }
      let rest = parts.count > 1 ? parts[1] : ""
      if word == "started", let pid = Int32(rest), status == 0 { return .started(pid: pid) }
      if word == "own", let pid = Int32(rest), status == 0 { return .own(pid: pid) }
      if word == "external", status == 0 { return .external }
      if word == "failed" { return .failed(log: rest.isEmpty ? fallbackLog : rest, detail: "") }
    }
    return .failed(log: fallbackLog, detail: output.trimmingCharacters(in: .whitespacesAndNewlines))
  }

  func start(completion: @escaping (ServerState) -> Void) {
    queue.async {
      let result = self.runLauncher("serve")
      let state = ServerController.parse(result.output, status: result.status, fallbackLog: self.settings.logFile.path)
      switch state {
      case .started, .own: self.owned = true
      default: self.owned = false
      }
      DispatchQueue.main.async { completion(state) }
    }
  }

  func stopIfOwned() {
    queue.sync {
      guard owned else { return }
      let result = runLauncher("stop")
      owned = false
      emit("server stop \(result.status)")
    }
  }
}

final class StatusView: NSView {
  private let spinner = NSProgressIndicator()
  private let title = NSTextField(labelWithString: "")
  private let detail = NSTextField(wrappingLabelWithString: "")
  private let buttons = NSStackView()
  var onOpenLog: (() -> Void)?
  var onRetry: (() -> Void)?

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    spinner.style = .spinning
    spinner.controlSize = .regular
    title.font = .systemFont(ofSize: 15, weight: .medium)
    title.alignment = .center
    detail.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
    detail.textColor = .secondaryLabelColor
    detail.alignment = .left
    detail.maximumNumberOfLines = 12
    detail.preferredMaxLayoutWidth = 560
    let log = NSButton(title: "Log öffnen", target: self, action: #selector(openLog))
    let retry = NSButton(title: "Erneut versuchen", target: self, action: #selector(retry))
    retry.keyEquivalent = "\r"
    buttons.orientation = .horizontal
    buttons.spacing = 12
    buttons.addArrangedSubview(log)
    buttons.addArrangedSubview(retry)
    let stack = NSStackView(views: [spinner, title, detail, buttons])
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 14
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerXAnchor.constraint(equalTo: centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: centerYAnchor),
      stack.widthAnchor.constraint(lessThanOrEqualToConstant: 600)
    ])
  }

  required init?(coder: NSCoder) {
    fatalError()
  }

  var background: NSColor = cockpitDark {
    didSet { needsDisplay = true }
  }

  override var wantsUpdateLayer: Bool { true }

  override func updateLayer() {
    layer?.backgroundColor = background.cgColor
  }

  func showLoading() {
    isHidden = false
    spinner.isHidden = false
    spinner.startAnimation(nil)
    title.stringValue = "Starte Cockpit …"
    detail.isHidden = true
    buttons.isHidden = true
  }

  func showError(_ message: String, detail text: String) {
    isHidden = false
    spinner.stopAnimation(nil)
    spinner.isHidden = true
    title.stringValue = message
    detail.stringValue = text
    detail.isHidden = text.isEmpty
    buttons.isHidden = false
  }

  @objc private func openLog() { onOpenLog?() }
  @objc private func retry() { onRetry?() }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  let settings = Settings.load()
  lazy var server = ServerController(settings: settings)
  var window: NSWindow!
  var webView: WKWebView!
  let status = StatusView(frame: .zero)
  var serverReady = false
  var probed = false
  var signalSources: [DispatchSourceSignal] = []
  var downloads: [ObjectIdentifier: URL] = [:]
  var themeObservers: [NSKeyValueObservation] = []
  var chromeHex = ""
  let zoomSteps: [CGFloat] = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0]

  func applicationWillFinishLaunching(_ notification: Notification) {
    let me = NSRunningApplication.current
    let bundleURL = Bundle.main.bundleURL.standardizedFileURL
    if let id = Bundle.main.bundleIdentifier,
       let other = NSRunningApplication.runningApplications(withBundleIdentifier: id).first(where: {
         $0.processIdentifier != me.processIdentifier && !$0.isTerminated && kill($0.processIdentifier, 0) == 0
           && $0.bundleURL?.standardizedFileURL == bundleURL
       }) {
      emit("already-running \(other.processIdentifier)")
      other.activate(options: [])
      exit(0)
    }
    NSWindow.allowsAutomaticWindowTabbing = false
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    installSignalHandlers()
    NSApp.mainMenu = buildMenu()
    buildWindow()
    if settings.selftest {
      window.orderFrontRegardless()
    } else {
      window.makeKeyAndOrderFront(nil)
      if #available(macOS 14.0, *) {
        NSApp.activate()
      } else {
        NSApp.activate(ignoringOtherApps: true)
      }
    }
    emit("window \(window.windowNumber)")
    startServer()
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    true
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag { window.makeKeyAndOrderFront(nil) }
    return true
  }

  func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
    true
  }

  func applicationWillTerminate(_ notification: Notification) {
    server.stopIfOwned()
    emit("quit")
  }

  private func installSignalHandlers() {
    for sig in [SIGTERM, SIGINT, SIGHUP] {
      signal(sig, SIG_IGN)
      let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
      source.setEventHandler { NSApp.terminate(nil) }
      source.resume()
      signalSources.append(source)
    }
  }

  private func buildWindow() {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = settings.selftest ? .nonPersistent() : .default()
    if #available(macOS 12.3, *) {
      config.preferences.isElementFullscreenEnabled = true
    }
    webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = false
    webView.allowsMagnification = true
    webView.isHidden = true
    webView.underPageBackgroundColor = cockpitDark
    if !settings.selftest {
      let zoom = UserDefaults.standard.double(forKey: "pageZoom")
      if zoom > 0 { webView.pageZoom = CGFloat(zoom) }
    }

    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let size = NSSize(width: min(1440, screen.width * 0.9), height: min(900, screen.height * 0.9))
    window = NSWindow(
      contentRect: NSRect(origin: .zero, size: size),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: false
    )
    window.title = "Agent Cockpit"
    window.minSize = NSSize(width: 720, height: 480)
    window.isRestorable = false
    window.isReleasedWhenClosed = false
    window.tabbingMode = .disallowed
    window.collectionBehavior.insert(.fullScreenPrimary)
    window.delegate = self
    window.center()
    if !settings.selftest {
      window.setFrameAutosaveName("AgentCockpitMainWindow")
    }

    let container = NSView()
    for view in [webView!, status] as [NSView] {
      view.translatesAutoresizingMaskIntoConstraints = false
      container.addSubview(view)
      NSLayoutConstraint.activate([
        view.leadingAnchor.constraint(equalTo: container.leadingAnchor),
        view.trailingAnchor.constraint(equalTo: container.trailingAnchor),
        view.topAnchor.constraint(equalTo: container.topAnchor),
        view.bottomAnchor.constraint(equalTo: container.bottomAnchor)
      ])
    }
    window.contentView = container
    window.titlebarAppearsTransparent = true
    applyChrome(cockpitDark)
    followSystemAppearance()
    themeObservers = [
      NSApp.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
        DispatchQueue.main.async { self?.followSystemAppearance() }
      },
      webView.observe(\.themeColor, options: [.new]) { [weak self] _, _ in
        DispatchQueue.main.async { self?.updateChrome() }
      },
      webView.observe(\.underPageBackgroundColor, options: [.new]) { [weak self] _, _ in
        DispatchQueue.main.async { self?.updateChrome() }
      }
    ]
    status.onOpenLog = { [weak self] in self?.openLog() }
    status.onRetry = { [weak self] in self?.startServer() }
  }

  private func followSystemAppearance() {
    let name = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) ?? .darkAqua
    webView.appearance = NSAppearance(named: name)
    emit("system \(name == .darkAqua ? "dark" : "light")")
  }

  private func updateChrome() {
    guard serverReady, !webView.isHidden else { return }
    applyChrome(webView.themeColor ?? webView.underPageBackgroundColor ?? cockpitDark)
  }

  private func applyChrome(_ color: NSColor) {
    let c = color.srgb
    let dark = c.luminance < 0.4
    window.backgroundColor = c
    window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    status.background = c
    let hex = c.hex
    if hex != chromeHex {
      chromeHex = hex
      emit("theme \(hex) \(dark ? "dark" : "light")")
    }
  }

  private func startServer() {
    serverReady = false
    webView.isHidden = true
    status.showLoading()
    server.start { [weak self] state in self?.serverStarted(state) }
  }

  private func serverStarted(_ state: ServerState) {
    switch state {
    case .started(let pid): emit("server started \(pid)")
    case .own(let pid): emit("server own \(pid)")
    case .external: emit("server external")
    case .failed(let log, let detail):
      emit("server failed \(log)")
      let text = detail.isEmpty ? logTail(log) : detail
      status.showError("Agent Cockpit konnte nicht gestartet werden.", detail: text)
      return
    }
    serverReady = true
    webView.load(URLRequest(url: settings.origin))
  }

  private func logTail(_ path: String) -> String {
    guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { return "Log: \(path)" }
    let lines = text.split(whereSeparator: \.isNewline).suffix(8).joined(separator: "\n")
    return lines + "\n\nLog: \(path)"
  }

  private func openLog() {
    let url = settings.logFile
    if FileManager.default.fileExists(atPath: url.path) {
      NSWorkspace.shared.open(url)
    } else {
      NSWorkspace.shared.open(url.deletingLastPathComponent())
    }
  }

  private func showPage() {
    status.isHidden = true
    webView.isHidden = false
    window.makeFirstResponder(webView)
    updateChrome()
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard let url = webView.url, settings.isCockpit(url) else { return }
    emit("loaded \(url.absoluteString)")
    showPage()
    if settings.selftest && !probed {
      probed = true
      runProbe()
    }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    loadFailed(error)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    loadFailed(error)
  }

  private func loadFailed(_ error: Error) {
    let nsError = error as NSError
    if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
    if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 { return }
    emit("load-failed \(nsError.domain) \(nsError.code)")
    webView.isHidden = true
    status.showError("Cockpit-Seite konnte nicht geladen werden.", detail: "\(nsError.localizedDescription)\n\nLog: \(settings.logFile.path)")
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webView.reload()
  }

  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if navigationAction.shouldPerformDownload {
      decisionHandler(.download)
      return
    }
    guard let url = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    if settings.isCockpit(url) || url.scheme == "about" || url.scheme == "blob" {
      decisionHandler(.allow)
      return
    }
    if navigationAction.navigationType == .linkActivated {
      openExternal(url)
    }
    decisionHandler(.cancel)
  }

  func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    let disposition = (navigationResponse.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
    if !navigationResponse.canShowMIMEType || disposition.lowercased().hasPrefix("attachment") {
      decisionHandler(.download)
    } else {
      decisionHandler(.allow)
    }
  }

  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = navigationAction.request.url {
      if settings.isCockpit(url) {
        webView.load(URLRequest(url: url))
      } else {
        openExternal(url)
      }
    }
    return nil
  }

  private func openExternal(_ url: URL) {
    guard let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) else { return }
    emit("external \(url.absoluteString)")
    if !settings.selftest { NSWorkspace.shared.open(url) }
  }

  func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let alert = NSAlert()
    alert.messageText = message
    alert.beginSheetModal(for: window) { _ in completionHandler() }
  }

  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Abbrechen")
    alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = self
  }

  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
    download.delegate = self
  }

  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
    let dir = settings.downloadDir
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let name = suggestedFilename.isEmpty ? "agent-cockpit-export.txt" : suggestedFilename
    let base = (name as NSString).deletingPathExtension
    let ext = (name as NSString).pathExtension
    var target = dir.appendingPathComponent(name)
    var n = 1
    while FileManager.default.fileExists(atPath: target.path) {
      n += 1
      let candidate = ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)"
      target = dir.appendingPathComponent(candidate)
    }
    downloads[ObjectIdentifier(download)] = target
    completionHandler(target)
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let target = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
    emit("download \(target.path)")
    DistributedNotificationCenter.default().post(name: Notification.Name("com.apple.DownloadFileFinished"), object: target.path)
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    downloads.removeValue(forKey: ObjectIdentifier(download))
    emit("download-failed \(error.localizedDescription)")
    let alert = NSAlert(error: error)
    alert.beginSheetModal(for: window)
  }

  private func runProbe() {
    let script = """
    const root = document.getElementById("root");
    for (let i = 0; i < 100 && !(root && root.childElementCount > 0); i++) await new Promise((r) => setTimeout(r, 50));
    const out = { root: root ? root.childElementCount : -1 };
    const r = await fetch("/api/sessions");
    out.sessions = r.status;
    const body = await r.json();
    out.stream = await new Promise((resolve) => {
      const es = new EventSource("/api/stream");
      const t = setTimeout(() => { es.close(); resolve("timeout"); }, 5000);
      es.onopen = () => { clearTimeout(t); es.close(); resolve("open"); };
      es.onerror = () => { clearTimeout(t); es.close(); resolve("error"); };
    });
    const first = (body.sessions || [])[0];
    if (first) {
      const i = first.key.indexOf("/");
      const a = document.createElement("a");
      a.href = "/api/export/" + encodeURIComponent(first.key.slice(0, i)) + "/" + encodeURIComponent(first.key.slice(i + 1));
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
      out.export = true;
    }
    await new Promise((r) => setTimeout(r, 500));
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", "#faf9f5");
    return JSON.stringify(out);
    """
    webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
      switch result {
      case .success(let value): emit("probe \(value as? String ?? "null")")
      case .failure(let error): emit("probe-failed \(error.localizedDescription)")
      }
    }
  }

  @objc func reloadPage(_ sender: Any?) {
    if serverReady {
      webView.reload()
    } else {
      startServer()
    }
  }

  @objc func zoomIn(_ sender: Any?) { setZoom(zoomSteps.first(where: { $0 > webView.pageZoom + 0.001 }) ?? zoomSteps.last!) }
  @objc func zoomOut(_ sender: Any?) { setZoom(zoomSteps.last(where: { $0 < webView.pageZoom - 0.001 }) ?? zoomSteps.first!) }
  @objc func zoomReset(_ sender: Any?) { setZoom(1.0) }

  private func setZoom(_ value: CGFloat) {
    webView.pageZoom = value
    if !settings.selftest { UserDefaults.standard.set(Double(value), forKey: "pageZoom") }
  }

  private func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command], target: AnyObject? = nil) -> NSMenuItem {
    let it = NSMenuItem(title: title, action: action, keyEquivalent: key)
    it.keyEquivalentModifierMask = mods
    it.target = target
    return it
  }

  private func buildMenu() -> NSMenu {
    let main = NSMenu()
    let name = "Agent Cockpit"

    let appMenu = NSMenu(title: name)
    appMenu.addItem(item("Über \(name)", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), target: NSApp))
    appMenu.addItem(.separator())
    let services = NSMenu(title: "Dienste")
    let servicesItem = item("Dienste", nil)
    servicesItem.submenu = services
    NSApp.servicesMenu = services
    appMenu.addItem(servicesItem)
    appMenu.addItem(.separator())
    appMenu.addItem(item("\(name) ausblenden", #selector(NSApplication.hide(_:)), "h"))
    appMenu.addItem(item("Andere ausblenden", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
    appMenu.addItem(item("Alle einblenden", #selector(NSApplication.unhideAllApplications(_:))))
    appMenu.addItem(.separator())
    appMenu.addItem(item("\(name) beenden", #selector(NSApplication.terminate(_:)), "q"))

    let editMenu = NSMenu(title: "Bearbeiten")
    editMenu.addItem(item("Widerrufen", Selector(("undo:")), "z"))
    editMenu.addItem(item("Wiederholen", Selector(("redo:")), "z", [.command, .shift]))
    editMenu.addItem(.separator())
    editMenu.addItem(item("Ausschneiden", #selector(NSText.cut(_:)), "x"))
    editMenu.addItem(item("Kopieren", #selector(NSText.copy(_:)), "c"))
    editMenu.addItem(item("Einsetzen", #selector(NSText.paste(_:)), "v"))
    editMenu.addItem(item("Alles auswählen", #selector(NSText.selectAll(_:)), "a"))

    let viewMenu = NSMenu(title: "Darstellung")
    viewMenu.addItem(item("Neu laden", #selector(reloadPage(_:)), "r", target: self))
    viewMenu.addItem(.separator())
    viewMenu.addItem(item("Originalgröße", #selector(zoomReset(_:)), "0", target: self))
    viewMenu.addItem(item("Vergrößern", #selector(zoomIn(_:)), "+", target: self))
    let zoomInAlt = item("Vergrößern", #selector(zoomIn(_:)), "=", target: self)
    zoomInAlt.isHidden = true
    zoomInAlt.allowsKeyEquivalentWhenHidden = true
    viewMenu.addItem(zoomInAlt)
    viewMenu.addItem(item("Verkleinern", #selector(zoomOut(_:)), "-", target: self))
    viewMenu.addItem(.separator())
    viewMenu.addItem(item("Vollbild", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))

    let windowMenu = NSMenu(title: "Fenster")
    windowMenu.addItem(item("Im Dock ablegen", #selector(NSWindow.performMiniaturize(_:)), "m"))
    windowMenu.addItem(item("Zoomen", #selector(NSWindow.performZoom(_:))))
    windowMenu.addItem(.separator())
    windowMenu.addItem(item("Alle nach vorne bringen", #selector(NSApplication.arrangeInFront(_:))))
    NSApp.windowsMenu = windowMenu

    for menu in [appMenu, editMenu, viewMenu, windowMenu] {
      let top = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
      top.submenu = menu
      main.addItem(top)
    }
    return main
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
