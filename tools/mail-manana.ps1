# ═══════════════════════════════════════════════════════════════════════════
# bonos-ar · Mail de la mañana, desde esta PC
#
# Lo corre la tarea programada "bonos-ar Mail de la mañana", que instala
# tools\mail-manana-instalar.ps1: de lunes a viernes a las 8:20 y al iniciar
# sesión. Pone al día la copia del repo con main, actualiza la liquidez de ayer
# (el workflow de liquidez a veces la commitea tarde) y corre
# .github\scripts\mail-diario.js contra esa copia, servida en localhost.
#
# Sale una vez por día: si ya salió, no hace nada. Fuera de 8 a 13, hora de
# Buenos Aires, tampoco: el inicio de sesión de la tarde no manda el mail de la
# mañana. Los feriados de acá el script ve que no hay rueda y no lo manda.
#
# Trabaja sobre una copia del repo que no es la de trabajo, porque la pisa con
# main en cada corrida (git reset --hard). Por eso sólo arranca en una copia
# marcada con `git config bonos-ar.copia-mail true`, que es la que arma el
# instalador.
#
# Las credenciales no están acá ni en el repo, que es público: mail-diario.js
# las lee del .env que se le pasa con -EnvFile (SMTP_USER y SMTP_PASSWORD, una
# contraseña de aplicación de Gmail: el formato del agente de ONs).
# Lo que pasa queda en %LOCALAPPDATA%\bonos-ar\mail-manana.log.
#
# USO
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\mail-manana.ps1 -EnvFile <.env>
#   -Para     a quién (varios con coma); si falta, a la misma casilla que lo manda
#   -Cco      quiénes lo reciben en copia oculta (varios con coma)
#   -Forzar   lo manda aunque ya haya salido hoy o esté fuera de horario
#   -Prueba   lo arma sin mandarlo (queda en %LOCALAPPDATA%\bonos-ar\mail-manana.html)
# ═══════════════════════════════════════════════════════════════════════════
param(
  [Parameter(Mandatory = $true)][string]$EnvFile,
  [string]$Para,
  [string]$Cco,
  [switch]$Forzar,
  [switch]$Prueba
)
$ErrorActionPreference = 'Stop'

$REPO  = Split-Path $PSScriptRoot -Parent
$DIR   = Join-Path $env:LOCALAPPDATA 'bonos-ar'
$LOG   = Join-Path $DIR 'mail-manana.log'
$MARCA = Join-Path $DIR 'mail-manana-ultimo.txt'
New-Item -ItemType Directory -Force -Path $DIR | Out-Null
if ((Test-Path -LiteralPath $LOG) -and (Get-Item -LiteralPath $LOG).Length -gt 1MB) {
  Move-Item -LiteralPath $LOG -Destination "$LOG.1" -Force
}

function Write-Log([string]$Texto) {
  Add-Content -LiteralPath $LOG -Encoding UTF8 -Value ('{0:yyyy-MM-dd HH:mm:ss}  {1}' -f (Get-Date), $Texto)
}

# Corre un programa y pasa al log lo que imprime. Devuelve el código de salida.
function Invoke-Paso([string]$Exe, [string[]]$Argumentos, [int]$Minutos = 10) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Exe
  $psi.Arguments = ($Argumentos | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi.WorkingDirectory = $REPO
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
  $p = [Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEndAsync()
  $err = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit($Minutos * 60000)) {
    $p.Kill()
    Write-Log "  ✗ $([IO.Path]::GetFileName($Exe)) no terminó en $Minutos minutos: lo corté."
    return 124
  }
  $p.WaitForExit()
  foreach ($t in @($out.Result, $err.Result)) {
    if ($t) { $t.TrimEnd() -split "`r?`n" | ForEach-Object { Write-Log "  $_" } }
  }
  return $p.ExitCode
}

function Find-Exe([string]$Nombre, [string]$Respaldo) {
  $c = Get-Command $Nombre -CommandType Application -ErrorAction SilentlyContinue |
       Where-Object { $_.Source -notlike '*\WindowsApps\*' } | Select-Object -First 1
  if ($c) { return $c.Source }
  if (Test-Path -LiteralPath $Respaldo) { return $Respaldo }
  throw "No encuentro $Nombre."
}

$ahora = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, 'Argentina Standard Time')
$hoy = $ahora.ToString('yyyy-MM-dd')

# Uno a la vez: la corrida de las 8:20 y la del inicio de sesión pueden coincidir.
# Si el proceso muere, Windows suelta el archivo solo.
try { $candado = [IO.File]::Open((Join-Path $DIR 'mail-manana.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
catch { Write-Log 'Ya hay otro mail de la mañana en camino: este no hace nada.'; exit 0 }

try {
  if (-not $Forzar -and -not $Prueba) {
    if ((Test-Path -LiteralPath $MARCA) -and ((Get-Content -LiteralPath $MARCA -Raw).Trim() -eq $hoy)) { exit 0 }
    if ($ahora.Hour -lt 8 -or $ahora.Hour -ge 13) {
      Write-Log "Son las $($ahora.ToString('HH:mm')) en Buenos Aires: fuera de 8 a 13 el mail de la mañana no sale."
      exit 0
    }
  }
  Write-Log ('──── mail de la mañana' + $(if ($Prueba) { ' (prueba: no se manda)' } else { '' }))

  $git  = Find-Exe 'git' 'C:\Program Files\Git\cmd\git.exe'
  $py   = Find-Exe 'python' 'C:\Program Files\Python312\python.exe'
  $node = Find-Exe 'node' 'C:\Program Files\nodejs\node.exe'

  if ((& $git -C $REPO config --get bonos-ar.copia-mail) -ne 'true') {
    Write-Log "  ✗ $REPO no es la copia del mail (git config bonos-ar.copia-mail true): no la toco. La arma tools\mail-manana-instalar.ps1."
    exit 1
  }

  # 1. La copia, igual a main.
  $r = Invoke-Paso $git @('-C', $REPO, 'fetch', '-q', '--depth', '1', 'origin', 'main')
  if ($r -eq 0) { $r = Invoke-Paso $git @('-C', $REPO, 'reset', '-q', '--hard', 'origin/main') }
  if ($r -ne 0) { Write-Log '  ! no pude poner la copia al día con main: va con la que había.' }
  Write-Log "  copia en $(& $git -C $REPO rev-parse --short HEAD)"

  # 2. La liquidez de ayer, por si el workflow todavía no la commiteó.
  $env:PYTHONIOENCODING = 'utf-8'
  if ((Invoke-Paso $py @((Join-Path $REPO '.github\scripts\liquidez.py'))) -ne 0) {
    Write-Log '  ! no pude actualizar la liquidez: va la del repo.'
  }

  # 3. El mail.
  $a = @((Join-Path $REPO '.github\scripts\mail-diario.js'), '--servir', $REPO, '--env', $EnvFile,
         '--salida', (Join-Path $DIR 'mail-manana.html'))
  if ($Para) { $a += @('--para', $Para) }
  if ($Cco) { $a += @('--cco', $Cco) }
  if (-not $Prueba) { $a += '--enviar' }
  $r = Invoke-Paso $node $a 15
  if ($r -ne 0) { Write-Log "  ✗ el mail no salió (código $r)."; exit $r }
  if (-not $Prueba) { Set-Content -LiteralPath $MARCA -Value $hoy -Encoding ASCII }
  Write-Log '  listo.'
}
catch {
  Write-Log "  ✗ $($_.Exception.Message)"
  exit 1
}
finally {
  $candado.Dispose()
}
