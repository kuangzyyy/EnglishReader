param(
    [Parameter(Mandatory)][int]$AppProcessId,
    [Parameter(Mandatory)][string]$DocumentPath
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Collections.Specialized;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class ReaderDropTest {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct HitPoint { public int X, Y; }
    [DllImport("user32")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(HitPoint point);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);

    static IntPtr At(Point point) {
        return GetAncestor(WindowFromPoint(new HitPoint { X = point.X, Y = point.Y }), 2);
    }

    static Point? FindDropPoint(IntPtr target, Rectangle bounds) {
        var tested = new System.Collections.Generic.HashSet<IntPtr>();
        foreach (int row in new[] { 2, 1, 3 }) {
            foreach (int column in new[] { 2, 3, 1 }) {
                var point = new Point(bounds.Left + bounds.Width * column / 4, bounds.Top + bounds.Height * row / 4);
                var window = At(point);
                if (window == target) return point;
                if (tested.Add(window)) {
                    uint process;
                    GetWindowThreadProcessId(window, out process);
                    var className = new StringBuilder(128);
                    GetClassName(window, className, className.Capacity);
                    Console.Error.WriteLine("OLE target {0} at {1} was covered by window {2}, process {3}, class {4}", target, point, window, process, className);
                }
            }
        }
        return null;
    }

    static Rectangle VisibleBounds(IntPtr target) {
        Rect rect;
        if (!GetWindowRect(target, out rect)) throw new InvalidOperationException("Target window is unavailable");
        return Rectangle.Intersect(Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom), SystemInformation.VirtualScreen);
    }

    public static string Drop(IntPtr target, string path) {
        Rect targetRect;
        if (!GetWindowRect(target, out targetRect)) throw new InvalidOperationException("Target window is unavailable");
        var bounds = VisibleBounds(target);
        if (bounds.Width < 200 || bounds.Height < 160) throw new InvalidOperationException("The EnglishReader window is outside the visible desktop");
        DragDropEffects effect = DragDropEffects.None;
        int dropPoint = 0;
        string phase = "source window not shown";
        SetWindowPos(target, new IntPtr(-1), 0, 0, 0, 0, 0x43);
        SetForegroundWindow(target);
        try {
        var exposed = FindDropPoint(target, bounds);
        var desktop = Screen.FromRectangle(bounds).WorkingArea;
        foreach (int left in new[] { desktop.Left, desktop.Right - (targetRect.Right - targetRect.Left) }) {
            if (exposed.HasValue) break;
            if (!SetWindowPos(target, new IntPtr(-1), Math.Max(desktop.Left, left), desktop.Top, 0, 0, 0x41)) continue;
            Thread.Sleep(120);
            bounds = VisibleBounds(target);
            exposed = FindDropPoint(target, bounds);
        }
        if (!exposed.HasValue) throw new InvalidOperationException("No visible point in the EnglishReader window is available for the OLE drop");
        var finish = exposed.Value;
        var start = new Point(bounds.Left + 28, bounds.Top + 45);
        using (var source = new Form {
            FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual,
            TopMost = true, ShowInTaskbar = false, Location = start, ClientSize = new Size(55, 30)
        }) {
            source.QueryContinueDrag += (sender, args) => {
                int point = Volatile.Read(ref dropPoint);
                args.Action = args.EscapePressed || point < 0 ? DragAction.Cancel :
                    point > 0 ? DragAction.Drop : DragAction.Continue;
            };
            using (var timer = new System.Windows.Forms.Timer { Interval = 250 }) {
            timer.Tick += (sender, args) => {
                timer.Stop();
                phase = "preparing pointer";
                SetWindowPos(source.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x43);
                SetForegroundWindow(source.Handle);
                if (!SetCursorPos(start.X + 12, start.Y + 12)) { source.Close(); return; }
                mouse_event(2, 0, 0, 0, UIntPtr.Zero);
                var data = new DataObject();
                var files = new StringCollection();
                files.Add(path);
                data.SetFileDropList(files);
                ThreadPool.QueueUserWorkItem(_ => {
                    Thread.Sleep(200);
                    SetCursorPos(start.X + 110, start.Y + 90);
                    Thread.Sleep(150);
                    SetCursorPos(finish.X, finish.Y);
                    Thread.Sleep(350);
                    var actualWindow = At(finish);
                    bool targetHit = actualWindow == target;
                    if (!targetHit) Console.Error.WriteLine("OLE drop at {0} reached window {1} instead of {2}", finish, actualWindow, target);
                    Volatile.Write(ref dropPoint, targetHit ? 1 : -1);
                    mouse_event(4, 0, 0, 0, UIntPtr.Zero);
                });
                phase = "native OLE drag";
                effect = source.DoDragDrop(data, DragDropEffects.Copy);
                phase = "native OLE drag returned " + effect;
                source.Close();
            };
                source.Shown += (sender, args) => timer.Start();
                Application.Run(source);
            }
        }
        } finally {
            SetWindowPos(target, new IntPtr(-2), targetRect.Left, targetRect.Top, 0, 0, 0x41);
        }
        if (Volatile.Read(ref dropPoint) != 1) throw new InvalidOperationException("The dragged file did not reach the EnglishReader window: " + phase);
        return effect.ToString();
    }
}
'@

$target = (Get-Process -Id $AppProcessId).MainWindowHandle
$effect = [ReaderDropTest]::Drop($target, (Resolve-Path -LiteralPath $DocumentPath).Path)
if ($effect -ne 'Copy') { throw "Expected an OLE copy drop, got $effect" }
