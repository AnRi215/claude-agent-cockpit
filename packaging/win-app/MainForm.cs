using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace AgentCockpit;

internal sealed class MainForm : Form
{
#if DEBUG
  private static readonly bool DevTools = true;
#else
  private static readonly bool DevTools = false;
#endif

  private const string DownloadUrl = "https://developer.microsoft.com/microsoft-edge/webview2/";
  private static readonly Color CockpitDark = Color.FromArgb(0x16, 0x15, 0x14);
  private static readonly Color CockpitLight = Color.FromArgb(0xfa, 0xf9, 0xf5);
  private static readonly double[] ZoomSteps = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0];
  private static readonly HashSet<string> MenuKeep = ["undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "copyLinkLocation", "emoji"];

  private const string ThemeScript = """
    (() => {
      if (window.top !== window || !window.chrome || !window.chrome.webview) return;
      let last = "";
      const send = () => {
        const meta = document.querySelector('meta[name="theme-color"]');
        const color = meta ? meta.getAttribute("content") || "" : "";
        if (color && color !== last) {
          last = color;
          window.chrome.webview.postMessage({ type: "theme", color });
        }
      };
      const start = () => {
        send();
        new MutationObserver(send).observe(document.head, { subtree: true, childList: true, attributes: true, attributeFilter: ["content"] });
      };
      if (document.head) start();
      else document.addEventListener("DOMContentLoaded", start, { once: true });
    })();
    """;

  private const string ProbeScript = """
    (async () => {
      const out = {};
      try {
        const root = document.getElementById("root");
        for (let i = 0; i < 100 && !(root && root.childElementCount > 0); i++) await new Promise((r) => setTimeout(r, 50));
        out.root = root ? root.childElementCount : -1;
        const r = await fetch("/api/sessions");
        out.sessions = r.status;
        await r.json();
        out.stream = await new Promise((resolve) => {
          const es = new EventSource("/api/stream");
          const t = setTimeout(() => { es.close(); resolve("timeout"); }, 5000);
          es.onopen = () => { clearTimeout(t); es.close(); resolve("open"); };
          es.onerror = () => { clearTimeout(t); es.close(); resolve("error"); };
        });
        out.scheme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
        const a = document.createElement("a");
        a.href = "https://example.com/selftest";
        a.target = "_blank";
        document.body.appendChild(a);
        a.click();
        a.remove();
        await new Promise((r) => setTimeout(r, 300));
        document.querySelector('meta[name="theme-color"]')?.setAttribute("content", "#faf9f5");
      } catch (e) {
        out.error = String(e);
      }
      window.chrome.webview.postMessage({ type: "probe", result: out });
    })();
    """;

  private enum Fullscreen
  {
    None,
    Page,
    User
  }

  private readonly Settings settings;
  private readonly ServerHost server;
  private readonly Strings text = Strings.Current;
  private readonly Panel webHost = new() { Dock = DockStyle.Fill, Visible = false };
  private readonly Label status = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, UseMnemonic = false };
  private readonly int activateMessage;
  private readonly HashSet<ulong> ownNavigations = [];
  private CoreWebView2Environment? environment;
  private CoreWebView2Controller? controller;
  private CoreWebView2? core;
  private Task<bool>? webViewReady;
  private bool serverReady;
  private bool starting;
  private bool closing;
  private bool pageThemed;
  private bool probed;
  private Color chrome = CockpitDark;
  private string chromeHex = "";
  private double zoom = 1.0;
  private FormWindowState lastState = FormWindowState.Normal;
  private Fullscreen fullscreen = Fullscreen.None;
  private Rectangle preBounds;
  private FormWindowState preState = FormWindowState.Normal;

  public MainForm(Settings settings)
  {
    this.settings = settings;
    server = new ServerHost(settings);
    server.UnexpectedExit += detail =>
    {
      // Raised on a thread-pool thread: the handle can go away between the check and the call.
      try
      {
        if (IsHandleCreated && !closing) BeginInvoke(() => ServerLost(detail));
      }
      catch (Exception error) when (error is InvalidOperationException or ObjectDisposedException)
      {
      }
    };
    activateMessage = NativeMethods.RegisterWindowMessage(Settings.ActivateMessage);

    Text = Settings.AppName;
    AutoScaleMode = AutoScaleMode.Dpi;
    KeyPreview = true;
    status.Font = new Font("Segoe UI", 11f, FontStyle.Regular, GraphicsUnit.Point);
    status.Text = text.Starting;
    Controls.Add(webHost);
    Controls.Add(status);
    using (var ico = typeof(MainForm).Assembly.GetManifestResourceStream("app.ico"))
    {
      if (ico != null) Icon = new Icon(ico);
    }
    webHost.Resize += (_, _) => SyncBounds();
    ApplyChrome(SystemIsDark() ? CockpitDark : CockpitLight);
    RestorePlacement();
  }

  private int Px(int logical) => (int)Math.Round(logical * DeviceDpi / 96.0);

  private void RestorePlacement()
  {
    StartPosition = FormStartPosition.Manual;
    MinimumSize = new Size(Px(720), Px(480));
    var saved = settings.Selftest ? null : SavedWindow.Load(settings.StateFile);
    var area = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1440, 900);
    Rectangle rect;
    if (saved != null && OnScreen(new Rectangle(saved.Left, saved.Top, saved.Width, saved.Height)))
    {
      rect = new Rectangle(saved.Left, saved.Top, Math.Max(saved.Width, MinimumSize.Width), Math.Max(saved.Height, MinimumSize.Height));
    }
    else
    {
      var w = Math.Min(Px(1440), area.Width * 9 / 10);
      var h = Math.Min(Px(900), area.Height * 9 / 10);
      rect = new Rectangle(area.X + (area.Width - w) / 2, area.Y + (area.Height - h) / 2, w, h);
    }
    Bounds = rect;
    if (saved?.Maximized == true)
    {
      WindowState = FormWindowState.Maximized;
      lastState = FormWindowState.Maximized;
    }
    if (saved != null && saved.Zoom >= ZoomSteps[0] && saved.Zoom <= ZoomSteps[^1]) zoom = saved.Zoom;
  }

  private static bool OnScreen(Rectangle r)
  {
    var caption = new Rectangle(r.X, r.Y, r.Width, Math.Min(r.Height, 40));
    return Screen.AllScreens.Any(s =>
    {
      var hit = Rectangle.Intersect(s.WorkingArea, caption);
      return hit.Width >= 120 && hit.Height >= 20;
    });
  }

  private void SavePlacement()
  {
    if (settings.Selftest) return;
    Rectangle bounds;
    bool maximized;
    if (fullscreen != Fullscreen.None)
    {
      bounds = preBounds;
      maximized = preState == FormWindowState.Maximized;
    }
    else
    {
      bounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
      maximized = WindowState == FormWindowState.Maximized || (WindowState == FormWindowState.Minimized && lastState == FormWindowState.Maximized);
    }
    new SavedWindow { Left = bounds.X, Top = bounds.Y, Width = bounds.Width, Height = bounds.Height, Maximized = maximized, Zoom = zoom }.Save(settings.StateFile);
  }

  protected override void OnHandleCreated(EventArgs e)
  {
    base.OnHandleCreated(e);
    ApplyTitleBar();
  }

  protected override void OnDpiChanged(DpiChangedEventArgs e)
  {
    base.OnDpiChanged(e);
    MinimumSize = new Size(Px(720), Px(480));
  }

  protected override void OnShown(EventArgs e)
  {
    base.OnShown(e);
    HostLog.Write("window");
    webViewReady = InitWebViewAsync();
    Restart();
  }

  /* Every start from an event handler goes through here, so no exception reaches an async void method raw. */
  private async Task StartGuardedAsync()
  {
    try
    {
      await StartAsync();
    }
    catch (Exception error)
    {
      HostLog.Write($"start-error {error.GetType().Name}");
      if (closing) return;
      starting = false;
      ShowStatus();
      if (AskRetry(text.StartFailed, $"{error.GetType().Name}: {error.Message}\n\n{server.FailureDetail()}", true)) await StartGuardedAsync();
      else Close();
    }
  }

  private async void Restart()
  {
    try
    {
      await StartGuardedAsync();
    }
    catch (Exception error)
    {
      HostLog.Write($"restart-error {error.GetType().Name}");
    }
  }

  protected override void OnResize(EventArgs e)
  {
    base.OnResize(e);
    if (WindowState != FormWindowState.Minimized) lastState = WindowState;
    if (controller != null) controller.IsVisible = WindowState != FormWindowState.Minimized && webHost.Visible;
  }

  protected override void OnMove(EventArgs e)
  {
    base.OnMove(e);
    controller?.NotifyParentWindowPositionChanged();
  }

  protected override void OnActivated(EventArgs e)
  {
    base.OnActivated(e);
    if (controller != null && webHost.Visible) controller.MoveFocus(CoreWebView2MoveFocusReason.Programmatic);
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    if (HandleKey(e.KeyCode, e.Control, e.Alt, false)) e.Handled = true;
    base.OnKeyDown(e);
  }

  protected override void OnFormClosing(FormClosingEventArgs e)
  {
    closing = true;
    SavePlacement();
    server.Stop();
    HostLog.Write("quit");
    base.OnFormClosing(e);
  }

  protected override void OnFormClosed(FormClosedEventArgs e)
  {
    var closingController = controller;
    controller = null;
    core = null;
    try
    {
      closingController?.Close();
    }
    catch
    {
    }
    base.OnFormClosed(e);
  }

  public bool IsShuttingDown => closing;

  protected override void WndProc(ref Message m)
  {
    if (activateMessage != 0 && m.Msg == activateMessage)
    {
      ActivateFromSecondInstance();
      return;
    }
    if (m.Msg == NativeMethods.WM_SETTINGCHANGE && m.LParam != IntPtr.Zero && Marshal.PtrToStringUni(m.LParam) == "ImmersiveColorSet" && !pageThemed)
    {
      ApplyChrome(SystemIsDark() ? CockpitDark : CockpitLight);
    }
    base.WndProc(ref m);
  }

  private void ActivateFromSecondInstance()
  {
    if (WindowState == FormWindowState.Minimized) WindowState = lastState;
    Show();
    Activate();
    NativeMethods.SetForegroundWindow(Handle);
    HostLog.Write("activated");
  }

  private async Task<bool> InitWebViewAsync()
  {
    string? version = null;
    try
    {
      version = CoreWebView2Environment.GetAvailableBrowserVersionString();
    }
    catch (WebView2RuntimeNotFoundException)
    {
    }
    catch (Exception error)
    {
      HostLog.Write($"webview2-probe {error.GetType().Name}");
    }
    if (string.IsNullOrEmpty(version))
    {
      HostLog.Write("webview2 missing");
      ShowRuntimeMissing();
      return false;
    }
    HostLog.Write($"webview2 {version}");
    try
    {
      Directory.CreateDirectory(settings.WebViewDataDir);
      environment ??= await CoreWebView2Environment.CreateAsync(null, settings.WebViewDataDir, new CoreWebView2EnvironmentOptions());
      controller = await environment.CreateCoreWebView2ControllerAsync(webHost.Handle);
    }
    catch (Exception error)
    {
      HostLog.Write($"webview2-failed {error.GetType().Name}");
      ShowMessage(text.WebViewFailed, $"{error.GetType().Name}: {error.Message}");
      return false;
    }
    core = controller.CoreWebView2;
    await ConfigureAsync(controller, core);
    return true;
  }

  private async Task ConfigureAsync(CoreWebView2Controller c, CoreWebView2 w)
  {
    c.DefaultBackgroundColor = chrome;
    c.ZoomFactor = zoom;
    c.Bounds = webHost.ClientRectangle;
    c.IsVisible = webHost.Visible;
    c.AcceleratorKeyPressed += OnAcceleratorKey;
    c.ZoomFactorChanged += (_, _) =>
    {
      if (controller != null) zoom = controller.ZoomFactor;
    };

    var s = w.Settings;
    s.AreDevToolsEnabled = DevTools;
    s.AreBrowserAcceleratorKeysEnabled = DevTools;
    s.AreDefaultContextMenusEnabled = true;
    s.AreDefaultScriptDialogsEnabled = true;
    s.AreHostObjectsAllowed = false;
    s.IsBuiltInErrorPageEnabled = false;
    s.IsGeneralAutofillEnabled = false;
    s.IsPasswordAutosaveEnabled = false;
    s.IsStatusBarEnabled = false;
    s.IsSwipeNavigationEnabled = false;
    s.IsWebMessageEnabled = true;
    s.IsZoomControlEnabled = true;

    w.NavigationStarting += OnNavigationStarting;
    w.FrameNavigationStarting += OnFrameNavigationStarting;
    w.NewWindowRequested += OnNewWindowRequested;
    w.NavigationCompleted += OnNavigationCompleted;
    w.ContainsFullScreenElementChanged += OnFullScreenElementChanged;
    w.ProcessFailed += OnProcessFailed;
    w.ContextMenuRequested += OnContextMenuRequested;
    w.WebMessageReceived += OnWebMessage;
    w.DocumentTitleChanged += (_, _) => Text = Settings.AppName;
    await w.AddScriptToExecuteOnDocumentCreatedAsync(ThemeScript);
  }

  private async Task StartAsync()
  {
    if (starting || closing) return;
    starting = true;
    try
    {
      serverReady = false;
      ShowStatus();
      var result = server.StartAsync();
      var ready = await (webViewReady ??= InitWebViewAsync());
      var outcome = await result;
      if (closing) return;
      // Died after the health check, while the web view was still getting ready.
      if (outcome.Kind == ServerKind.Started && !server.Owned) outcome = new ServerResult(ServerKind.Failed, server.FailureDetail());
      if (!ready)
      {
        Close();
        return;
      }
      switch (outcome.Kind)
      {
        case ServerKind.Started:
          HostLog.Write("server started");
          break;
        case ServerKind.External:
          HostLog.Write("server external");
          break;
        case ServerKind.PortBusy:
          HostLog.Write("server port-busy");
          starting = false;
          if (AskRetry(text.PortBusy(settings.Port), text.PortBusyDetail(settings.Port), false)) await StartAsync();
          else Close();
          return;
        default:
          HostLog.Write("server failed");
          starting = false;
          if (AskRetry(text.StartFailed, outcome.Detail, true)) await StartAsync();
          else Close();
          return;
      }
      serverReady = true;
      core!.Navigate(settings.Origin.ToString());
    }
    finally
    {
      starting = false;
    }
  }

  private void ServerLost(string detail)
  {
    // Before serverReady the running StartAsync sees the loss itself (server.Owned) and asks.
    if (closing || starting || !serverReady) return;
    serverReady = false;
    ShowStatus();
    if (AskRetry(text.ServerStopped, detail, true)) Restart();
    else Close();
  }

  private void ShowStatus()
  {
    webHost.Visible = false;
    if (controller != null) controller.IsVisible = false;
    status.Text = text.Starting;
    status.Visible = true;
  }

  private void ShowPage()
  {
    status.Visible = false;
    webHost.Visible = true;
    if (controller == null) return;
    controller.IsVisible = WindowState != FormWindowState.Minimized;
    SyncBounds();
    controller.MoveFocus(CoreWebView2MoveFocusReason.Programmatic);
  }

  private void SyncBounds()
  {
    if (controller != null) controller.Bounds = webHost.ClientRectangle;
  }

  private static Uri? TryUri(string? raw) => Uri.TryCreate(raw, UriKind.Absolute, out var uri) ? uri : null;

  private static bool IsInternal(Uri? uri) => uri != null && (uri.Scheme == "about" || uri.Scheme == "blob");

  private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
  {
    var uri = TryUri(e.Uri);
    if (settings.IsCockpit(uri) || IsInternal(uri))
    {
      ownNavigations.Add(e.NavigationId);
      return;
    }
    e.Cancel = true;
    if (e.IsUserInitiated) OpenExternal(uri);
    else HostLog.Write("blocked");
  }

  private void OnFrameNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
  {
    var uri = TryUri(e.Uri);
    if (settings.IsCockpit(uri) || IsInternal(uri)) return;
    e.Cancel = true;
    HostLog.Write("blocked frame");
  }

  private void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
  {
    e.Handled = true;
    var uri = TryUri(e.Uri);
    if (settings.IsCockpit(uri)) core?.Navigate(uri!.AbsoluteUri);
    else if (e.IsUserInitiated) OpenExternal(uri);
    else HostLog.Write("blocked popup");
  }

  private void OpenExternal(Uri? uri)
  {
    if (uri == null || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeMailto)) return;
    HostLog.Write(settings.Selftest ? $"external {uri.AbsoluteUri}" : "external");
    if (!settings.Selftest) OpenShell(uri.AbsoluteUri);
  }

  private static void OpenShell(string target)
  {
    try
    {
      Process.Start(new ProcessStartInfo(target) { UseShellExecute = true })?.Dispose();
    }
    catch (Exception error)
    {
      HostLog.Write($"open-failed {error.GetType().Name}");
    }
  }

  private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
  {
    if (!ownNavigations.Remove(e.NavigationId)) return;
    if (e.IsSuccess)
    {
      if (!settings.IsCockpit(TryUri(core?.Source))) return;
      HostLog.Write("loaded");
      ShowPage();
      if (controller != null && Math.Abs(controller.ZoomFactor - zoom) > 0.001) controller.ZoomFactor = zoom;
      if (settings.Selftest && !probed)
      {
        probed = true;
        _ = core!.ExecuteScriptAsync(ProbeScript);
      }
      return;
    }
    if (e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
    HostLog.Write($"load-failed {e.WebErrorStatus}");
    if (closing) return;
    ShowStatus();
    if (AskRetry(text.LoadFailed, $"{e.WebErrorStatus} (HTTP {e.HttpStatusCode})\n\nLog: {settings.LogFile}", false)) Restart();
    else Close();
  }

  private void OnProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
  {
    HostLog.Write($"process-failed {e.ProcessFailedKind}");
    if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.RenderProcessExited or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
    {
      core?.Reload();
      return;
    }
    if (e.ProcessFailedKind != CoreWebView2ProcessFailedKind.BrowserProcessExited || closing) return;
    BeginInvoke(() =>
    {
      try
      {
        controller?.Close();
      }
      catch
      {
      }
      controller = null;
      core = null;
      environment = null;
      webViewReady = null;
      ShowStatus();
      if (AskRetry(text.LoadFailed, e.ProcessFailedKind.ToString(), false)) Restart();
      else Close();
    });
  }

  private void OnContextMenuRequested(object? sender, CoreWebView2ContextMenuRequestedEventArgs e)
  {
    if (DevTools) return;
    var items = e.MenuItems;
    for (var i = items.Count - 1; i >= 0; i--)
    {
      if (items[i].Kind != CoreWebView2ContextMenuItemKind.Separator && !MenuKeep.Contains(items[i].Name)) items.RemoveAt(i);
    }
    for (var i = items.Count - 1; i >= 0; i--)
    {
      if (items[i].Kind != CoreWebView2ContextMenuItemKind.Separator) continue;
      if (i == 0 || i == items.Count - 1 || items[i - 1].Kind == CoreWebView2ContextMenuItemKind.Separator) items.RemoveAt(i);
    }
    if (items.Count == 0) e.Handled = true;
  }

  private void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
  {
    if (!settings.IsCockpit(TryUri(e.Source))) return;
    try
    {
      using var doc = JsonDocument.Parse(e.WebMessageAsJson);
      var root = doc.RootElement;
      var type = root.TryGetProperty("type", out var t) ? t.GetString() : null;
      if (type == "theme" && root.TryGetProperty("color", out var c) && TryParseHex(c.GetString(), out var color))
      {
        pageThemed = true;
        ApplyChrome(color);
      }
      else if (type == "probe" && settings.Selftest && root.TryGetProperty("result", out var result))
      {
        HostLog.Write($"probe {result.GetRawText()}");
        _ = FinishSelftestAsync();
      }
    }
    catch (JsonException)
    {
    }
  }

  private async Task FinishSelftestAsync()
  {
    if (core == null) return;
    try
    {
      var args = JsonSerializer.Serialize(new { expression = "document.documentElement.requestFullscreen().then(() => 'ok', (e) => String(e))", userGesture = true, awaitPromise = true, returnByValue = true });
      var reply = await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", args);
      using (var doc = JsonDocument.Parse(reply))
      {
        var value = doc.RootElement.TryGetProperty("result", out var r) && r.TryGetProperty("value", out var v) ? v.ToString() : "?";
        HostLog.Write($"fullscreen-request {value}");
      }
      await Task.Delay(1500);
      HostLog.Write($"fullscreen-window {(FormBorderStyle == FormBorderStyle.None ? "borderless" : "framed")} {Bounds.Width}x{Bounds.Height}");
      await core.ExecuteScriptAsync("document.fullscreenElement && document.exitFullscreen()");
      await Task.Delay(1500);
      HostLog.Write($"fullscreen-window {(FormBorderStyle == FormBorderStyle.None ? "borderless" : "framed")} {Bounds.Width}x{Bounds.Height}");
    }
    catch (Exception error)
    {
      HostLog.Write($"selftest-error {error.GetType().Name} {error.Message}");
    }
    if (Environment.GetEnvironmentVariable("COCKPIT_SELFTEST_EXIT") == "1") Close();
  }

  private static bool TryParseHex(string? raw, out Color color)
  {
    color = Color.Empty;
    if (raw == null) return false;
    var s = raw.Trim();
    if (!s.StartsWith('#')) return false;
    s = s[1..];
    if (s.Length == 3) s = string.Concat(s.Select(ch => $"{ch}{ch}"));
    if (s.Length != 6 || !int.TryParse(s, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var rgb)) return false;
    color = Color.FromArgb((rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff);
    return true;
  }

  private static double Luminance(Color c)
  {
    static double Lin(double v) => v <= 0.03928 ? v / 12.92 : Math.Pow((v + 0.055) / 1.055, 2.4);
    return 0.2126 * Lin(c.R / 255.0) + 0.7152 * Lin(c.G / 255.0) + 0.0722 * Lin(c.B / 255.0);
  }

  private static bool SystemIsDark()
  {
    try
    {
      return Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1) is int value && value == 0;
    }
    catch
    {
      return true;
    }
  }

  private void ApplyChrome(Color color)
  {
    chrome = color;
    var dark = Luminance(color) < 0.4;
    BackColor = color;
    webHost.BackColor = color;
    status.BackColor = color;
    status.ForeColor = dark ? Color.FromArgb(0xe8, 0xe6, 0xe3) : Color.FromArgb(0x29, 0x26, 0x23);
    if (controller != null) controller.DefaultBackgroundColor = color;
    if (IsHandleCreated) ApplyTitleBar();
    var hex = $"#{color.R:x2}{color.G:x2}{color.B:x2}";
    if (hex == chromeHex) return;
    chromeHex = hex;
    HostLog.Write($"theme {hex} {(dark ? "dark" : "light")}");
  }

  private void ApplyTitleBar()
  {
    var dark = Luminance(chrome) < 0.4 ? 1 : 0;
    if (NativeMethods.DwmSetWindowAttribute(Handle, NativeMethods.DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, sizeof(int)) != 0)
    {
      NativeMethods.DwmSetWindowAttribute(Handle, NativeMethods.DWMWA_USE_IMMERSIVE_DARK_MODE_OLD, ref dark, sizeof(int));
    }
    var caption = ColorTranslator.ToWin32(chrome);
    NativeMethods.DwmSetWindowAttribute(Handle, NativeMethods.DWMWA_CAPTION_COLOR, ref caption, sizeof(int));
    var ink = dark == 1 ? 0x00f5f5f5 : 0x00141414;
    NativeMethods.DwmSetWindowAttribute(Handle, NativeMethods.DWMWA_TEXT_COLOR, ref ink, sizeof(int));
  }

  private void OnAcceleratorKey(object? sender, CoreWebView2AcceleratorKeyPressedEventArgs e)
  {
    if (e.KeyEventKind != CoreWebView2KeyEventKind.KeyDown && e.KeyEventKind != CoreWebView2KeyEventKind.SystemKeyDown) return;
    var key = (Keys)e.VirtualKey;
    var mods = ModifierKeys;
    if (key == Keys.Escape && fullscreen == Fullscreen.Page)
    {
      _ = core?.ExecuteScriptAsync("document.fullscreenElement && document.exitFullscreen()");
      return;
    }
    if (HandleKey(key, (mods & Keys.Control) != 0, (mods & Keys.Alt) != 0, e.PhysicalKeyStatus.WasKeyDown != 0)) e.Handled = true;
  }

  private bool HandleKey(Keys key, bool ctrl, bool alt, bool repeat)
  {
    if (alt) return false;
    if (key == Keys.F5 || (ctrl && key == Keys.R))
    {
      if (!repeat) Reload();
      return true;
    }
    if (key == Keys.F11)
    {
      if (!repeat) ToggleUserFullscreen();
      return true;
    }
    if (!ctrl) return false;
    if (key is Keys.Oemplus or Keys.Add)
    {
      SetZoom(ZoomSteps.FirstOrDefault(z => z > zoom + 0.001, ZoomSteps[^1]));
      return true;
    }
    if (key is Keys.OemMinus or Keys.Subtract)
    {
      SetZoom(ZoomSteps.LastOrDefault(z => z < zoom - 0.001, ZoomSteps[0]));
      return true;
    }
    if (key is Keys.D0 or Keys.NumPad0)
    {
      SetZoom(1.0);
      return true;
    }
    return false;
  }

  private void Reload()
  {
    if (serverReady && core != null) core.Reload();
    else _ = StartAsync();
  }

  private void SetZoom(double value)
  {
    zoom = value;
    if (controller != null) controller.ZoomFactor = value;
    HostLog.Write($"zoom {value.ToString("0.00", CultureInfo.InvariantCulture)}");
  }

  private void OnFullScreenElementChanged(object? sender, object e)
  {
    var on = core?.ContainsFullScreenElement == true;
    HostLog.Write($"fullscreen {(on ? "on" : "off")}");
    if (on)
    {
      if (fullscreen == Fullscreen.None) EnterFullscreen(Fullscreen.Page);
    }
    else if (fullscreen == Fullscreen.Page)
    {
      ExitFullscreen();
    }
  }

  private void ToggleUserFullscreen()
  {
    if (core?.ContainsFullScreenElement == true)
    {
      _ = core.ExecuteScriptAsync("document.fullscreenElement && document.exitFullscreen()");
      return;
    }
    if (fullscreen == Fullscreen.None) EnterFullscreen(Fullscreen.User);
    else ExitFullscreen();
  }

  private void EnterFullscreen(Fullscreen owner)
  {
    preState = WindowState == FormWindowState.Minimized ? lastState : WindowState;
    preBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
    fullscreen = owner;
    var screen = Screen.FromHandle(Handle).Bounds;
    WindowState = FormWindowState.Normal;
    FormBorderStyle = FormBorderStyle.None;
    Bounds = screen;
  }

  private void ExitFullscreen()
  {
    fullscreen = Fullscreen.None;
    FormBorderStyle = FormBorderStyle.Sizable;
    Bounds = preBounds;
    if (preState == FormWindowState.Maximized) WindowState = FormWindowState.Maximized;
    ApplyTitleBar();
  }

  private bool AskRetry(string heading, string detail, bool withLog)
  {
    while (true)
    {
      var retry = new TaskDialogButton(text.Retry);
      var log = new TaskDialogButton(text.OpenLog);
      var close = new TaskDialogButton(text.Close);
      var page = new TaskDialogPage
      {
        Caption = Settings.AppName,
        Heading = heading,
        Text = detail,
        Icon = TaskDialogIcon.Error,
        AllowCancel = true,
        SizeToContent = true,
        DefaultButton = retry
      };
      page.Buttons.Add(retry);
      if (withLog) page.Buttons.Add(log);
      page.Buttons.Add(close);
      var choice = TaskDialog.ShowDialog(this, page);
      if (choice == log)
      {
        OpenLog();
        continue;
      }
      return choice == retry;
    }
  }

  private void ShowMessage(string heading, string detail)
  {
    var page = new TaskDialogPage
    {
      Caption = Settings.AppName,
      Heading = heading,
      Text = detail,
      Icon = TaskDialogIcon.Error,
      AllowCancel = true,
      SizeToContent = true
    };
    page.Buttons.Add(new TaskDialogButton(text.Close));
    TaskDialog.ShowDialog(this, page);
  }

  private void ShowRuntimeMissing()
  {
    var open = new TaskDialogButton(text.OpenDownload);
    var page = new TaskDialogPage
    {
      Caption = Settings.AppName,
      Heading = text.RuntimeMissing,
      Text = $"{text.RuntimeMissingDetail}\n<a href=\"{DownloadUrl}\">{DownloadUrl}</a>",
      EnableLinks = true,
      Icon = TaskDialogIcon.Error,
      AllowCancel = true,
      SizeToContent = true,
      DefaultButton = open
    };
    page.LinkClicked += (_, e) => OpenShell(DownloadUrl);
    page.Buttons.Add(open);
    page.Buttons.Add(new TaskDialogButton(text.Close));
    if (TaskDialog.ShowDialog(this, page) == open) OpenShell(DownloadUrl);
  }

  private void OpenLog()
  {
    var file = settings.LogFile;
    if (File.Exists(file)) OpenShell(file);
    else if (Directory.Exists(settings.AppDir)) OpenShell(settings.AppDir);
  }
}
