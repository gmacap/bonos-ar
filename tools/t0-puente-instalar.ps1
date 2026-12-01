# ═══════════════════════════════════════════════════════════════════════════
# bonos-ar · Arranque automático del puente del T+0 en vivo
#
# Registra una tarea programada de Windows, del usuario y sin permisos de
# administrador, que abre tools\t0-puente.cmd minimizado al iniciar sesión y
# cada vez que se desbloquea la PC. Hace falta el desbloqueo: en la mesa la
# sesión de Windows queda abierta días enteros, y un arranque sólo al iniciar
# sesión no corría nunca. Si el puente ya está andando, el nuevo se cierra
# solo; si alguien cerró la ventana, vuelve en el próximo desbloqueo.
#
# La tarea no corre el puente: le pide al Explorador que abra un acceso directo.
# Así la ventana arranca minimizada sin que asome una consola, y el puente queda
# fuera de la tarea, donde el límite de tiempo de las tareas no lo alcanza.
#
# USO
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\t0-puente-instalar.ps1
#   -Quitar   borra la tarea y el acceso directo: el puente deja de arrancar solo
# ═══════════════════════════════════════════════════════════════════════════
param([switch]$Quitar)
$ErrorActionPreference = 'Stop'

$TAREA = 'bonos-ar T+0 en vivo'
$CMD   = Join-Path $PSScriptRoot 't0-puente.cmd'
$LNK   = Join-Path $env:USERPROFILE 'bonos-ar-t0\T0 en vivo.lnk'
$YO    = "$env:USERDOMAIN\$env:USERNAME"

# La primera versión arrancaba con un acceso directo en la carpeta Inicio.
$viejo = Join-Path ([Environment]::GetFolderPath('Startup')) 'bonos-ar T+0 en vivo.lnk'
if (Test-Path -LiteralPath $viejo) {
  Remove-Item -LiteralPath $viejo
  Write-Host "Saqué el acceso directo viejo de la carpeta Inicio."
}

if ($Quitar) {
  if (Get-ScheduledTask -TaskName $TAREA -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TAREA -Confirm:$false
  }
  if (Test-Path -LiteralPath $LNK) { Remove-Item -LiteralPath $LNK }
  Write-Host 'El puente ya no arranca solo. Si hay uno andando, sigue hasta que cierres su ventana.'
  exit 0
}

New-Item -ItemType Directory -Force -Path (Split-Path $LNK) | Out-Null
$acceso = (New-Object -ComObject WScript.Shell).CreateShortcut($LNK)
$acceso.TargetPath       = $CMD
$acceso.WorkingDirectory = $PSScriptRoot
$acceso.WindowStyle      = 7   # minimizada
$acceso.Description      = 'bonos-ar: puente del T+0 en vivo'
$acceso.Save()

# Al iniciar sesión, con medio minuto de margen para que el Explorador esté
# listo; y en cada desbloqueo (StateChange 8).
$inicio = New-ScheduledTaskTrigger -AtLogOn -User $YO
$inicio.Delay = 'PT30S'
$clase = Get-CimClass -Namespace 'Root/Microsoft/Windows/TaskScheduler' -ClassName 'MSFT_TaskSessionStateChangeTrigger'
$desbloqueo = New-CimInstance -CimClass $clase -ClientOnly -Property @{ StateChange = [uint32]8; UserId = $YO; Enabled = $true }

$accion  = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'explorer.exe') -Argument "`"$LNK`""
$ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
             -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
$quien   = New-ScheduledTaskPrincipal -UserId $YO -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TAREA -Action $accion -Trigger @($inicio, $desbloqueo) `
  -Settings $ajustes -Principal $quien -Force `
  -Description 'bonos-ar: abre el puente del T+0 en vivo (tools\t0-puente.cmd) al iniciar sesión y al desbloquear. Se quita con tools\t0-puente-instalar.ps1 -Quitar.' | Out-Null

Write-Host "Listo: el puente arranca solo al iniciar sesión y al desbloquear la PC."
Write-Host "Para que deje de hacerlo: tools\t0-puente-instalar.ps1 -Quitar"
