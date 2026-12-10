param(
    [Parameter(Mandatory)][int]$AppProcessId,
    [Parameter(Mandatory)][string]$FileList,
    [switch]$Save
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class NativePdfPicker {
    public delegate bool Enumerator(IntPtr window, IntPtr context);
    [DllImport("user32")] static extern bool EnumWindows(Enumerator callback, IntPtr context);
    [DllImport("user32")] static extern bool EnumChildWindows(IntPtr parent, Enumerator callback, IntPtr context);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32")] static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder output, int size);
    [DllImport("user32", CharSet=CharSet.Unicode)]
    public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, string text,
        uint flags, uint timeout, out IntPtr result);
    [DllImport("user32")]
    public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    static string ClassName(IntPtr window) {
        var output = new StringBuilder(128);
        GetClassName(window, output, output.Capacity);
        return output.ToString();
    }

    public static IntPtr FindDialog(uint pid) {
        IntPtr result = IntPtr.Zero;
        EnumWindows((window, context) => {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != pid || ClassName(window) != "#32770" || !IsWindowVisible(window)) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }

    public static IntPtr FindChild(IntPtr parent, int id, string className) {
        IntPtr result = IntPtr.Zero;
        EnumChildWindows(parent, (window, context) => {
            if (GetDlgCtrlID(window) != id || ClassName(window) != className) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }
}
'@

$documents = Get-Content -Raw -Encoding UTF8 -LiteralPath $FileList | ConvertFrom-Json
$nameId = if ($Save) { 1001 } else { 1148 }
$deadline = (Get-Date).AddSeconds(12)
do {
    $dialog = [NativePdfPicker]::FindDialog($AppProcessId)
    if ($dialog -ne [IntPtr]::Zero) {
        $nameHandle = [NativePdfPicker]::FindChild($dialog, $nameId, 'Edit')
        $openHandle = [NativePdfPicker]::FindChild($dialog, 1, 'Button')
        if ($nameHandle -ne [IntPtr]::Zero -and $openHandle -ne [IntPtr]::Zero) { break }
    }
    Start-Sleep -Milliseconds 200
} until ((Get-Date) -ge $deadline)

if ($nameHandle -eq [IntPtr]::Zero -or $openHandle -eq [IntPtr]::Zero) { throw 'Windows file dialog fields were not found' }
$text = if ($Save) { [string]($documents | Select-Object -First 1) } else {
    ($documents | ForEach-Object { '"' + $_ + '"' }) -join ' '
}
$messageResult = [IntPtr]::Zero
$sent = [NativePdfPicker]::SendMessageTimeout(
    $nameHandle, 12, [IntPtr]::Zero, $text, 2, 3000, [ref]$messageResult
)
if ($sent -eq [IntPtr]::Zero -or $messageResult -eq [IntPtr]::Zero) { throw 'Could not set the picker file name' }
if (![NativePdfPicker]::PostMessage($dialog, 273, [IntPtr]1, $openHandle)) { throw 'Could not submit the Windows picker' }
