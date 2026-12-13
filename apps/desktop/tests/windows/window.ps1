# Exercise only the installed app's window on a fresh GitHub hosted desktop.
param([Parameter(Mandatory)][int]$ProcessId, [Parameter(Mandatory)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DesktopWindow {
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, int flags);
}
'@

$process = Get-Process -Id $ProcessId
$deadline = [DateTime]::UtcNow.AddSeconds(30)
do {
    Start-Sleep -Milliseconds 250
    $process.Refresh()
    if ($process.HasExited) { throw "Desktop exited with code $($process.ExitCode)" }
    $handle = $process.MainWindowHandle
} until ($handle -ne [IntPtr]::Zero -or [DateTime]::UtcNow -gt $deadline)
if ($handle -eq [IntPtr]::Zero) { throw 'No desktop window' }
[void][DesktopWindow]::ShowWindow($handle, 3)
[void][DesktopWindow]::SetForegroundWindow($handle)
$window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)

function Get-Controls {
    $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition)
}

function Wait-Form([string]$Button, [int]$Fields) {
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    do {
        Start-Sleep -Milliseconds 300
        $controls = @(Get-Controls)
        $inputs = @($controls | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Edit' })
        $action = $controls | Where-Object {
            $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and $_.Current.Name -eq $Button
        } | Select-Object -First 1
        if ($action -and $inputs.Count -eq $Fields -and ($inputs | Where-Object { $_.Current.IsPassword })) {
            Write-Host "PASS Found $Button and $Fields inputs including a password field"
            return $action
        }
    } until ([DateTime]::UtcNow -gt $deadline)
    throw "Expected $Button with $Fields inputs"
}

function Save-Window([string]$Name) {
    Start-Sleep -Milliseconds 300
    $rect = $window.Current.BoundingRectangle
    $bitmap = [System.Drawing.Bitmap]::new([int]$rect.Width, [int]$rect.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $dc = $graphics.GetHdc()
        try {
            $printed = [DesktopWindow]::PrintWindow($handle, $dc, 2)
        } finally { $graphics.ReleaseHdc($dc) }
        $file = Join-Path $OutputDir "$Name.png"
        $bitmap.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
        if (!$printed -or (Get-Item $file).Length -lt 8192) { throw "Empty capture of $Name" }
        Write-Host "PASS Captured $Name ($($bitmap.Width)x$($bitmap.Height))"
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

try {
    $register = Wait-Form 'Sign Up' 2
    Save-Window 'sign-in'
    $invoke = [System.Windows.Automation.InvokePattern]::Pattern
    $register.GetCurrentPattern($invoke).Invoke()
    [void](Wait-Form 'Sign In' 3)
    $language = Get-Controls | Where-Object {
        $_.Current.ControlType.ProgrammaticName -eq 'ControlType.ComboBox' -and $_.Current.Name -eq 'Language'
    } | Select-Object -First 1
    if (!$language) { throw 'Language picker missing' }
    $language.SetFocus()
    if ([DesktopWindow]::GetForegroundWindow() -ne $handle) { throw 'Desktop lost foreground' }
    [System.Windows.Forms.SendKeys]::SendWait('{END}')
    # Windows PowerShell reads scripts without a BOM using the system code page.
    $login = Wait-Form (-join [char[]](0x767B,0x5F55)) 3
    Save-Window 'sign-up-zh'
    $login.GetCurrentPattern($invoke).Invoke()
    [void](Wait-Form (-join [char[]](0x6CE8,0x518C)) 2)
} catch {
    Write-Host "Window: $($process.MainWindowTitle)"
    Get-Controls | Where-Object { $_.Current.ControlType.ProgrammaticName -match 'Button|Edit|Document|ComboBox' } |
        ForEach-Object { Write-Host $_.Current.ControlType.ProgrammaticName $_.Current.Name }
    try { Save-Window 'failure' } catch { Write-Warning $_ }
    throw
}
