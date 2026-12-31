<#
.SYNOPSIS
  Runs MobileBank locally in Docker: Postgres with the demo user, the API, the Expo web app
  and, when infra/docker-compose.yml includes it, Grafana with the dashboard and alerts.

.DESCRIPTION
  Needs only Docker Desktop (Linux containers) and Git. Works in Windows PowerShell 5.1 and
  PowerShell 7. On Windows, run it through scripts\dev.cmd, which works whatever the script
  execution policy is:

    scripts\dev.cmd up              Build and start everything, wait until it is ready, print the URLs.
    scripts\dev.cmd down            Stop everything. The database is kept.
    scripts\dev.cmd reset           Delete the database and start again with only the demo user.
    scripts\dev.cmd logs [service]  Follow the logs of every service, or one (api, web, db, seed, ...).

  Ports and other settings live in infra/.env, which is created on the first run from
  infra/.env.example and gets a random JWT_SECRET.
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [ValidateSet('up', 'down', 'reset', 'logs')]
  [string]$Command = 'up',

  [Parameter(Position = 1)]
  [string]$Service
)

# Native commands report failure through $LASTEXITCODE. 'Stop' would turn docker's progress
# output on stderr into terminating errors in Windows PowerShell 5.1.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version 2.0

$root = Split-Path -Parent $PSScriptRoot
$infra = Join-Path $root 'infra'
$envFile = Join-Path $infra '.env'
$envExample = Join-Path $infra '.env.example'
$composeArgs = @('compose', '-f', (Join-Path $infra 'docker-compose.yml'), '-f', (Join-Path $infra 'docker-compose.dev.yml'))
$onWindows = [System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT
if ($onWindows) { $self = 'scripts\dev.cmd' } else { $self = 'pwsh scripts/dev.ps1' }

# Host ports the stack publishes: compose service, infra/.env setting, default, description.
$publishedPorts = @(
  @{ Service = 'db'; Setting = 'DB_PORT'; Default = '5432'; Name = 'Postgres' },
  @{ Service = 'api'; Setting = 'API_PORT'; Default = '4000'; Name = 'API' },
  @{ Service = 'web'; Setting = 'WEB_PORT'; Default = '8081'; Name = 'web app' },
  @{ Service = 'grafana'; Setting = 'GRAFANA_PORT'; Default = '3000'; Name = 'Grafana' }
)

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }

function Stop-WithError([string]$Text) {
  Write-Host ''
  Write-Host "ERROR: $Text" -ForegroundColor Red
  exit 1
}

function Invoke-Compose { & docker @composeArgs @args }

function Assert-Docker {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Stop-WithError "Docker is not installed, or not on PATH. Install Docker Desktop (https://www.docker.com/products/docker-desktop/), start it, then open a new PowerShell window."
  }
  $os = & docker info --format '{{.OSType}}' 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $os) {
    Stop-WithError "Docker is not running. Start Docker Desktop, wait until it shows 'Engine running', then run $self $Command again."
  }
  if ("$os".Trim() -ne 'linux') {
    Stop-WithError "Docker Desktop is using Windows containers. Right-click the Docker icon in the taskbar, choose 'Switch to Linux containers...', then run $self $Command again."
  }
  & docker compose version 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { Stop-WithError "'docker compose' is not available. Update Docker Desktop to a current version." }
}

function Read-EnvFile {
  $values = @{}
  if (Test-Path $envFile) {
    foreach ($line in [System.IO.File]::ReadAllLines($envFile)) {
      if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
        $value = $Matches[2].Trim()
        if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
          $value = $value.Substring(1, $value.Length - 2)
        }
        $values[$Matches[1]] = $value
      }
    }
  }
  return $values
}

# The value docker compose will use: the shell environment wins over infra/.env.
function Get-Setting([hashtable]$Values, [string]$Name, [string]$Default) {
  $fromShell = [System.Environment]::GetEnvironmentVariable($Name)
  if ($fromShell) { return $fromShell }
  if ($Values.ContainsKey($Name) -and $Values[$Name]) { return $Values[$Name] }
  return $Default
}

function New-Secret {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return -join ($bytes | ForEach-Object { $_.ToString('x2') })
}

# Creates infra/.env from the example and makes sure it has a strong JWT_SECRET. The API
# image runs with NODE_ENV=production, which refuses missing, short or placeholder secrets.
function Initialize-EnvFile {
  $created = $false
  if (Test-Path $envFile) {
    $text = [System.IO.File]::ReadAllText($envFile)
  } elseif (Test-Path $envExample) {
    $text = [System.IO.File]::ReadAllText($envExample)
    $created = $true
  } else {
    $text = ''
    $created = $true
  }
  $text = $text -replace "`r`n", "`n"
  $match = [regex]::Match($text, '(?m)^\s*JWT_SECRET\s*=(.*)$')
  $current = ''
  if ($match.Success) { $current = $match.Groups[1].Value.Trim().Trim('"', "'") }
  $weak = ($current.Length -lt 32) -or ($current -match 'change-?me|replace-with|placeholder')
  if ($weak) {
    $line = "JWT_SECRET=$(New-Secret)"
    if ($match.Success) {
      $text = $text.Remove($match.Index, $match.Length).Insert($match.Index, $line)
    } else {
      if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) { $text += "`n" }
      $text += "`n# Generated by scripts/dev.ps1 for this computer only.`n$line`n"
    }
  }
  if ($created -or $weak) {
    # UTF-8 without a byte order mark and LF line endings, which docker compose reads cleanly.
    [System.IO.File]::WriteAllText($envFile, $text, (New-Object System.Text.UTF8Encoding $false))
    if ($created) { Write-Step 'Created infra/.env (settings for this computer; not committed)' }
    if ($weak) { Write-Step 'Wrote a random JWT_SECRET to infra/.env' }
  }
}

function Test-PortInUse([int]$Port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $connect = $client.ConnectAsync('127.0.0.1', $Port)
    if ($connect.Wait(500) -and $client.Connected) { return $true }
  } catch {
    # Nothing answered on that port.
  } finally {
    $client.Close()
  }
  # Also catches ports held by another program on a specific address, and ports Windows
  # reserves for Hyper-V.
  $listener = $null
  try {
    $listener = New-Object System.Net.Sockets.TcpListener -ArgumentList ([System.Net.IPAddress]::Any), $Port
    $listener.Start()
    return $false
  } catch {
    return $true
  } finally {
    if ($listener) { $listener.Stop() }
  }
}

function Assert-PortsFree([hashtable]$Values) {
  $services = @(Invoke-Compose config --services 2>$null)
  if ($LASTEXITCODE -ne 0) {
    Invoke-Compose config --quiet
    Stop-WithError 'The compose files or infra/.env have an error (see above).'
  }
  $running = @(Invoke-Compose ps --services --status running 2>$null)
  $problems = @()
  foreach ($p in $publishedPorts) {
    if ($services -notcontains $p.Service -or $running -contains $p.Service) { continue }
    $port = Get-Setting $Values $p.Setting $p.Default
    if (Test-PortInUse ([int]$port)) {
      $problems += "  - Port $port ($($p.Name)) is already in use. Stop the program using it, or add $($p.Setting)=<another port> to infra/.env."
    }
  }
  if ($problems.Count -gt 0) {
    $hint = 'Find the program with: Get-NetTCPConnection -State Listen -LocalPort <port> | Select-Object OwningProcess, then Get-Process -Id <OwningProcess>.'
    if (-not $onWindows) { $hint = 'Find the program with: lsof -i :<port>' }
    Stop-WithError ("Some ports this stack needs are taken:`n" + ($problems -join "`n") + "`nA local PostgreSQL service often holds 5432. $hint")
  }
}

function Wait-Http([string[]]$Urls, [int]$TimeoutSec) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    foreach ($url in $Urls) {
      try {
        $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
        if ($response.StatusCode -eq 200) { return $url }
      } catch {
        # Not up yet, or this URL does not exist on this branch.
      }
    }
    Start-Sleep -Seconds 2
  }
  return $null
}

function Wait-OneShot([string]$Name, [int]$TimeoutSec) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $id = @(Invoke-Compose ps --all --quiet $Name 2>$null) | Select-Object -First 1
    if ($id) {
      $state = & docker inspect --format '{{.State.Status}} {{.State.ExitCode}}' $id 2>$null
      if ("$state" -match '^exited (\d+)') {
        if ($Matches[1] -eq '0') { return }
        Invoke-Compose logs --no-color --tail 40 $Name
        Stop-WithError "The '$Name' step failed (logs above)."
      }
    }
    Start-Sleep -Seconds 2
  }
  Invoke-Compose logs --no-color --tail 40 $Name
  Stop-WithError "The '$Name' step did not finish within $TimeoutSec seconds (logs above)."
}

# The first page load makes Metro build the whole bundle. Doing it here means the browser
# does not sit on a blank page for a minute.
function Initialize-WebBundle([string]$BaseUrl) {
  try {
    $page = Invoke-WebRequest -Uri $BaseUrl -UseBasicParsing -TimeoutSec 30
    $match = [regex]::Match($page.Content, '<script[^>]+src="([^"]+\.bundle[^"]*)"')
    if ($match.Success) {
      $src = $match.Groups[1].Value.Replace('&amp;', '&')
      if ($src.StartsWith('/')) { $src = $BaseUrl.TrimEnd('/') + $src }
      Invoke-WebRequest -Uri $src -UseBasicParsing -TimeoutSec 600 | Out-Null
    }
    return $true
  } catch {
    return $false
  }
}

function Start-Stack {
  Initialize-EnvFile
  $values = Read-EnvFile
  Assert-PortsFree $values

  Write-Step 'Building and starting containers. The first run downloads and builds images (5-10 minutes).'
  Invoke-Compose up --detach --build --remove-orphans
  if ($LASTEXITCODE -ne 0) {
    Stop-WithError "docker compose up failed (see above). '$self logs' shows every service's logs."
  }

  Write-Step 'Waiting for the database migrations and the demo user'
  Wait-OneShot 'seed' 300

  $apiPort = Get-Setting $values 'API_PORT' '4000'
  $webPort = Get-Setting $values 'WEB_PORT' '8081'
  $grafanaPort = Get-Setting $values 'GRAFANA_PORT' '3000'
  $api = "http://localhost:$apiPort"
  $web = "http://localhost:$webPort"

  Write-Step 'Waiting for the API to report ready'
  # /readyz exists once the observability work is in; older branches only have /health.
  if (-not (Wait-Http @("$api/readyz", "$api/health") 180)) {
    Invoke-Compose ps
    Invoke-Compose logs --no-color --tail 40 api
    Stop-WithError "The API did not become ready within 3 minutes (logs above)."
  }

  Write-Step 'Waiting for the web app (the first load builds the bundle, up to a few minutes)'
  if (-not (Wait-Http @("$web/status") 180)) {
    Invoke-Compose logs --no-color --tail 40 web
    Stop-WithError "The web app did not start within 3 minutes (logs above)."
  }
  if (-not (Initialize-WebBundle $web)) {
    Write-Host "    The web bundle is still building; the first page load may take a minute." -ForegroundColor Yellow
  }

  $services = @(Invoke-Compose config --services 2>$null)
  $hasGrafana = $services -contains 'grafana'
  if ($hasGrafana) {
    Write-Step 'Waiting for Grafana'
    if (-not (Wait-Http @("http://localhost:$grafanaPort/api/health") 120)) {
      Write-Host "    Grafana is not answering yet; try it again in a minute." -ForegroundColor Yellow
    }
  }

  Write-Host ''
  Write-Host 'MobileBank is running.' -ForegroundColor Green
  Write-Host "  App (web):   $web"
  Write-Host "  Demo login:  demo@mobilebank.dev / Demo1234"
  Write-Host "  API:         $api"
  if ($hasGrafana) {
    $grafanaPassword = Get-Setting $values 'GRAFANA_ADMIN_PASSWORD' 'mobilebank_dev'
    Write-Host "  Grafana:     http://localhost:$grafanaPort  (admin / $grafanaPassword)"
  }
  Write-Host ''
  Write-Host "  Logs: $self logs [service]   Stop: $self down   Start over: $self reset"
}

Set-Location $root
Assert-Docker

switch ($Command) {
  'up' { Start-Stack }
  'down' {
    Write-Step 'Stopping everything (the database is kept)'
    Invoke-Compose down --remove-orphans
    if ($LASTEXITCODE -ne 0) { Stop-WithError 'docker compose down failed (see above).' }
  }
  'reset' {
    Write-Step 'Deleting the containers and the database, then starting again'
    Invoke-Compose down --volumes --remove-orphans
    if ($LASTEXITCODE -ne 0) { Stop-WithError 'docker compose down failed (see above).' }
    Start-Stack
  }
  'logs' {
    if ($Service) { Invoke-Compose logs --follow --tail 200 $Service } else { Invoke-Compose logs --follow --tail 200 }
  }
}
exit 0
