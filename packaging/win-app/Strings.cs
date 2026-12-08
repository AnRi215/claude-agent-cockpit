using System.Globalization;

namespace AgentCockpit;

internal sealed class Strings
{
  public required string Starting { get; init; }
  public required string StartFailed { get; init; }
  public required string ServerStopped { get; init; }
  public required string LoadFailed { get; init; }
  public required System.Func<int, string> PortBusy { get; init; }
  public required System.Func<int, string> PortBusyDetail { get; init; }
  public required string RuntimeMissing { get; init; }
  public required string RuntimeMissingDetail { get; init; }
  public required string WebViewFailed { get; init; }
  public required string Retry { get; init; }
  public required string OpenLog { get; init; }
  public required string OpenDownload { get; init; }
  public required string Close { get; init; }
  public required string Details { get; init; }
  public required string NoLog { get; init; }

  public static readonly Strings Current = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "de" ? German() : English();

  private static Strings German() => new()
  {
    Starting = "Starte Cockpit …",
    StartFailed = "Agent Cockpit konnte nicht gestartet werden.",
    ServerStopped = "Der Cockpit-Server wurde unerwartet beendet.",
    LoadFailed = "Cockpit-Seite konnte nicht geladen werden.",
    PortBusy = port => $"Port {port} ist belegt.",
    PortBusyDetail = port => $"Ein anderes Programm nutzt Port {port}. Beende es oder starte das Cockpit mit einem anderen Port: in der Eingabeaufforderung set COCKPIT_PORT=4791 eingeben und die Exe von dort starten.",
    RuntimeMissing = "Microsoft Edge WebView2 Runtime fehlt.",
    RuntimeMissingDetail = "Agent Cockpit braucht die WebView2 Runtime von Microsoft. Sie ist in Windows 11 enthalten und kann hier kostenlos installiert werden:",
    WebViewFailed = "Das Fenster konnte die Weboberfläche nicht starten.",
    Retry = "Erneut versuchen",
    OpenLog = "Log öffnen",
    OpenDownload = "Download-Seite öffnen",
    Close = "Schließen",
    Details = "Details",
    NoLog = "Noch kein Log vorhanden."
  };

  private static Strings English() => new()
  {
    Starting = "Starting cockpit …",
    StartFailed = "Agent Cockpit could not be started.",
    ServerStopped = "The cockpit server stopped unexpectedly.",
    LoadFailed = "The cockpit page could not be loaded.",
    PortBusy = port => $"Port {port} is in use.",
    PortBusyDetail = port => $"Another program uses port {port}. Quit it or start the cockpit on another port: in a command prompt, run set COCKPIT_PORT=4791 and start the exe from there.",
    RuntimeMissing = "Microsoft Edge WebView2 Runtime is missing.",
    RuntimeMissingDetail = "Agent Cockpit needs the WebView2 Runtime from Microsoft. It ships with Windows 11 and can be installed for free here:",
    WebViewFailed = "The window could not start the web view.",
    Retry = "Retry",
    OpenLog = "Open log",
    OpenDownload = "Open download page",
    Close = "Close",
    Details = "Details",
    NoLog = "No log yet."
  };
}
