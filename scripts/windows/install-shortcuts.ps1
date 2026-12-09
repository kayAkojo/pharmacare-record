# Run once on the pharmacy computer:
#   powershell -ExecutionPolicy Bypass -File scripts\windows\install-shortcuts.ps1
# Adds a "PharmaCare Record" icon to the desktop, and starts the server (minimised) when Windows signs in.
# To undo: delete the two shortcuts it names at the end.

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$shell = New-Object -ComObject WScript.Shell

$desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'PharmaCare Record.lnk'
$s = $shell.CreateShortcut($desktop)
$s.TargetPath = (Get-Command powershell.exe).Source
$s.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$root\scripts\windows\open.ps1`""
$s.WorkingDirectory = $root
$s.IconLocation = "$env:SystemRoot\System32\imageres.dll,76"
$s.Description = 'Open PharmaCare Record (starts it if needed)'
$s.Save()

$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'PharmaCare Record server.lnk'
$t = $shell.CreateShortcut($startup)
$t.TargetPath = "$root\scripts\windows\run-server.bat"
$t.WorkingDirectory = $root
$t.WindowStyle = 7   # minimised
$t.Description = 'Starts the PharmaCare Record server when Windows signs in'
$t.Save()

Write-Output "Done. Created:"
Write-Output "  $desktop"
Write-Output "  $startup"
Write-Output "Double-click 'PharmaCare Record' on the desktop to open it. From now on it also starts by itself when you sign in to Windows."
