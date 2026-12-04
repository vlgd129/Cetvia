using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal static class DesktopTool
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [STAThread]
    private static int Main(string[] args)
    {
        if (!Environment.UserInteractive) return 2;

        try
        {
            if (args.Length == 2 && args[0] == "capture") return Capture(args[1]);
            if (args.Length == 1 && args[0] == "notify") return Notify();
            return 2;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetType().Name);
            return 1;
        }
    }

    private static int Capture(string filename)
    {
        const int perMonitorAwareV2 = -4;
        try { SetProcessDpiAwarenessContext(new IntPtr(perMonitorAwareV2)); }
        catch (EntryPointNotFoundException) { SetProcessDPIAware(); }

        Rectangle bounds = SystemInformation.VirtualScreen;
        if (bounds.Width <= 0 || bounds.Height <= 0) return 2;

        using (var image = new Bitmap(bounds.Width, bounds.Height))
        {
            using (var graphics = Graphics.FromImage(image))
            {
                graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
            }

            using (var output = new FileStream(filename, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                image.Save(output, ImageFormat.Png);
            }
        }
        return 0;
    }

    private static int Notify()
    {
        string text = Environment.GetEnvironmentVariable("CETVIA_NOTIFICATION");
        string name = Environment.GetEnvironmentVariable("CETVIA_MODULE_NAME");
        if (String.IsNullOrWhiteSpace(text) || text.Length > 300 || String.IsNullOrWhiteSpace(name)) return 2;

        using (var icon = new NotifyIcon())
        using (var timer = new Timer())
        {
            icon.Icon = SystemIcons.Information;
            icon.Visible = true;
            icon.ShowBalloonTip(2500, "Cetvia - " + name, text, ToolTipIcon.Info);
            timer.Interval = 3000;
            timer.Tick += delegate { Application.ExitThread(); };
            timer.Start();
            Application.Run();
        }
        return 0;
    }
}
