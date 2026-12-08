using System;
using System.Threading;
using System.Windows.Forms;

namespace AgentCockpit;

internal static class Program
{
  [STAThread]
  private static void Main()
  {
    var settings = Settings.Load();
    HostLog.Init(settings.HostLogFile);
    using var mutex = new Mutex(false, Settings.MutexName);
    bool owns;
    try
    {
      owns = mutex.WaitOne(0);
    }
    catch (AbandonedMutexException)
    {
      owns = true;
    }
    if (!owns)
    {
      HostLog.Write("already-running");
      NativeMethods.AllowSetForegroundWindow(NativeMethods.ASFW_ANY);
      var message = NativeMethods.RegisterWindowMessage(Settings.ActivateMessage);
      if (message != 0) NativeMethods.PostMessage(NativeMethods.HWND_BROADCAST, message, IntPtr.Zero, IntPtr.Zero);
      return;
    }

    try
    {
      ApplicationConfiguration.Initialize();
      Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
      MainForm? form = null;
      Application.ThreadException += (_, e) =>
      {
        HostLog.Write($"error {e.Exception.GetType().Name} in {e.Exception.TargetSite?.DeclaringType?.Name}.{e.Exception.TargetSite?.Name}");
        if (form == null || form.IsShuttingDown || form.IsDisposed) return;
        MessageBox.Show(form, e.Exception.Message, Settings.AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
      };
      HostLog.Write($"start {settings.Version} port {settings.Port}");
      form = new MainForm(settings);
      Application.Run(form);
    }
    finally
    {
      mutex.ReleaseMutex();
    }
  }
}
