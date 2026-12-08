using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;

namespace AgentCockpit;

internal sealed class Settings
{
  public const string AppName = "Agent Cockpit";
  public const int DefaultPort = 4790;
  public const string ServerExeName = "agent-cockpit-server.exe";
  public const string MutexName = "Local\\AgentCockpit.SingleInstance";
  public const string ActivateMessage = "AgentCockpit.Activate";

  public int Port { get; private init; } = DefaultPort;
  public string AppDir { get; private init; } = "";
  public bool Selftest { get; private init; }
  public string Version { get; private init; } = "0.0.0";
  public string ServerSha256 { get; private init; } = "";
  public long ServerSize { get; private init; }

  public string LogFile => Path.Combine(AppDir, "cockpit.log");
  public string HostLogFile => Path.Combine(AppDir, "host.log");
  public string StateFile => Path.Combine(AppDir, "window.json");
  public string BinRoot => Path.Combine(AppDir, "bin");
  public string ServerDir => Path.Combine(BinRoot, Version);
  public string ServerExe => Path.Combine(ServerDir, ServerExeName);
  public string WebViewDataDir => Path.Combine(AppDir, Selftest ? "WebView2-selftest" : "WebView2");
  public Uri Origin { get; private init; } = new($"http://127.0.0.1:{DefaultPort}/");

  public static Settings Load()
  {
    var asm = Assembly.GetExecutingAssembly();
    string Meta(string key) => asm.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(a => a.Key == key)?.Value ?? "";
    var info = asm.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "0.0.0";
    var plus = info.IndexOf('+');
    var port = ParsePort(Environment.GetEnvironmentVariable("COCKPIT_PORT"));
    return new Settings
    {
      Port = port,
      Origin = new Uri($"http://127.0.0.1:{port}/"),
      AppDir = ResolveAppDir(),
      Selftest = Environment.GetEnvironmentVariable("COCKPIT_SELFTEST") == "1",
      Version = plus >= 0 ? info[..plus] : info,
      ServerSha256 = Meta("ServerSha256").ToLowerInvariant(),
      ServerSize = long.TryParse(Meta("ServerSize"), NumberStyles.None, CultureInfo.InvariantCulture, out var size) ? size : -1
    };
  }

  public static int ParsePort(string? raw)
  {
    return int.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var n) && n > 0 && n < 65536 ? n : DefaultPort;
  }

  private static string ResolveAppDir()
  {
    var custom = Environment.GetEnvironmentVariable("COCKPIT_APP_DIR");
    if (!string.IsNullOrEmpty(custom)) return custom;
    var local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
    if (string.IsNullOrEmpty(local)) local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    return Path.Combine(local, AppName);
  }

  public bool IsCockpit(Uri? url)
  {
    if (url == null || url.Scheme != Uri.UriSchemeHttp) return false;
    return (url.Host == "127.0.0.1" || url.Host == "localhost") && url.Port == Port;
  }
}

internal sealed class SavedWindow
{
  public int Left { get; set; }
  public int Top { get; set; }
  public int Width { get; set; }
  public int Height { get; set; }
  public bool Maximized { get; set; }
  public double Zoom { get; set; } = 1.0;

  public static SavedWindow? Load(string file)
  {
    try
    {
      if (!File.Exists(file)) return null;
      var state = JsonSerializer.Deserialize<SavedWindow>(File.ReadAllText(file));
      return state != null && state.Width > 0 && state.Height > 0 ? state : null;
    }
    catch
    {
      return null;
    }
  }

  public void Save(string file)
  {
    try
    {
      Directory.CreateDirectory(Path.GetDirectoryName(file)!);
      File.WriteAllText(file, JsonSerializer.Serialize(this));
    }
    catch
    {
    }
  }
}

internal static class HostLog
{
  private static readonly object Gate = new();
  private static string? file;

  public static void Init(string path)
  {
    try
    {
      Directory.CreateDirectory(Path.GetDirectoryName(path)!);
      if (File.Exists(path) && new FileInfo(path).Length > 1_048_576) File.WriteAllText(path, "");
      file = path;
    }
    catch
    {
      file = null;
    }
  }

  public static void Write(string line)
  {
    var text = $"{DateTime.UtcNow:yyyy-MM-ddTHH:mm:ss.fffZ} {line}";
    lock (Gate)
    {
      try
      {
        Console.Out.WriteLine(text);
        Console.Out.Flush();
      }
      catch
      {
      }
      if (file == null) return;
      try
      {
        File.AppendAllText(file, text + Environment.NewLine);
      }
      catch
      {
      }
    }
  }
}
