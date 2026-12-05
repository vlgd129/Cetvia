using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyVersion("@@VERSION@@.0")]
[assembly: AssemblyFileVersion("@@VERSION@@.0")]
[assembly: AssemblyProduct("Cetvia")]
[assembly: AssemblyDescription("Cetvia Windows 安装程序")]
internal static class Program
{
    private const string Version = "@@VERSION@@";
    private const string ExpectedZipHash = "@@ZIP_SHA256@@";
    private static Form window;
    private static Label status;
    private static ProgressBar progress;
    private static TextBox location;
    private static Button install;
    private static CheckBox desktopShortcut;
    private static CheckBox launchAfterInstall;
    private static bool installationActive;
    private static bool allowClose;

    [STAThread]
    private static void Main(string[] args)
    {
        AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
        AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);

        if (args.Length == 2 && args[0] == "--install-files-only")
        {
            try
            {
                string destination = Path.GetFullPath(args[1]);
                EnsureNoReparsePath(destination);
                if (destination.Length < 5 || destination == Path.GetPathRoot(destination) || IsRunningFrom(destination) || (Directory.Exists(destination) && !IsEmptyOrLocalOnly(destination) && !IsCetviaFolder(destination)))
                    throw new InvalidOperationException("请选择已退出的 Cetvia 安装目录或专用空目录。");
                InstallPackage(destination);
                Environment.ExitCode = 0;
                Console.WriteLine("{\"status\":\"verified\",\"installFilesOnly\":true}");
            }
            catch (Exception error)
            {
                Console.WriteLine("SMOKE ERROR: " + error.ToString());
                Environment.ExitCode = 1;
            }
            return;
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        BuildWindow();
        Application.Run(window);
    }

    private static void BuildWindow()
    {
        window = new Form();
        window.Text = "Cetvia 安装程序";
        window.ClientSize = new Size(620, 330);
        window.MinimumSize = new Size(620, 330);
        window.MaximumSize = new Size(620, 330);
        window.StartPosition = FormStartPosition.CenterScreen;
        window.Font = new Font("Microsoft YaHei UI", 9F);
        window.FormBorderStyle = FormBorderStyle.FixedDialog;
        window.MaximizeBox = false;
        window.FormClosing += delegate(object sender, FormClosingEventArgs args)
        {
            if (installationActive && !allowClose) args.Cancel = true;
        };

        Label heading = new Label();
        heading.Text = "安装 Cetvia @@VERSION@@";
        heading.Font = new Font("Microsoft YaHei UI", 15F, FontStyle.Bold);
        heading.Location = new Point(28, 23);
        heading.Size = new Size(540, 34);
        window.Controls.Add(heading);

        Label description = new Label();
        description.Text = "选择一个可写入的安装位置。升级时会保留该目录中的 local 个人数据。";
        description.Location = new Point(30, 66);
        description.Size = new Size(560, 30);
        window.Controls.Add(description);

        Label pathLabel = new Label();
        pathLabel.Text = "安装位置";
        pathLabel.Location = new Point(30, 115);
        pathLabel.AutoSize = true;
        window.Controls.Add(pathLabel);

        location = new TextBox();
        location.Location = new Point(30, 140);
        location.Size = new Size(455, 27);
        location.Text = DefaultInstallPath();
        window.Controls.Add(location);

        Button browse = new Button();
        browse.Text = "浏览…";
        browse.Location = new Point(495, 138);
        browse.Size = new Size(92, 30);
        browse.Click += Browse;
        window.Controls.Add(browse);

        desktopShortcut = new CheckBox();
        desktopShortcut.Text = "创建桌面快捷方式";
        desktopShortcut.Checked = true;
        desktopShortcut.Location = new Point(31, 183);
        desktopShortcut.AutoSize = true;
        window.Controls.Add(desktopShortcut);

        launchAfterInstall = new CheckBox();
        launchAfterInstall.Text = "安装完成后启动 Cetvia";
        launchAfterInstall.Checked = true;
        launchAfterInstall.Location = new Point(230, 183);
        launchAfterInstall.AutoSize = true;
        window.Controls.Add(launchAfterInstall);

        progress = new ProgressBar();
        progress.Location = new Point(30, 225);
        progress.Size = new Size(557, 15);
        progress.Style = ProgressBarStyle.Marquee;
        progress.MarqueeAnimationSpeed = 24;
        window.Controls.Add(progress);

        status = new Label();
        status.Text = "安装包会在安装前校验完整性。";
        status.Location = new Point(30, 247);
        status.Size = new Size(557, 25);
        window.Controls.Add(status);

        install = new Button();
        install.Text = "安装";
        install.Location = new Point(480, 277);
        install.Size = new Size(107, 34);
        install.Click += Install;
        window.Controls.Add(install);
        window.AcceptButton = install;
    }

    private static string DefaultInstallPath()
    {
        try
        {
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(UninstallKey))
            {
                object current = key == null ? null : key.GetValue("InstallLocation");
                if (current is string && Directory.Exists((string)current)) return (string)current;
            }
        }
        catch { }

        string existing = Path.Combine("D:\\", "Cetvia");
        if (IsCetviaFolder(existing)) return existing;
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Cetvia");
    }

    private static bool IsCetviaFolder(string folder)
    {
        try
        {
            if (!File.Exists(Path.Combine(folder, "Cetvia.exe")) || !File.Exists(Path.Combine(folder, "manifest.json"))) return false;
            string json = File.ReadAllText(Path.Combine(folder, "manifest.json"), Encoding.UTF8);
            return json.IndexOf("\"product\": \"Cetvia\"", StringComparison.Ordinal) >= 0;
        }
        catch { return false; }
    }

    private static void Browse(object sender, EventArgs args)
    {
        using (FolderBrowserDialog dialog = new FolderBrowserDialog())
        {
            dialog.Description = "选择 Cetvia 的安装文件夹";
            dialog.ShowNewFolderButton = true;
            try { if (Directory.Exists(location.Text)) dialog.SelectedPath = location.Text; }
            catch { }
            if (dialog.ShowDialog(window) == DialogResult.OK) location.Text = dialog.SelectedPath;
        }
    }

    private static void Install(object sender, EventArgs args)
    {
        string destination;
        try
        {
            destination = Path.GetFullPath(location.Text.Trim());
            if (destination.Length < 5 || destination == Path.GetPathRoot(destination)) throw new InvalidOperationException("请选择一个专用文件夹，例如 D:\\Cetvia。不能选择磁盘根目录。 ");
            EnsureNoReparsePath(destination);
            if (Directory.Exists(destination) && !IsEmptyOrLocalOnly(destination) && !IsCetviaFolder(destination))
                throw new InvalidOperationException("目标目录不是已识别的 Cetvia 安装，也不是空目录或仅含 local 的卸载目录。请选择专用的空文件夹。 ");
        }
        catch (Exception error)
        {
            MessageBox.Show(window, error.Message, "安装位置无效", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        if (IsRunningFrom(destination))
        {
            MessageBox.Show(window, "请先从系统托盘退出这个安装目录中的 Cetvia，再重新运行安装程序。", "Cetvia 仍在运行", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        install.Enabled = false;
        location.Enabled = false;
        installationActive = true;
        status.Text = "正在校验并准备安装文件…";
        bool addDesktop = desktopShortcut.Checked;
        bool startWhenReady = launchAfterInstall.Checked;
        ThreadPool.QueueUserWorkItem(delegate
        {
            try
            {
                InstallPackage(destination);
                string registrationProblem = null;
                try { RegisterInstallation(destination, addDesktop); }
                catch (Exception error) { registrationProblem = error.Message; }
                window.BeginInvoke(new MethodInvoker(delegate
                {
                    status.Text = registrationProblem == null
                        ? "安装完成，发行清单校验通过。"
                        : "程序安装和校验已完成，但快捷方式或卸载登记未全部写入。";
                    progress.Style = ProgressBarStyle.Blocks;
                    progress.Value = 100;
                    string completeMessage = "Cetvia @@VERSION@@ 已安装并通过发行清单校验。";
                    if (registrationProblem != null) completeMessage += "\r\n\r\nWindows 快捷方式或卸载登记未全部写入。\r\n" + registrationProblem;
                    if (MessageBox.Show(window, completeMessage, "安装完成", MessageBoxButtons.OK, MessageBoxIcon.Information) == DialogResult.OK)
                    {
                        installationActive = false;
                        allowClose = true;
                        try { if (startWhenReady) StartCetvia(destination); }
                        catch (Exception error) { MessageBox.Show(window, error.Message, "Cetvia 已安装，启动失败", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
                        window.Close();
                    }
                }));
            }
            catch (Exception error)
            {
                window.BeginInvoke(new MethodInvoker(delegate
                {
                    install.Enabled = true;
                    location.Enabled = true;
                    installationActive = false;
                    status.Text = error.Message.Contains("自动恢复未能")
                        ? "安装失败，自动恢复未能完成。请保留错误提示中的备份目录。"
                        : error.Message.Contains("完整恢复")
                            ? "安装失败，已完整恢复升级前的程序文件。"
                            : "安装失败，目标目录尚未更改。";
                    progress.Style = ProgressBarStyle.Blocks;
                    progress.Value = 0;
                    MessageBox.Show(window, error.Message, "Cetvia 安装失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }));
            }
        });
    }

    private static string UninstallKey { get { return @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Cetvia"; } }

    private static bool IsEmptyOrLocalOnly(string folder)
    {
        if (!Directory.Exists(folder)) return true;
        string[] entries = Directory.GetFileSystemEntries(folder);
        if (entries.Length == 0) return true;
        return entries.Length == 1 && String.Equals(Path.GetFileName(entries[0]), "local", StringComparison.OrdinalIgnoreCase) &&
            Directory.Exists(entries[0]);
    }

    private static void UpdateStatus(string value)
    {
        if (window == null || status == null || window.IsDisposed || !window.IsHandleCreated) return;
        try { window.BeginInvoke(new MethodInvoker(delegate { status.Text = value; })); }
        catch (InvalidOperationException) { }
    }

    private static bool IsRunningFrom(string folder)
    {
        foreach (Process process in Process.GetProcessesByName("Cetvia"))
        {
            try
            {
                string image = process.MainModule.FileName;
                if (String.Equals(Path.GetFullPath(Path.GetDirectoryName(image)).TrimEnd(Path.DirectorySeparatorChar),
                    folder.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase)) return true;
            }
            catch { return true; }
            finally { process.Dispose(); }
        }
        return false;
    }

    private static bool IsReparsePoint(string path)
    {
        try { return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0; }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }

    private static void InstallPackage(string destination)
    {
        string normalized = Path.GetFullPath(destination).TrimEnd(Path.DirectorySeparatorChar).ToUpperInvariant();
        using (SHA256 sum = SHA256.Create())
        using (Mutex lease = new Mutex(false, @"Local\CetviaSetup-" + BitConverter.ToString(sum.ComputeHash(Encoding.UTF8.GetBytes(normalized))).Replace("-", "")))
        {
            bool held;
            try { held = lease.WaitOne(0); } catch (AbandonedMutexException) { held = true; }
            if (!held) throw new IOException("该安装目录正在更新。");
            try { InstallFiles(ExtendedPath(destination)); } finally { lease.ReleaseMutex(); }
        }
    }

    private static string ExtendedPath(string folder)
    {
        string full = Path.GetFullPath(folder);
        if (full.StartsWith(@"\\?\", StringComparison.Ordinal)) return full;
        if (full.StartsWith(@"\\", StringComparison.Ordinal)) return @"\\?\UNC\" + full.Substring(2);
        return @"\\?\" + full;
    }

    private static void InstallFiles(string destination)
    {
        string temporary = Path.Combine(Path.GetDirectoryName(destination.TrimEnd(Path.DirectorySeparatorChar)), ".cetvia-install-" + Guid.NewGuid().ToString("N").Substring(0, 10));
        string zipPath = Path.Combine(temporary, "release.zip");
        string extracted = Path.Combine(temporary, "files");
        string backup = Path.Combine(temporary, "backup");
        List<string> installed = new List<string>();
        Dictionary<string, string> replaced = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        bool beganCommit = false;
        bool preserveRecoveryBackup = false;
        EnsureDirectoryPath(temporary);
        try
        {
            using (Stream input = Assembly.GetExecutingAssembly().GetManifestResourceStream("CetviaRelease.zip"))
            {
                if (input == null) throw new InvalidDataException("安装包内没有找到发行 ZIP。 ");
                using (FileStream output = new FileStream(zipPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                using (SHA256 hash = SHA256.Create())
                {
                    byte[] buffer = new byte[1024 * 1024];
                    int count;
                    while ((count = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        hash.TransformBlock(buffer, 0, count, buffer, 0);
                        output.Write(buffer, 0, count);
                    }
                    hash.TransformFinalBlock(new byte[0], 0, 0);
                    string actual = BitConverter.ToString(hash.Hash).Replace("-", "").ToLowerInvariant();
                    if (!String.Equals(actual, ExpectedZipHash, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("安装包完整性校验失败。请重新取得安装程序。 ");
                }
            }

            EnsureDirectoryPath(extracted);
            ExtractSafely(zipPath, extracted);
            Dictionary<string, ReleaseEntry> catalogue = ReadRelease(extracted);

            EnsureNoReparsePath(destination);
            if (!IsEmptyOrLocalOnly(destination) && !IsCetviaFolder(destination))
                throw new InvalidOperationException("目标目录中的文件不属于已识别的 Cetvia 安装。 ");
            EnsureDirectoryPath(destination);

            Dictionary<string, ReleaseEntry> previous = IsCetviaFolder(destination) ? ReadRelease(destination, false) : null;
            string[] files = Directory.GetFiles(extracted, "*", SearchOption.AllDirectories);
            if (files.Length != catalogue.Count) throw new InvalidDataException("发行清单与安装文件数量不一致。");
            Array.Sort(files, StringComparer.OrdinalIgnoreCase);
            EnsureDirectoryPath(backup);
            beganCommit = true;
            if (previous != null)
            {
                foreach (KeyValuePair<string, ReleaseEntry> old in previous)
                {
                    if (catalogue.ContainsKey(old.Key)) continue;
                    string target = SafeCombine(destination, old.Key);
                    EnsureNoReparsePath(target);
                    if (!File.Exists(target)) continue;
                    if (!MatchesFile(target, old.Value)) throw new IOException("旧版程序文件已被修改，请先移出安装目录：" + old.Key);
                    string save = SafeCombine(backup, old.Key);
                    Directory.CreateDirectory(Path.GetDirectoryName(save));
                    File.Move(target, save);
                    replaced.Add(old.Key, save);
                }
            }
            int updateEvery = Math.Max(1, files.Length / 80);
            for (int index = 0; index < files.Length; index++)
            {
                string relative = RelativePath(extracted, files[index]);
                if (IsLocalPath(relative)) throw new InvalidDataException("发行包包含了本机 local 数据目录，已停止安装。 ");
                string target = SafeCombine(destination, relative);
                EnsureParentDirectories(destination, relative);
                if (Directory.Exists(target)) throw new IOException("安装目标中的文件名被目录占用：" + relative);
                if (File.Exists(target))
                {
                    if (IsReparsePoint(target)) throw new IOException("安装目标中的文件是链接：" + relative);
                    if (MatchesFile(target, catalogue[relative])) continue;
                    string backupFile = SafeCombine(backup, relative);
                    Directory.CreateDirectory(Path.GetDirectoryName(backupFile));
                    File.Replace(files[index], target, backupFile);
                    replaced.Add(relative, backupFile);
                }
                else {
                    File.Move(files[index], target);
                    installed.Add(relative);
                }
                ReleaseEntry entry;
                if (!catalogue.TryGetValue(relative, out entry) || !MatchesFile(target, entry))
                    throw new IOException("安装文件校验失败：" + relative);
                if (index == 0 || index % updateEvery == 0 || index == files.Length - 1)
                    UpdateStatus("正在安装 Cetvia 文件… " + (index + 1) + "/" + files.Length);
            }

        }
        catch (Exception installError)
        {
            if (!beganCommit) throw;
            List<string> failures = Rollback(destination, installed, replaced);
            if (failures.Count > 0)
            {
                preserveRecoveryBackup = true;
                throw new InvalidOperationException("安装失败，自动恢复未能完整完成。请保留备份目录：" + backup + "\r\n失败原因：" + String.Join("\r\n", failures.ToArray()), installError);
            }
            throw new InvalidOperationException("安装失败，已完整恢复升级前的程序文件。\r\n" + installError.Message, installError);
        }
        finally
        {
            if (!preserveRecoveryBackup)
            {
                try { Directory.Delete(temporary, true); }
                catch { }
            }
        }
    }

    private static bool IsLocalPath(string relative)
    {
        string first = relative.Split(Path.DirectorySeparatorChar)[0];
        return String.Equals(first, "local", StringComparison.OrdinalIgnoreCase);
    }

    private static string RelativePath(string root, string file)
    {
        string prefix = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        string full = Path.GetFullPath(file);
        if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("安装文件越过临时目录。 ");
        return full.Substring(prefix.Length);
    }

    private static string SafeCombine(string root, string relative)
    {
        if (String.IsNullOrWhiteSpace(relative) || Path.IsPathRooted(relative) || relative.IndexOf(':') >= 0 || relative.IndexOf('\0') >= 0)
            throw new InvalidDataException("安装包中包含无效路径。 ");
        foreach (string part in relative.Split('\\', '/'))
        {
            if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(".", StringComparison.Ordinal) ||
                part.EndsWith(" ", StringComparison.Ordinal) || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                throw new InvalidDataException("安装清单包含无效路径。");
        }
        string full = Path.GetFullPath(Path.Combine(root, relative));
        string prefix = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("安装包路径越出目标目录。 ");
        return full;
    }

    private static void EnsureNoReparsePath(string root)
    {
        string full = Path.GetFullPath(root);
        string driveRoot = Path.GetPathRoot(full);
        string current = driveRoot;
        string remainder = full.Substring(driveRoot.Length);
        foreach (string part in remainder.Split(new char[] { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar }, StringSplitOptions.RemoveEmptyEntries))
        {
            current = Path.Combine(current, part);
            if (IsReparsePoint(current)) throw new IOException("安装路径包含重解析目录：" + current);
        }
    }

    private static void EnsureDirectoryPath(string path)
    {
        string full = Path.GetFullPath(path);
        string current = Path.GetPathRoot(full);
        if (String.IsNullOrEmpty(current)) throw new IOException("目录路径无效：" + path);
        string remainder = full.Substring(current.Length);
        foreach (string part in remainder.Split(new char[] { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar }, StringSplitOptions.RemoveEmptyEntries))
        {
            current = Path.Combine(current, part);
            if (IsReparsePoint(current)) throw new IOException("目录路径包含重解析目录：" + current);
            if (File.Exists(current)) throw new IOException("目录路径被文件占用：" + current);
            if (!Directory.Exists(current)) Directory.CreateDirectory(current);
            if (IsReparsePoint(current)) throw new IOException("目录路径包含重解析目录：" + current);
        }
    }

    private static void EnsureParentDirectories(string root, string relative)
    {
        string parent = Path.GetDirectoryName(SafeCombine(root, relative));
        string basePath = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar);
        string current = basePath;
        string tail = parent.Substring(basePath.Length).TrimStart(Path.DirectorySeparatorChar);
        foreach (string part in tail.Split(new char[] { Path.DirectorySeparatorChar }, StringSplitOptions.RemoveEmptyEntries))
        {
            current = Path.Combine(current, part);
            if (IsReparsePoint(current)) throw new IOException("安装路径包含重解析目录：" + current);
            if (File.Exists(current)) throw new IOException("安装目录被普通文件占用：" + current);
            if (!Directory.Exists(current)) Directory.CreateDirectory(current);
            if (IsReparsePoint(current)) throw new IOException("安装路径包含重解析目录：" + current);
        }
    }

    private static void ExtractSafely(string archivePath, string destination)
    {
        HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        long expanded = 0;
        using (ZipArchive archive = ZipFile.OpenRead(archivePath))
        {
            foreach (ZipArchiveEntry entry in archive.Entries)
            {
                string name = entry.FullName.Replace('\\', '/');
                if (String.IsNullOrEmpty(name) || name.StartsWith("/", StringComparison.Ordinal) || name.IndexOf(':') >= 0)
                    throw new InvalidDataException("ZIP 中包含无效路径。 ");
                string[] parts = name.TrimEnd('/').Split('/');
                foreach (string part in parts)
                {
                    if (String.IsNullOrEmpty(part) || part == "." || part == ".." || part.EndsWith(".", StringComparison.Ordinal) || part.EndsWith(" ", StringComparison.Ordinal))
                        throw new InvalidDataException("ZIP 中包含无效路径。 ");
                }
                if (String.Equals(parts[0], "local", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("ZIP 中不应包含 local 用户数据。 ");
                if (!names.Add(name)) throw new InvalidDataException("ZIP 中包含重复路径：" + name);
                if (((entry.ExternalAttributes >> 16) & 0xF000) == 0xA000)
                    throw new InvalidDataException("ZIP 中包含链接文件：" + name);
                expanded += entry.Length;
                if (expanded > 6L * 1024 * 1024 * 1024) throw new InvalidDataException("安装包展开后过大。 ");

                string relative = name.TrimEnd('/').Replace('/', Path.DirectorySeparatorChar);
                string target = SafeCombine(destination, relative);
                if (name.EndsWith("/", StringComparison.Ordinal))
                {
                    EnsureDirectoryPath(target);
                    continue;
                }

                EnsureDirectoryPath(Path.GetDirectoryName(target));
                using (Stream source = entry.Open())
                using (FileStream output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    byte[] buffer = new byte[128 * 1024];
                    int count;
                    long copied = 0;
                    while ((count = source.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        copied += count;
                        if (copied > entry.Length) throw new InvalidDataException("ZIP 条目长度无效：" + name);
                        output.Write(buffer, 0, count);
                    }
                    if (copied != entry.Length) throw new InvalidDataException("ZIP 条目长度不匹配：" + name);
                }
            }
        }
    }

    private static List<string> Rollback(string destination, List<string> installed, Dictionary<string, string> replaced)
    {
        List<string> failures = new List<string>();
        for (int index = installed.Count - 1; index >= 0; index--)
        {
            try
            {
                string target = SafeCombine(destination, installed[index]);
                EnsureNoReparsePath(Path.GetDirectoryName(target));
                if (File.Exists(target)) File.Delete(target);
                else if (Directory.Exists(target)) throw new IOException("新文件路径被目录占用：" + installed[index]);
            }
            catch (Exception error) { failures.Add("移除新文件 " + installed[index] + "：" + error.Message); }
        }
        foreach (KeyValuePair<string, string> item in replaced)
        {
            try
            {
                string target = SafeCombine(destination, item.Key);
                EnsureNoReparsePath(Path.GetDirectoryName(target));
                EnsureParentDirectories(destination, item.Key);
                File.Copy(item.Value, target, true);
            }
            catch (Exception error) { failures.Add("恢复文件 " + item.Key + "：" + error.Message); }
        }
        return failures;
    }

    public sealed class ReleaseDocument
    {
        public int format { get; set; }
        public string product { get; set; }
        public string productVersion { get; set; }
        public string edition { get; set; }
        public ReleaseEntry[] files { get; set; }
    }

    public sealed class ReleaseEntry
    {
        public string path { get; set; }
        public long size { get; set; }
        public string sha256 { get; set; }
    }

    private static ReleaseDocument ReadDocument(string file)
    {
        JavaScriptSerializer parser = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
        return parser.Deserialize<ReleaseDocument>(File.ReadAllText(file, Encoding.UTF8));
    }

    private static string Sha256(string file)
    {
        using (SHA256 hash = SHA256.Create())
        using (FileStream stream = File.OpenRead(file))
            return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }

    private static bool MatchesFile(string file, ReleaseEntry entry)
    {
        return new FileInfo(file).Length == entry.size && String.Equals(Sha256(file), entry.sha256, StringComparison.OrdinalIgnoreCase);
    }

    private static Dictionary<string, ReleaseEntry> ReadRelease(string folder, bool checkVersion = true)
    {
        string manifest = Path.Combine(folder, "manifest.json");
        string runtime = Path.Combine(folder, "runtime", "dsh-files.json");
        ReleaseDocument release = ReadDocument(manifest);
        if (release == null || release.product != "Cetvia" || (checkVersion && release.productVersion != Version) ||
            release.edition != "release" || release.format != 1 || release.files == null)
            throw new InvalidDataException("无法识别 Cetvia 发行清单。");
        ReleaseDocument catalogue = ReadDocument(runtime);
        if (catalogue == null || catalogue.format != 1 || catalogue.files == null || catalogue.files.Length == 0)
            throw new InvalidDataException("无法识别运行时文件清单。");
        Dictionary<string, ReleaseEntry> entries = new Dictionary<string, ReleaseEntry>(StringComparer.OrdinalIgnoreCase);
        foreach (ReleaseEntry[] group in new[] { release.files, catalogue.files })
        {
            foreach (ReleaseEntry entry in group)
            {
                if (entry == null || entry.path == null || entry.sha256 == null || entry.sha256.Length != 64 || entry.size < 0)
                    throw new InvalidDataException("发行清单中包含无效条目。");
                string relative = entry.path.Replace('/', Path.DirectorySeparatorChar);
                SafeCombine(folder, relative);
                if (IsLocalPath(relative)) throw new InvalidDataException("发行清单包含个人数据目录。");
                entries.Add(relative, entry);
            }
        }
        entries.Add("manifest.json", new ReleaseEntry { size = new FileInfo(manifest).Length, sha256 = Sha256(manifest) });
        return entries;
    }

    private static void RegisterInstallation(string folder, bool addDesktop)
    {
        string uninstallRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Cetvia", "uninstall");
        Directory.CreateDirectory(uninstallRoot);
        string uninstallScript = Path.Combine(uninstallRoot, "Cetvia-" + Guid.NewGuid().ToString("N") + ".ps1");
        File.WriteAllText(uninstallScript, UninstallScript, new UTF8Encoding(true));
        string command = "powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File \"" + uninstallScript + "\" -InstallPath \"" + folder + "\"";

        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            key.SetValue("DisplayName", "Cetvia @@VERSION@@");
            key.SetValue("DisplayVersion", Version);
            key.SetValue("Publisher", "Cetvia Test Publisher");
            key.SetValue("InstallLocation", folder);
            key.SetValue("DisplayIcon", Path.Combine(folder, "Cetvia.exe"));
            key.SetValue("UninstallString", command);
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }

        string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        string group = Path.Combine(programs, "Cetvia");
        Directory.CreateDirectory(group);
        CreateShortcut(Path.Combine(group, "Cetvia.lnk"), Path.Combine(folder, "Cetvia.exe"), "", "Cetvia @@VERSION@@");
        CreateShortcut(Path.Combine(group, "Uninstall Cetvia.lnk"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell\\v1.0\\powershell.exe"),
            "-NoProfile -STA -ExecutionPolicy Bypass -File \"" + uninstallScript + "\" -InstallPath \"" + folder + "\"", "Uninstall Cetvia");
        if (addDesktop)
        {
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            CreateShortcut(Path.Combine(desktop, "Cetvia.lnk"), Path.Combine(folder, "Cetvia.exe"), "", "Cetvia @@VERSION@@");
        }
    }

    private static void CreateShortcut(string linkPath, string target, string arguments, string description)
    {
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType == null) throw new InvalidOperationException("Windows 快捷方式组件不可用。 ");
        object shell = Activator.CreateInstance(shellType);
        object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { linkPath });
        Type shortcutType = shortcut.GetType();
        shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { target });
        shortcutType.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, new object[] { arguments });
        shortcutType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { Path.GetDirectoryName(target) });
        shortcutType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
        shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
        if (shortcut != null) System.Runtime.InteropServices.Marshal.ReleaseComObject(shortcut);
        if (shell != null) System.Runtime.InteropServices.Marshal.ReleaseComObject(shell);
    }

    private static void StartCetvia(string folder)
    {
        Process.Start(new ProcessStartInfo(Path.Combine(folder, "Cetvia.exe")) { WorkingDirectory = folder, UseShellExecute = true });
    }

    private const string UninstallScript = @"
param([Parameter(Mandatory=$true)][string]$InstallPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$root = [IO.Path]::GetFullPath($InstallPath)
if ($root.Length -lt 5 -or $root -eq [IO.Path]::GetPathRoot($root)) { throw '安装目录无效。' }
$rootInfo = New-Object IO.DirectoryInfo($root)
if (!$rootInfo.Exists -or (($rootInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw '安装目录不存在或是链接。' }
$manifestFile = Join-Path $root 'manifest.json'
if (!(Test-Path -LiteralPath $manifestFile -PathType Leaf)) { [Windows.Forms.MessageBox]::Show('找不到 Cetvia 发行清单，未删除文件。','Cetvia 卸载'); exit 1 }
$manifest = Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.product -ne 'Cetvia') { [Windows.Forms.MessageBox]::Show('发行清单不属于 Cetvia，未删除文件。','Cetvia 卸载'); exit 1 }
foreach ($process in Get-Process -Name Cetvia -ErrorAction SilentlyContinue) {
  try { if ([IO.Path]::GetDirectoryName($process.MainModule.FileName).TrimEnd('\') -ieq $root.TrimEnd('\')) { [Windows.Forms.MessageBox]::Show('请先从系统托盘退出此目录中的 Cetvia。','Cetvia 仍在运行'); exit 1 } } catch { }
}
$choice = [Windows.Forms.MessageBox]::Show('卸载 Cetvia 程序文件。local 中的个人数据会保留。继续？','卸载 Cetvia',[Windows.Forms.MessageBoxButtons]::OKCancel,[Windows.Forms.MessageBoxIcon]::Question)
if ($choice -ne [Windows.Forms.DialogResult]::OK) { exit 0 }
$paths = @($manifest.files | ForEach-Object { $_.path })
$runtimePath = Join-Path $root 'runtime/dsh-files.json'
if (Test-Path -LiteralPath $runtimePath) { $paths += (Get-Content -LiteralPath $runtimePath -Raw -Encoding UTF8 | ConvertFrom-Json).files.path }
$paths += 'manifest.json'
if ($root.StartsWith('\\')) { $root = '\\?\UNC\' + $root.Substring(2) } else { $root = '\\?\' + $root }
$directories = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($relative in $paths) {
  if ([string]::IsNullOrWhiteSpace($relative) -or $relative -match '(^|/|\\)\.\.?(/|\\)|:|\x00') { throw '卸载清单包含无效路径。' }
  if (($relative -replace '\\', '/') -match '^(?i)local(?:/|$)') { throw '发行清单不得卸载 local 数据。' }
  $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, ($relative -replace '/', '\')))
  if (!$target.StartsWith($root.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw '卸载路径越出安装目录。' }
  $relativeDirectory = [IO.Path]::GetDirectoryName($target).Substring($root.TrimEnd('\').Length).TrimStart('\')
  $currentDirectory = $root.TrimEnd('\')
  foreach ($part in $relativeDirectory.Split([IO.Path]::DirectorySeparatorChar, [StringSplitOptions]::RemoveEmptyEntries)) {
    $currentDirectory = [IO.Path]::Combine($currentDirectory, $part)
    [void]$directories.Add($currentDirectory)
    if (Test-Path -LiteralPath $currentDirectory) {
      $attributes = (Get-Item -LiteralPath $currentDirectory -Force).Attributes
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw '安装目录包含链接，已停止卸载。' }
    }
  }
  if (Test-Path -LiteralPath $target -PathType Leaf) { Remove-Item -LiteralPath $target -Force }
}
foreach ($directory in $directories | Sort-Object Length -Descending) {
  if ([IO.Directory]::Exists($directory) -and [IO.Directory]::GetFileSystemEntries($directory).Length -eq 0) { [IO.Directory]::Delete($directory, $false) }
}
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Cetvia'
Remove-Item -LiteralPath $registry -Recurse -Force -ErrorAction SilentlyContinue
$programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Cetvia'
if (Test-Path -LiteralPath $programs) { Remove-Item -LiteralPath $programs -Recurse -Force }
$desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Cetvia.lnk'
if (Test-Path -LiteralPath $desktop) { Remove-Item -LiteralPath $desktop -Force }
$scriptToRemove = $PSCommandPath
[Windows.Forms.MessageBox]::Show('Cetvia 已卸载。local 个人数据已保留。','卸载完成') | Out-Null
Remove-Item -LiteralPath $scriptToRemove -Force -ErrorAction SilentlyContinue
";
}
