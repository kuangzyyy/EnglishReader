param(
    [Parameter(Mandatory)][int]$AppProcessId,
    [switch]$SystemDialog,
    [string]$Screenshot
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class VocabularyNativeWindow {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L,T,R,B; }
    [DllImport("user32")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32")] public static extern bool PostMessage(IntPtr hwnd,uint msg,IntPtr w,IntPtr l);
}
'@

$root = [System.Windows.Automation.AutomationElement]::RootElement
$view = [System.Windows.Automation.TreeScope]::Children
$all = [System.Windows.Automation.Condition]::TrueCondition

function Find-Window {
    foreach ($element in $root.FindAll($view, $all)) {
        $window = $element.Current
        if ($SystemDialog -and $window.Name -match '^Microsoft Edge WebView2 - (打印|Print)$') {
            return $element
        }
        if (!$SystemDialog -and $window.ProcessId -eq $AppProcessId -and $window.Name -eq '生词表打印预览') {
            return $element
        }
    }
}

$deadline = (Get-Date).AddSeconds(14)
do {
    $window = Find-Window
    if ($window) { break }
    Start-Sleep -Milliseconds 150
} until ((Get-Date) -ge $deadline)
if (!$window) { throw 'The expected EnglishReader or Windows print window was not found.' }
$title = $window.Current.Name
$hwnd = [IntPtr]$window.Current.NativeWindowHandle

if ($Screenshot) {
    Add-Type -AssemblyName System.Drawing
    $deadline = (Get-Date).AddSeconds(3)
    $print = New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::NameProperty), '打印'
    $printEnglish = New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::NameProperty), 'Print'
    $printName = New-Object System.Windows.Automation.OrCondition $print, $printEnglish
    $buttonType = New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::ControlTypeProperty), ([System.Windows.Automation.ControlType]::Button)
    $printButton = New-Object System.Windows.Automation.AndCondition $printName, $buttonType
    do {
        $button = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $printButton)
        if ($button -and $button.Current.IsEnabled) { break }
        Start-Sleep -Milliseconds 150
    } until ((Get-Date) -ge $deadline)
    $rect = New-Object VocabularyNativeWindow+Rect
    if (![VocabularyNativeWindow]::GetWindowRect($hwnd, [ref]$rect)) { throw 'Cannot read the window bounds.' }
    $bitmap = New-Object System.Drawing.Bitmap(($rect.R - $rect.L), ($rect.B - $rect.T))
    try {
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $dc = $graphics.GetHdc()
        try {
            if (![VocabularyNativeWindow]::PrintWindow($hwnd, $dc, 2)) { throw 'Cannot capture the verified print window.' }
        } finally {
            $graphics.ReleaseHdc($dc)
            $graphics.Dispose()
        }
        $bitmap.Save($Screenshot, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $bitmap.Dispose() }
}

if (![VocabularyNativeWindow]::PostMessage($hwnd, 16, [IntPtr]::Zero, [IntPtr]::Zero)) {
    throw 'Cannot close the verified window.'
}
$deadline = (Get-Date).AddSeconds(6)
do {
    if (!(Find-Window)) { $title; exit 0 }
    Start-Sleep -Milliseconds 150
} until ((Get-Date) -ge $deadline)
throw "The window remained open ($title)."
