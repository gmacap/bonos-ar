# ═══════════════════════════════════════════════════════════════════════════
# bonos-ar · Instala el mail de la mañana en esta PC
#
# 1. Arma la copia del repo de donde sale el mail (por defecto C:\dev\bonos-ar):
#    fuera de OneDrive y aparte de la de trabajo, porque tools\mail-manana.ps1 la
#    pisa con main en cada corrida.
# 2. Instala nodemailer al lado de Playwright, en %LOCALAPPDATA%\bonos-ar.
# 3. Registra la tarea programada "bonos-ar Mail de la mañana", del usuario: de
#    lunes a viernes a las 8:20, y al iniciar sesión por si Windows reinició la
#    PC de madrugada para actualizarse (el mail sale una sola vez por día).
#    Primero prueba que corra aunque no haya sesión iniciada (S4U, sin guardar la
#    contraseña de Windows). Si Windows no lo deja sin ser administrador, queda
#    para cuando la sesión está iniciada, aunque esté bloqueada.
#
# USO
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\mail-manana-instalar.ps1 -EnvFile <.env>
#   -EnvFile  el .env con SMTP_USER y SMTP_PASSWORD. No se copia: la tarea lo lee de ahí.
#   -Para     a quién (varios con coma); si falta, a la misma casilla que lo manda
#   -Cco      quiénes lo reciben en copia oculta (varios con coma). Las direcciones
#             quedan sólo en la tarea programada de esta PC, nunca en el repo.
#   -Copia    dónde va la copia del repo (por defecto C:\dev\bonos-ar)
#   -Quitar   borra la tarea; la copia del repo queda
# ═══════════════════════════════════════════════════════════════════════════
param([string]$EnvFile, [string]$Para, [string]$Cco, [string]$Copia = 'C:\dev\bonos-ar', [switch]$Quitar)
$ErrorActionPreference = 'Stop'

$TAREA = 'bonos-ar Mail de la mañana'
$YO    = "$env:USERDOMAIN\$env:USERNAME"
$DIR   = Join-Path $env:LOCALAPPDATA 'bonos-ar'

if ($Quitar) {
  if (Get-ScheduledTask -TaskName $TAREA -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TAREA -Confirm:$false
  }
  Write-Host 'El mail de la mañana ya no sale solo.'
  exit 0
}
if (-not $EnvFile -or -not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
  throw 'Falta -EnvFile: el .env con SMTP_USER y SMTP_PASSWORD.'
}
$EnvFile = (Resolve-Path -LiteralPath $EnvFile).Path

# 1. La copia del repo. Si ya hay un repo ahí, tiene que estar en main y sin
#    cambios: es la defensa para no marcar por error la copia de trabajo.
$git = (Get-Command git -CommandType Application | Select-Object -First 1).Source
if (Test-Path -LiteralPath (Join-Path $Copia '.git')) {
  $rama = & $git -C $Copia rev-parse --abbrev-ref HEAD
  $cambios = & $git -C $Copia status --porcelain --untracked-files=no
  if ($rama -ne 'main' -or ($cambios | Where-Object { $_ -notmatch 'liquidez\.json$' })) {
    throw "$Copia está en '$rama' o tiene cambios: parece una copia de trabajo. Elegí otra carpeta con -Copia."
  }
} else {
  if ((Test-Path -LiteralPath $Copia) -and (Get-ChildItem -LiteralPath $Copia -Force | Select-Object -First 1)) {
    throw "$Copia ya existe y no es un repo: elegí otra carpeta con -Copia."
  }
  & $git clone -q --depth 1 --branch main https://github.com/gmacap/bonos-ar.git $Copia
  if ($LASTEXITCODE) { throw 'No pude clonar el repo.' }
}
& $git -C $Copia config bonos-ar.copia-mail true
Write-Host "Copia del repo: $Copia"

# 2. Playwright y nodemailer, en la carpeta de siempre (fuera de OneDrive).
New-Item -ItemType Directory -Force -Path $DIR | Out-Null
$faltan = @()
if (-not (Test-Path -LiteralPath (Join-Path $DIR 'node_modules\playwright'))) { $faltan += 'playwright@1.63.0' }
if (-not (Test-Path -LiteralPath (Join-Path $DIR 'node_modules\nodemailer'))) { $faltan += 'nodemailer@10.6.7' }
if ($faltan) {
  & npm install --prefix $DIR --no-audit --no-fund @faltan
  if ($LASTEXITCODE) { throw "No pude instalar $($faltan -join ', ')." }
  if ($faltan -contains 'playwright@1.63.0') {
    Push-Location $DIR; try { & npx playwright install chromium } finally { Pop-Location }
  }
}
Write-Host "Playwright y nodemailer: $DIR"

# 3. La tarea.
$ps1 = Join-Path $Copia 'tools\mail-manana.ps1'
$argumentos = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$ps1`" -EnvFile `"$EnvFile`""
if ($Para) { $argumentos += " -Para `"$Para`"" }
if ($Cco) { $argumentos += " -Cco `"$Cco`"" }
$accion = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -Argument $argumentos -WorkingDirectory $Copia
$manana = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday -At '08:20'
$inicio = New-ScheduledTaskTrigger -AtLogOn -User $YO
$inicio.Delay = 'PT3M'
$ajustes = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
             -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
$desc = 'bonos-ar: manda el mail de la mañana (tools\mail-manana.ps1). Se quita con tools\mail-manana-instalar.ps1 -Quitar.'

$modo = 'aunque no haya sesión iniciada'
try {
  Register-ScheduledTask -TaskName $TAREA -Action $accion -Trigger @($manana, $inicio) -Settings $ajustes -Force `
    -Principal (New-ScheduledTaskPrincipal -UserId $YO -LogonType S4U -RunLevel Limited) -Description $desc | Out-Null
} catch {
  $modo = 'con la sesión iniciada, aunque esté bloqueada'
  Register-ScheduledTask -TaskName $TAREA -Action $accion -Trigger @($manana, $inicio) -Settings $ajustes -Force `
    -Principal (New-ScheduledTaskPrincipal -UserId $YO -LogonType Interactive -RunLevel Limited) -Description $desc | Out-Null
}
Write-Host "Listo: el mail sale de lunes a viernes a las 8:20, $modo, y al iniciar sesión si ese día no salió."
Write-Host 'Para probarlo ya: tools\mail-manana.ps1 -EnvFile <.env> -Forzar   ·   para sacarlo: tools\mail-manana-instalar.ps1 -Quitar'
