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
    [DllImport("user32")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);

    public static string Drop(IntPtr target, string path) {
        Rect targetRect;
        if (!GetWindowRect(target, out targetRect)) throw new InvalidOperationException("Target window is unavailable");
        var start = new Point(targetRect.Left + 28, targetRect.Top + 45);
        var finish = new Point((targetRect.Left + targetRect.Right) / 2, (targetRect.Top + targetRect.Bottom) / 2);
        DragDropEffects effect = DragDropEffects.None;
        int dropPoint = 0;
        string phase = "source window not shown";
        SetWindowPos(target, new IntPtr(-1), 0, 0, 0, 0, 0x43);
        SetForegroundWindow(target);
        try {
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
                    bool targetHit = GetAncestor(WindowFromPoint(new HitPoint { X = finish.X, Y = finish.Y }), 2) == target;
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
            SetWindowPos(target, new IntPtr(-2), 0, 0, 0, 0, 0x43);
        }
        if (Volatile.Read(ref dropPoint) != 1) throw new InvalidOperationException("The dragged file did not reach the EnglishReader window: " + phase);
        return effect.ToString();
    }
}
'@

$target = (Get-Process -Id $AppProcessId).MainWindowHandle
$effect = [ReaderDropTest]::Drop($target, (Resolve-Path -LiteralPath $DocumentPath).Path)
if ($effect -ne 'Copy') { throw "Expected an OLE copy drop, got $effect" }
