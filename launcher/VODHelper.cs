using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace VODHelperLauncher
{
    static class Program
    {
        private const int Port = 3456;
        private static readonly string BaseUrl = "http://127.0.0.1:" + Port;

        // ---- Win32 Job Object so child Node process always dies if launcher dies ----
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll")]
        private static extern bool SetInformationJobObject(
            IntPtr hJob,
            int JobObjectInfoClass,
            IntPtr lpJobObjectInfo,
            uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll")]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr hObject);

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        // ---- Win32 Window Focus for Single Instance ----
        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        private const int SW_RESTORE = 9;
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

        [STAThread]
        static int Main()
        {
            string appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string serverEntry = Path.Combine(appDir, "server", "index.js");

            if (!File.Exists(serverEntry))
            {
                MessageBox.Show(
                    "Could not find server\\index.js next to VODHelper.exe.\n\nKeep VODHelper.exe inside the vod-helper folder (or use a shortcut to it).",
                    "VOD Helper",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }

            // If VOD Helper is already running, focus existing window or open a new app window
            if (IsServerHealthy())
            {
                if (!FocusExistingAppWindow())
                {
                    LaunchBrowserWindow(appDir, false);
                }
                return 0;
            }

            string nodeExe = FindNodeExecutable(appDir);
            if (string.IsNullOrEmpty(nodeExe))
            {
                MessageBox.Show(
                    "Node.js (node.exe) was not found in runtime\\ or on your PATH.\nRun setup.ps1 or install Node.js 20+ and try again.",
                    "VOD Helper",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }

            IntPtr jobHandle = CreateKillOnCloseJob();
            Process nodeProc = null;

            try
            {
                var nodeStart = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = "\"server\\index.js\"",
                    WorkingDirectory = appDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                nodeStart.EnvironmentVariables["PORT"] = Port.ToString();
                nodeStart.EnvironmentVariables["VOD_HELPER_AUTO_EXIT"] = "1";

                nodeProc = Process.Start(nodeStart);
                if (nodeProc == null)
                {
                    throw new Exception("Failed to launch node.exe");
                }

                if (jobHandle != IntPtr.Zero)
                {
                    AssignProcessToJobObject(jobHandle, nodeProc.Handle);
                }

                // Wait up to 10 seconds for local server to become healthy
                bool ready = false;
                for (int i = 0; i < 100; i++)
                {
                    if (nodeProc.HasExited)
                    {
                        MessageBox.Show(
                            "VOD Helper server exited unexpectedly during startup (exit code " + nodeProc.ExitCode + ").",
                            "VOD Helper",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return 1;
                    }
                    if (IsServerHealthy())
                    {
                        ready = true;
                        break;
                    }
                    Thread.Sleep(100);
                }

                if (!ready)
                {
                    MessageBox.Show(
                        "VOD Helper server did not respond in time on " + BaseUrl + ".",
                        "VOD Helper",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }

                Process browserProc = LaunchBrowserWindow(appDir, true);

                // Wait until either the dedicated app window closes OR the server auto-exits
                while (!nodeProc.HasExited)
                {
                    if (browserProc != null && browserProc.HasExited)
                    {
                        // Give browser 400ms in case it spawned a child renderer, then gracefully stop server
                        Thread.Sleep(400);
                        break;
                    }
                    Thread.Sleep(250);
                }

                // Request clean shutdown so library.json saves immediately
                if (!nodeProc.HasExited)
                {
                    RequestServerShutdown();
                    if (!nodeProc.WaitForExit(2000))
                    {
                        try { nodeProc.Kill(); } catch { }
                    }
                }

                return 0;
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Failed to start VOD Helper:\n\n" + ex.Message,
                    "VOD Helper",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }
            finally
            {
                if (nodeProc != null)
                {
                    try
                    {
                        if (!nodeProc.HasExited) nodeProc.Kill();
                    }
                    catch { }
                    nodeProc.Dispose();
                }
                if (jobHandle != IntPtr.Zero)
                {
                    CloseHandle(jobHandle);
                }
            }
        }

        private static IntPtr CreateKillOnCloseJob()
        {
            IntPtr hJob = CreateJobObject(IntPtr.Zero, null);
            if (hJob == IntPtr.Zero) return IntPtr.Zero;

            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                if (!SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, ptr, (uint)length))
                {
                    CloseHandle(hJob);
                    return IntPtr.Zero;
                }
                return hJob;
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }

        private static bool IsServerHealthy()
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(BaseUrl + "/api/health");
                req.Method = "GET";
                req.Timeout = 500;
                req.ReadWriteTimeout = 500;
                req.Proxy = null;
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    return resp.StatusCode == HttpStatusCode.OK;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void RequestServerShutdown()
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(BaseUrl + "/api/shutdown");
                req.Method = "POST";
                req.ContentLength = 0;
                req.Timeout = 1000;
                req.Proxy = null;
                using (var resp = (HttpWebResponse)req.GetResponse()) { }
            }
            catch { }
        }

        private static bool FocusExistingAppWindow()
        {
            IntPtr found = IntPtr.Zero;
            EnumWindows((hWnd, lParam) =>
            {
                if (!IsWindowVisible(hWnd)) return true;
                var sb = new StringBuilder(256);
                GetWindowText(hWnd, sb, sb.Capacity);
                string title = sb.ToString();
                if (title.Equals("VOD Helper", StringComparison.OrdinalIgnoreCase) ||
                    title.StartsWith("VOD Helper", StringComparison.OrdinalIgnoreCase))
                {
                    found = hWnd;
                    return false;
                }
                return true;
            }, IntPtr.Zero);

            if (found != IntPtr.Zero)
            {
                ShowWindow(found, SW_RESTORE);
                SetForegroundWindow(found);
                return true;
            }
            return false;
        }

        private static string FindNodeExecutable(string appDir)
        {
            // 1. Prefer bundled portable runtime\node.exe if present (portable GitHub Release zip)
            string bundled = Path.Combine(appDir, "runtime", "node.exe");
            if (File.Exists(bundled)) return bundled;

            // 2. Check system PATH
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(';'))
            {
                if (string.IsNullOrWhiteSpace(dir)) continue;
                try
                {
                    string candidate = Path.Combine(dir.Trim(), "node.exe");
                    if (File.Exists(candidate)) return candidate;
                }
                catch { }
            }

            // 3. Common Windows install locations
            string[] fallbacks =
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe"),
                @"C:\nvm4w\nodejs\node.exe"
            };
            foreach (string fb in fallbacks)
            {
                if (File.Exists(fb)) return fb;
            }
            return null;
        }

        private static string FindAppBrowser()
        {
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] candidates =
            {
                Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe")
            };

            foreach (string c in candidates)
            {
                if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
            }
            return null;
        }

        private static Process LaunchBrowserWindow(string appDir, bool dedicatedProfile)
        {
            string browser = FindAppBrowser();
            if (!string.IsNullOrEmpty(browser))
            {
                string profileDir = Path.Combine(appDir, ".vod-helper-data", "app-profile");
                Directory.CreateDirectory(profileDir);

                // Dedicated --user-data-dir ensures the app window runs as its own process
                // so closing the window cleanly shuts down the Node backend!
                string args = "--app=" + BaseUrl +
                              " --window-size=1440,900" +
                              " --no-first-run" +
                              " --no-default-browser-check" +
                              " --disable-background-mode";
                if (dedicatedProfile)
                {
                    args += " --user-data-dir=\"" + profileDir + "\"";
                }

                return Process.Start(new ProcessStartInfo
                {
                    FileName = browser,
                    Arguments = args,
                    UseShellExecute = false
                });
            }

            // Fallback to default browser
            Process.Start(new ProcessStartInfo
            {
                FileName = BaseUrl,
                UseShellExecute = true
            });
            return null;
        }
    }
}
