# Opens PharmaCare Record. Starts the server first if it is not running, and says so plainly if it cannot.
# Used by the desktop icon. Options are for testing: -Port 3999 -NoBrowser -DataDir <folder>
param([int]$Port = 3080, [switch]$NoBrowser, [string]$DataDir = '')

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$url = "http://localhost:$Port"

function Test-App {
  try {
    # 127.0.0.1, not "localhost": Windows PowerShell tries IPv6 first and times out.
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
    return ($r.app -eq 'pharmacare-record')
  } catch { return $false }
}

function Test-PortTaken {
  try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', $Port); $c.Close(); return $true } catch { return $false }
}

function Show-Message([string]$text) {
  if ($NoBrowser) { Write-Output "MESSAGE: $text"; return }
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($text, 'PharmaCare Record', 'OK', 'Warning') | Out-Null
}

if (-not (Test-App)) {
  if (Test-PortTaken) {
    Show-Message "Another program is using port $Port, so PharmaCare Record cannot start. Restart the computer, then try again."
    exit 1
  }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Show-Message "PharmaCare Record needs Node.js, which is not installed on this computer. Install it from nodejs.org (the LTS version), then try again."
    exit 1
  }
  if ($DataDir) { $env:DATA_DIR = $DataDir }
  $env:PORT = "$Port"
  Start-Process -FilePath (Join-Path $root 'scripts\windows\run-server.bat') -WorkingDirectory $root -WindowStyle Minimized
  $up = $false
  for ($i = 0; $i -lt 40 -and -not $up; $i++) { Start-Sleep -Milliseconds 500; $up = Test-App }
  if (-not $up) {
    Show-Message "PharmaCare Record did not start. Open the minimised 'PharmaCare Record server' window on the taskbar to see why, or ask for help."
    exit 1
  }
}

if ($NoBrowser) { Write-Output "RUNNING: $url" } else { Start-Process $url }
