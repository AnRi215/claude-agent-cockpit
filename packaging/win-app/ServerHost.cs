using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace AgentCockpit;

internal enum ServerKind
{
  Started,
  External,
  PortBusy,
  Failed
}

internal sealed record ServerResult(ServerKind Kind, string Detail = "");

internal sealed class ServerHost : IDisposable
{
  private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMilliseconds(1500) };
  private readonly Settings settings;
  private readonly object gate = new();
  private readonly Queue<string> output = new();
  private IntPtr job = IntPtr.Zero;
  private Process? process;
  private bool stopping;

  public event Action<string>? UnexpectedExit;

  public ServerHost(Settings settings)
  {
    this.settings = settings;
  }

  public bool Owned => process != null;

  public async Task<ServerResult> StartAsync()
  {
    Stop();
    stopping = false;
    if (await HealthyAsync()) return new ServerResult(ServerKind.External);
    if (!PortFree())
    {
      for (var i = 0; i < 8; i++)
      {
        await Task.Delay(250);
        if (await HealthyAsync()) return new ServerResult(ServerKind.External);
      }
      return new ServerResult(ServerKind.PortBusy);
    }

    string exe;
    try
    {
      exe = await Task.Run(EnsureServerExe);
    }
    catch (Exception error)
    {
      HostLog.Write($"extract-failed {error.GetType().Name}");
      return new ServerResult(ServerKind.Failed, $"{error.GetType().Name}: {error.Message}");
    }

    Process started;
    try
    {
      started = Launch(exe);
    }
    catch (Exception error)
    {
      HostLog.Write($"launch-failed {error.GetType().Name}");
      return new ServerResult(ServerKind.Failed, $"{error.GetType().Name}: {error.Message}");
    }
    HostLog.Write($"server launched {started.Id}");

    var deadline = DateTime.UtcNow.AddSeconds(60);
    while (DateTime.UtcNow < deadline)
    {
      if (started.HasExited)
      {
        var code = started.ExitCode;
        ForgetProcess();
        HostLog.Write($"server exited-early {code}");
        var tail = FailureDetail();
        return tail.Contains("EADDRINUSE", StringComparison.Ordinal) ? new ServerResult(ServerKind.PortBusy) : new ServerResult(ServerKind.Failed, tail);
      }
      if (await HealthyAsync())
      {
        _ = Task.Run(CleanOldVersions);
        return new ServerResult(ServerKind.Started);
      }
      await Task.Delay(250);
    }
    Stop();
    HostLog.Write("server timeout");
    return new ServerResult(ServerKind.Failed, FailureDetail());
  }

  public async Task<bool> HealthyAsync()
  {
    try
    {
      using var res = await Http.GetAsync(new Uri(settings.Origin, "api/health"));
      if (!res.IsSuccessStatusCode) return false;
      using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync());
      return doc.RootElement.ValueKind == JsonValueKind.Object
        && doc.RootElement.TryGetProperty("ok", out var ok)
        && ok.ValueKind == JsonValueKind.True;
    }
    catch
    {
      return false;
    }
  }

  private bool PortFree()
  {
    try
    {
      var listener = new TcpListener(IPAddress.Loopback, settings.Port);
      listener.Start();
      listener.Stop();
      return true;
    }
    catch (SocketException)
    {
      return false;
    }
  }

  private string EnsureServerExe()
  {
    var target = settings.ServerExe;
    if (Matches(target))
    {
      HostLog.Write("server reuse");
      return target;
    }
    Directory.CreateDirectory(settings.ServerDir);
    var temp = $"{target}.{Environment.ProcessId}.tmp";
    try
    {
      using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("server.exe.gz")
        ?? throw new InvalidOperationException("server payload missing"))
      using (var gzip = new GZipStream(source, CompressionMode.Decompress))
      using (var file = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20))
      {
        gzip.CopyTo(file, 1 << 20);
      }
      if (!Matches(temp)) throw new InvalidDataException("server payload checksum mismatch");
      File.Move(temp, target, true);
    }
    finally
    {
      try
      {
        if (File.Exists(temp)) File.Delete(temp);
      }
      catch
      {
      }
    }
    HostLog.Write("server extracted");
    return target;
  }

  private bool Matches(string file)
  {
    try
    {
      var info = new FileInfo(file);
      if (!info.Exists || info.Length != settings.ServerSize) return false;
      using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20);
      return Convert.ToHexStringLower(SHA256.HashData(stream)) == settings.ServerSha256;
    }
    catch
    {
      return false;
    }
  }

  private Process Launch(string exe)
  {
    lock (output) output.Clear();
    var info = new ProcessStartInfo(exe)
    {
      UseShellExecute = false,
      CreateNoWindow = true,
      WorkingDirectory = settings.ServerDir,
      RedirectStandardInput = true,
      RedirectStandardOutput = true,
      RedirectStandardError = true,
      StandardOutputEncoding = Encoding.UTF8,
      StandardErrorEncoding = Encoding.UTF8
    };
    info.Environment["COCKPIT_NO_BROWSER"] = "1";
    info.Environment["COCKPIT_PORT"] = settings.Port.ToString(System.Globalization.CultureInfo.InvariantCulture);
    info.Environment["COCKPIT_APP_DIR"] = settings.AppDir;

    var created = CreateJob();
    var started = Process.Start(info) ?? throw new InvalidOperationException("process not started");
    if (!NativeMethods.AssignProcessToJobObject(created, started.Handle))
    {
      var error = Marshal.GetLastWin32Error();
      try
      {
        started.Kill(true);
      }
      catch
      {
      }
      NativeMethods.CloseHandle(created);
      throw new InvalidOperationException($"AssignProcessToJobObject failed ({error})");
    }
    started.StandardInput.Close();
    started.OutputDataReceived += (_, e) => Remember(e.Data);
    started.ErrorDataReceived += (_, e) => Remember(e.Data);
    started.BeginOutputReadLine();
    started.BeginErrorReadLine();
    started.EnableRaisingEvents = true;
    started.Exited += (_, _) => OnExited(started);
    lock (gate)
    {
      job = created;
      process = started;
    }
    return started;
  }

  private static IntPtr CreateJob()
  {
    var handle = NativeMethods.CreateJobObject(IntPtr.Zero, null);
    if (handle == IntPtr.Zero) throw new InvalidOperationException($"CreateJobObject failed ({Marshal.GetLastWin32Error()})");
    var limits = new NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    limits.BasicLimitInformation.LimitFlags = NativeMethods.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!NativeMethods.SetInformationJobObject(handle, NativeMethods.JobObjectExtendedLimitInformation, ref limits, Marshal.SizeOf<NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION>()))
    {
      var error = Marshal.GetLastWin32Error();
      NativeMethods.CloseHandle(handle);
      throw new InvalidOperationException($"SetInformationJobObject failed ({error})");
    }
    return handle;
  }

  private void Remember(string? line)
  {
    if (string.IsNullOrWhiteSpace(line)) return;
    lock (output)
    {
      output.Enqueue(line.Trim());
      while (output.Count > 12) output.Dequeue();
    }
  }

  private void OnExited(Process exited)
  {
    bool expected;
    lock (gate)
    {
      if (!ReferenceEquals(process, exited)) return;
      expected = stopping;
    }
    if (expected) return;
    HostLog.Write($"server exited {SafeExitCode(exited)}");
    ForgetProcess();
    UnexpectedExit?.Invoke(FailureDetail());
  }

  private static string SafeExitCode(Process p)
  {
    try
    {
      return p.ExitCode.ToString(System.Globalization.CultureInfo.InvariantCulture);
    }
    catch
    {
      return "?";
    }
  }

  private void ForgetProcess()
  {
    lock (gate)
    {
      if (job != IntPtr.Zero) NativeMethods.CloseHandle(job);
      job = IntPtr.Zero;
      process?.Dispose();
      process = null;
    }
  }

  public void Stop()
  {
    Process? running;
    IntPtr handle;
    lock (gate)
    {
      running = process;
      handle = job;
      if (running == null && handle == IntPtr.Zero) return;
      stopping = true;
    }
    if (handle != IntPtr.Zero) NativeMethods.TerminateJobObject(handle, 0);
    try
    {
      running?.WaitForExit(3000);
    }
    catch
    {
    }
    HostLog.Write("server stopped");
    ForgetProcess();
  }

  public string FailureDetail()
  {
    var lines = new List<string>();
    try
    {
      if (File.Exists(settings.LogFile))
      {
        using var stream = new FileStream(settings.LogFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        using var reader = new StreamReader(stream, Encoding.UTF8);
        var all = reader.ReadToEnd().Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        lines.AddRange(all.TakeLast(8));
      }
    }
    catch
    {
    }
    if (lines.Count == 0) lines.Add(Strings.Current.NoLog);
    string[] console;
    lock (output) console = output.ToArray();
    if (console.Length > 0)
    {
      lines.Add("");
      lines.AddRange(console.TakeLast(6));
    }
    lines.Add("");
    lines.Add($"Log: {settings.LogFile}");
    return string.Join(Environment.NewLine, lines);
  }

  private void CleanOldVersions()
  {
    try
    {
      foreach (var dir in Directory.GetDirectories(settings.BinRoot))
      {
        if (string.Equals(Path.GetFileName(dir), settings.Version, StringComparison.OrdinalIgnoreCase)) continue;
        try
        {
          Directory.Delete(dir, true);
          HostLog.Write("server old-version-removed");
        }
        catch
        {
        }
      }
    }
    catch
    {
    }
  }

  public void Dispose()
  {
    Stop();
  }
}
