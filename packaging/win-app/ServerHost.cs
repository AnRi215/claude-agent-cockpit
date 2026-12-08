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
  private TaskCompletionSource? exitSignal;
  private bool stopping;
  // True while StartAsync waits for the first healthy answer. An exit in that window is reported
  // through StartAsync's result, not through UnexpectedExit, and the Process is not disposed under it.
  private bool launching;

  public event Action<string>? UnexpectedExit;

  public ServerHost(Settings settings)
  {
    this.settings = settings;
  }

  public bool Owned => process != null;

  public async Task<ServerResult> StartAsync()
  {
    try
    {
      return await StartCoreAsync();
    }
    catch (Exception error)
    {
      HostLog.Write($"start-error {error.GetType().Name}");
      try
      {
        Stop();
      }
      catch
      {
      }
      return new ServerResult(ServerKind.Failed, $"{error.GetType().Name}: {error.Message}{Environment.NewLine}{Environment.NewLine}{FailureDetail()}");
    }
    finally
    {
      lock (gate) launching = false;
    }
  }

  private async Task<ServerResult> StartCoreAsync()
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

    var logStart = LogLength();
    var exited = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    Process started;
    lock (gate) launching = true;
    try
    {
      started = Launch(exe, exited);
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
      if (exited.Task.IsCompleted || HasExited(started)) return await EarlyExitAsync(started, logStart);
      if (await HealthyAsync())
      {
        bool died;
        lock (gate)
        {
          launching = false;
          died = exited.Task.IsCompleted;
        }
        if (died)
        {
          // Ours is gone, yet a cockpit answers: another instance won the port.
          await EarlyExitAsync(started, logStart);
          return new ServerResult(ServerKind.External);
        }
        _ = Task.Run(CleanOldVersions);
        return new ServerResult(ServerKind.Started);
      }
      await Task.WhenAny(exited.Task, Task.Delay(250));
    }
    Stop();
    HostLog.Write("server timeout");
    return new ServerResult(ServerKind.Failed, FailureDetail());
  }

  private static bool HasExited(Process p)
  {
    try
    {
      return p.HasExited;
    }
    catch
    {
      // Disposed (window closed meanwhile) or no longer accessible: treat as gone.
      return true;
    }
  }

  private async Task<ServerResult> EarlyExitAsync(Process started, long logStart)
  {
    bool stopped;
    lock (gate) stopped = stopping;
    var code = SafeExitCode(started);
    if (!stopped)
    {
      // Let the redirected output drain so the dialog shows the server's last lines.
      using var drain = new CancellationTokenSource(2000);
      try
      {
        await started.WaitForExitAsync(drain.Token);
      }
      catch
      {
      }
    }
    ForgetProcess(started);
    HostLog.Write($"server exited-early {code}");
    if (stopped) return new ServerResult(ServerKind.Failed, FailureDetail());
    return NewLogText(logStart).Contains("\"code\":\"EADDRINUSE\"", StringComparison.Ordinal)
      ? new ServerResult(ServerKind.PortBusy)
      : new ServerResult(ServerKind.Failed, FailureDetail());
  }

  private long LogLength()
  {
    try
    {
      var info = new FileInfo(settings.LogFile);
      return info.Exists ? info.Length : 0;
    }
    catch
    {
      return 0;
    }
  }

  /* What the server wrote to its log since launch (from the start if the log was rotated meanwhile). */
  private string NewLogText(long from)
  {
    try
    {
      using var stream = new FileStream(settings.LogFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
      var start = stream.Length < from ? 0 : from;
      stream.Seek(Math.Max(start, stream.Length - 65536), SeekOrigin.Begin);
      using var reader = new StreamReader(stream, Encoding.UTF8);
      return reader.ReadToEnd();
    }
    catch
    {
      return "";
    }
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

  private Process Launch(string exe, TaskCompletionSource exited)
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
      exitSignal = exited;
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
    lock (gate)
    {
      if (!ReferenceEquals(process, exited)) return;
      exitSignal?.TrySetResult();
      // During start the waiting StartAsync owns the outcome and disposes the process itself.
      if (stopping || launching) return;
    }
    HostLog.Write($"server exited {SafeExitCode(exited)}");
    ForgetProcess(exited);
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

  private void ForgetProcess(Process? only = null)
  {
    lock (gate)
    {
      if (only != null && !ReferenceEquals(process, only)) return;
      if (job != IntPtr.Zero) NativeMethods.CloseHandle(job);
      job = IntPtr.Zero;
      process?.Dispose();
      process = null;
      exitSignal = null;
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
