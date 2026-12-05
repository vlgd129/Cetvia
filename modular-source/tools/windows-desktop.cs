using System;
using System.ComponentModel;
using Microsoft.Win32.SafeHandles;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

internal static class DesktopTool
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string className, string windowName);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongW", SetLastError = true)]
    private static extern int GetWindowLong(IntPtr window, int index);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongW", SetLastError = true)]
    private static extern int SetWindowLong(IntPtr window, int index, int value);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y,
        int width, int height, uint flags);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern IntPtr GetShellWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    private static extern bool GetClientRect(IntPtr window, out Rect bounds);

    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr window, ref Point point);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeProcessHandle handle, uint timeout);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(SafeProcessHandle process, uint flags, StringBuilder imagePath, ref int length);

    [STAThread]
    private static int Main(string[] args)
    {
        if (!Environment.UserInteractive) return 2;

        try
        {
            if (args.Length == 2 && args[0] == "capture") return Capture(args[1]);
            if (args.Length == 1 && args[0] == "notify") return Notify();
            if (args.Length == 3 && args[0] == "watch-fullscreen") return WatchFullscreen(args[1], args[2]);
            if (args.Length == 4 && args[0] == "background-scene")
                return BackgroundScene(args[1], args[2], args[3]);
            return 2;
        }
        catch (Exception error)
        {
            var native = error as Win32Exception;
            if (args.Length > 0 && args[0] == "background-scene" && native != null)
                Console.Error.WriteLine("{0} ({1})", native.Message, native.NativeErrorCode);
            else
                Console.Error.WriteLine(error.GetType().Name);
            return 1;
        }
    }

    private static int BackgroundScene(string title, string handleText, string enginePath)
    {
        const string prefix = "Cetvia-Scene-";
        Guid id;
        long handle;
        if (!title.StartsWith(prefix, StringComparison.Ordinal) ||
            !Guid.TryParseExact(title.Substring(prefix.Length), "D", out id) ||
            !Int64.TryParse(handleText, out handle) || handle <= 0) return 2;

        IntPtr window = FindWindow(null, title);
        if (window == IntPtr.Zero || window.ToInt64() != handle) return 2;
        int pid;
        GetWindowThreadProcessId(window, out pid);
        using (var process = OpenProcess(0x1000, false, pid)) // PROCESS_QUERY_LIMITED_INFORMATION
        {
            // The running engine may be the 32-bit sibling of the CLI we used.
            var image = new StringBuilder(32768);
            int length = image.Capacity;
            if (process.IsInvalid)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "OpenProcess");
            if (!QueryFullProcessImageName(process, 0, image, ref length))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "QueryFullProcessImageName");
            string directory = Path.GetDirectoryName(Path.GetFullPath(enginePath));
            var compare = StringComparer.OrdinalIgnoreCase;
            if (!compare.Equals(image.ToString(), Path.Combine(directory, "wallpaper32.exe")) &&
                !compare.Equals(image.ToString(), Path.Combine(directory, "wallpaper64.exe"))) return 2;
        }

        const int exStyle = -20, toolWindow = 0x80, appWindow = 0x40000;
        const int noActivateStyle = 0x08000000;
        const uint keepPosition = 0x0001 | 0x0002 | 0x0004 | 0x0010; // NOSIZE, NOMOVE, NOZORDER, NOACTIVATE
        const uint hideWindow = 0x0080, showWindow = 0x0040, frameChanged = 0x0020;
        int before = GetWindowLong(window, exStyle);
        int desired = (before & ~appWindow) | toolWindow | noActivateStyle;
        if (before == desired) return 0;
        if (!IsWindowVisible(window)) return 2;

        // Explorer removes an existing taskbar button when the old style is hidden.
        // Show the off-screen surface again without activating it so capture keeps rendering.
        if (!SetWindowPos(window, IntPtr.Zero, 0, 0, 0, 0, keepPosition | hideWindow))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "SetWindowPos(HIDEWINDOW)");
        try
        {
            if (SetWindowLong(window, exStyle, desired) == 0)
            {
                int errorCode = Marshal.GetLastWin32Error();
                if (GetWindowLong(window, exStyle) != desired)
                    throw new Win32Exception(errorCode, "SetWindowLong");
            }
        }
        finally
        {
            if (!SetWindowPos(window, IntPtr.Zero, 0, 0, 0, 0, keepPosition | frameChanged | showWindow))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "SetWindowPos(SHOWWINDOW)");
        }
        return 0;
    }

    private static void EnablePhysicalCoordinates()
    {
        const int perMonitorAwareV2 = -4;
        try { SetProcessDpiAwarenessContext(new IntPtr(perMonitorAwareV2)); }
        catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
    }

    private static bool IsExternalFullscreen(IntPtr window, int owner)
    {
        if (window == IntPtr.Zero || window == GetShellWindow() || !IsWindowVisible(window)) return false;
        int pid;
        if (GetWindowThreadProcessId(window, out pid) == 0 || pid == owner) return false;
        var name = new StringBuilder(128);
        GetClassName(window, name, name.Capacity);
        switch (name.ToString())
        {
            case "Progman": case "WorkerW": case "Shell_TrayWnd": case "Shell_SecondaryTrayWnd": return false;
        }
        Rect client;
        var origin = new Point(0, 0);
        if (!GetClientRect(window, out client) || !ClientToScreen(window, ref origin)) return false;
        var monitor = Screen.FromHandle(window).Bounds;
        // Compare the client area in physical pixels. A maximized window's frame
        // can extend beyond the monitor even though its content stops at the taskbar.
        return origin.X <= monitor.Left && origin.Y <= monitor.Top &&
            origin.X + client.Right >= monitor.Right && origin.Y + client.Bottom >= monitor.Bottom;
    }

    private static int WatchFullscreen(string ownerText, string marker)
    {
        int owner;
        if (!Int32.TryParse(ownerText, out owner) || owner <= 0 ||
            !Path.IsPathRooted(marker) || Path.GetFileName(marker) != "fullscreen-quiet.active") return 2;
        EnablePhysicalCoordinates();
        using (var parent = OpenProcess(0x00100000, false, owner)) // SYNCHRONIZE
        {
            if (parent.IsInvalid) return 2;
            FileStream lease = null;
            bool? previous = null;
            try
            {
                do
                {
                    bool quiet = IsExternalFullscreen(GetForegroundWindow(), owner);
                    if (quiet == previous) continue;
                    if (quiet)
                    {
                        // Windows removes this marker even if the helper is killed.
                        lease = new FileStream(marker, FileMode.CreateNew, FileAccess.Write,
                            FileShare.Read | FileShare.Delete, 1, FileOptions.DeleteOnClose);
                    }
                    else if (lease != null) { lease.Dispose(); lease = null; }
                    Console.WriteLine(quiet ? "1" : "0");
                    previous = quiet;
                } while (WaitForSingleObject(parent, 600) == 0x102); // WAIT_TIMEOUT
            }
            finally { if (lease != null) lease.Dispose(); }
        }
        return 0;
    }

    private static int Capture(string filename)
    {
        EnablePhysicalCoordinates();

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
