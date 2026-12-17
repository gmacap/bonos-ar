# ═══════════════════════════════════════════════════════════════════════════
# bonos-ar · Puente del T+0 en vivo
#
# Lee la hoja que Trader (Millennium, CVSA FE) sincroniza con Excel y manda al
# Worker el contado inmediato (0001) y, desde el 17/12/2026, el 24 hs (0002) del
# AL30, el AL30D y el AL30C. El Worker lo guarda en la tabla fx_t0 de Supabase,
# que sólo lee el equipo (supabase/fx-t0.sql), y la solapa FX y el Monitor NY lo
# usan como T+0 y T+1 mientras siga llegando. Compliance aprobó mostrarlo
# adentro del equipo el 30/11/2026.
#
# Sólo lee: no escribe en la hoja, no la guarda y no toca Trader.
# Manda cuando cambia algo de esas seis filas (puntas, cantidades, volumen), a
# lo sumo una vez por segundo: la mesa lo usa para cotizar y no puede atrasar.
# La app lo pide también cada segundo, así que llega con uno o dos de demora. Si la hoja se congela (Trader cerrado o sin
# conexión), deja de mandar y la app vuelve sola a BYMA a los 90 segundos.
# Si eso pasa en plena rueda (11:00 a 17:00 de un día hábil) y sigue 5 minutos,
# sale un aviso de Windows con el motivo; se repite cada hora mientras siga, y
# otro avisa cuando vuelve.
# Arranca solo al iniciar sesión y cada vez que se desbloquea la PC (la tarea
# programada que instala tools	0-puente-instalar.ps1), y puede hacerlo antes
# que Excel y Trader: espera a que la hoja se mueva. Corre uno solo por sesión:
# si ya hay otro, el nuevo se cierra. Lo que pasa queda en puente.log, al lado
# de la hoja.
#
# La clave para el Worker va en la variable de entorno de usuario
# BONOS_T0_TOKEN, nunca en este archivo: el repo es público.
#
# USO
#   Doble clic en tools\t0-puente.cmd, o:
#     powershell -NoProfile -ExecutionPolicy Bypass -File tools\t0-puente.ps1
#   -Prueba    lee la hoja una vez y muestra lo que mandaría, sin mandar nada
#   -Archivo   otra ruta para la hoja (por defecto %USERPROFILE%\bonos-ar-t0\FX.xlsx)
#   -CadaSeg   cada cuántos segundos se lee (por defecto 1)
#   -ProbarAviso  muestra un aviso de Windows de prueba y sale
# ═══════════════════════════════════════════════════════════════════════════
param(
  [string]$Archivo = (Join-Path $env:USERPROFILE 'bonos-ar-t0\FX.xlsx'),
  [string]$Worker  = 'https://royal-resonance-d470.santosechezarreta5.workers.dev/t0',
  [ValidateRange(1, 300)][int]$CadaSeg = 1,
  [switch]$Prueba,
  [switch]$ProbarAviso
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# Las especies que se mandan, con la moneda que Trader pone en el símbolo. Van
# en contado (0001), con el nombre solo, y en 24 hs (0002), con " 24HS" como en
# BYMA: "AL30 24HS". El Worker acepta sólo esas seis.
$ESPECIES = @{ 'AL30' = 'ARS'; 'AL30D' = 'USD'; 'AL30C' = 'EXT' }
$COLUMNAS = 'Symbol', 'Best Bid Price', 'Best Ask Price', 'Last Traded Price', 'Last Traded Time', 'Previous Close'

# La hoja abierta, buscada por su ruta en la tabla de objetos de Windows: Trader
# la abre en una instancia de Excel aparte, que GetActiveObject no ve.
if (-not ('T0Rot' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class T0Rot {
  [DllImport("ole32.dll")] static extern int GetRunningObjectTable(int r, out IRunningObjectTable p);
  [DllImport("ole32.dll")] static extern int CreateBindCtx(int r, out IBindCtx p);
  public static object Libro(string ruta) {
    IRunningObjectTable rot;
    if (GetRunningObjectTable(0, out rot) != 0) return null;
    IEnumMoniker en; rot.EnumRunning(out en);
    IMoniker[] m = new IMoniker[1];
    while (en.Next(1, m, IntPtr.Zero) == 0) {
      IBindCtx ctx; CreateBindCtx(0, out ctx);
      string nombre;
      try { m[0].GetDisplayName(ctx, null, out nombre); } catch { continue; }
      if (string.Equals(nombre, ruta, StringComparison.OrdinalIgnoreCase)) {
        object o; rot.GetObject(m[0], out o); return o;
      }
    }
    return null;
  }
}
'@
}

# Lo mismo que muestra la ventana, en un archivo: si un día el puente no está,
# ahí se ve hasta cuándo anduvo y qué fue lo último que dijo.
$REGISTRO = Join-Path (Split-Path $Archivo) 'puente.log'
function Log([string]$m) {
  $l = '{0:dd/MM HH:mm:ss}  {1}' -f (Get-Date), $m
  Write-Host $l
  try { Add-Content -LiteralPath $REGISTRO -Value $l -Encoding UTF8 } catch {}
}

# ── Aviso de Windows cuando el vivo se corta en plena rueda ──
# Hasta el 16/12/2026 el corte quedaba sólo en este registro y en una línea gris
# de la solapa FX: del 10 al 16/12 la hoja no se leyó (el archivo no estaba bien
# abierto) y nadie se enteró, porque la app volvió sola a BYMA.
function Avisar([string]$titulo, [string]$texto) {
  try {
    $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
    $null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
    $t = [Security.SecurityElement]::Escape($titulo); $c = [Security.SecurityElement]::Escape($texto)
    # Recordatorio: queda en pantalla hasta que se cierra, que es el punto.
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml("<toast scenario='reminder'><visual><binding template='ToastGeneric'><text>$t</text><text>$c</text></binding></visual><actions><action activationType='system' arguments='dismiss' content=''/></actions></toast>")
    $app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
    return $true
  } catch { Log "No pude mostrar el aviso de Windows: $($_.Exception.Message.Trim())"; return $false }
}

# Los feriados, de la lista de la app (index.html, al lado de esta carpeta), una
# vez por día. Sin el archivo, cuenta de lunes a viernes.
$INDEX = Join-Path $PSScriptRoot '..\index.html'
$feriados = @{}; $feriadosDia = $null
function EnRueda {
  $ahora = Get-Date
  if ([int]$ahora.DayOfWeek -in 0, 6) { return $false }
  if ($ahora.TimeOfDay -lt [TimeSpan]'11:00' -or $ahora.TimeOfDay -ge [TimeSpan]'17:00') { return $false }
  if ($script:feriadosDia -ne $ahora.Date) {
    $script:feriadosDia = $ahora.Date; $script:feriados = @{}
    try {
      $txt = [IO.File]::ReadAllText($INDEX, [Text.Encoding]::UTF8)
      $i = $txt.IndexOf('const FERIADOS_BASE=['); $j = if ($i -ge 0) { $txt.IndexOf('];', $i) } else { -1 }
      if ($j -gt $i) {
        foreach ($m in [regex]::Matches($txt.Substring($i, $j - $i), "fecha:'(\d{4}-\d{2}-\d{2})'")) { $script:feriados[$m.Groups[1].Value] = $true }
      }
    } catch {}
  }
  return -not $script:feriados.ContainsKey($ahora.ToString('yyyy-MM-dd'))
}

# Se llama en cada vuelta con el estado de la anterior. Cuenta los 5 minutos
# desde las 11:00 como mucho: lo que pasó antes de la rueda no es un corte.
$caidoDesde = Get-Date; $avisado = $null
function RevisarCorte {
  if ($estado -eq 'ok') {
    if ($script:avisado) {
      [void](Avisar 'Volvió el T+0 en vivo' 'El puente vuelve a mandar el contado del Trader.')
      Log 'Avisé en Windows que el vivo volvió.'
    }
    $script:caidoDesde = $null; $script:avisado = $null
    return
  }
  if (-not $script:caidoDesde) { $script:caidoDesde = Get-Date }
  if (-not (EnRueda)) { return }
  $ahora = Get-Date
  $desde = $ahora.Date.AddHours(11)
  if ($script:caidoDesde -gt $desde) { $desde = $script:caidoDesde }
  if (($ahora - $desde).TotalMinutes -lt 5) { return }
  if ($script:avisado -and ($ahora - $script:avisado).TotalMinutes -lt 60) { return }
  $cuando = if ($script:caidoDesde.Date -eq $ahora.Date) { 'las {0:HH:mm}' -f $script:caidoDesde } else { 'el {0:dd/MM} a las {0:HH:mm}' -f $script:caidoDesde }
  $motivo = if ($estado) { $estado } else { 'Todavía no pude leer la hoja.' }
  if (Avisar 'T+0 en vivo cortado' "$motivo Sin mandar desde $cuando; la solapa FX usa BYMA, con unos 20 minutos de demora.") {
    Log 'Avisé en Windows que el vivo está cortado.'
  }
  $script:avisado = $ahora
}

function Num($x) {
  if ($x -is [double] -and $x -gt 0 -and -not [double]::IsInfinity($x)) { return $x }
  $d = 0.0
  if ($x -is [string] -and [double]::TryParse($x, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d) -and $d -gt 0) { return $d }
  return $null
}

# "30/11/2026-14:52:40" (hora de Buenos Aires) a ISO 8601 con su huso.
function Hora($x) {
  if ($x -is [double]) { return [DateTime]::FromOADate($x).ToString("yyyy-MM-dd'T'HH:mm:ss") + '-03:00' }
  $s = [string]$x
  if ($s -match '^(\d{2})/(\d{2})/(\d{4})-(\d{2}):(\d{2}):(\d{2})$') {
    return '{0}-{1}-{2}T{3}:{4}:{5}-03:00' -f $Matches[3], $Matches[2], $Matches[1], $Matches[4], $Matches[5], $Matches[6]
  }
  return $null
}

# Lee la hoja. Devuelve @{ filas; firma } o un texto con lo que falta. La firma
# es la fila entera de las tres especies: si nada cambió, no se manda.
function Leer {
  $libro = [T0Rot]::Libro($Archivo)
  if (-not $libro) { return "No encuentro $Archivo abierto en Excel. Abrilo y dejá corriendo la sincronización de Trader." }
  try {
    foreach ($hoja in $libro.Worksheets) {
      $v = $hoja.UsedRange.Value2
      if ($v -isnot [object[,]]) { continue }
      $nf = $v.GetUpperBound(0); $nc = $v.GetUpperBound(1)
      $col = @{}
      for ($c = 1; $c -le $nc; $c++) { $t = [string]$v[1, $c]; if ($t) { $col[$t.Trim()] = $c } }
      if (-not $col.ContainsKey('Symbol')) { continue }
      $faltan = @($COLUMNAS | Where-Object { -not $col.ContainsKey($_) })
      if ($faltan.Count) { return "A la hoja le faltan columnas: $($faltan -join ', ')" }
      $filas = @(); $firma = @()
      for ($r = 2; $r -le $nf; $r++) {
        $sym = ([string]$v[$r, $col['Symbol']]).Trim()
        if ($sym -notmatch '^(AL30[DC]?)-(0001|0002)-C-CT-(ARS|USD|EXT)$') { continue }
        if ($ESPECIES[$Matches[1]] -ne $Matches[3]) { continue }
        $esp = $Matches[1] + $(if ($Matches[2] -eq '0002') { ' 24HS' } else { '' })
        if ($filas | Where-Object { $_.especie -eq $esp }) { continue }
        $filas += [ordered]@{
          especie    = $esp
          bid        = Num $v[$r, $col['Best Bid Price']]
          offer      = Num $v[$r, $col['Best Ask Price']]
          ultimo     = Num $v[$r, $col['Last Traded Price']]
          cierre_ant = Num $v[$r, $col['Previous Close']]
          operado    = Hora $v[$r, $col['Last Traded Time']]
        }
        $firma += (@(1..$nc | ForEach-Object { [string]$v[$r, $_] }) -join '|')
      }
      if (-not $filas.Count) { return 'La hoja no tiene AL30, AL30D ni AL30C en contado inmediato (0001) ni en 24 hs (0002).' }
      return @{ filas = $filas; firma = ($firma -join "`n") }
    }
    return 'No encuentro en el libro una hoja con la columna Symbol en la primera fila.'
  } finally {
    # Soltar las referencias: si quedan colgadas, Excel no termina de cerrarse.
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($libro)
    [GC]::Collect(); [GC]::WaitForPendingFinalizers()
  }
}

function Json($filas) { ConvertTo-Json -InputObject @{ filas = @($filas) } -Depth 4 -Compress }

# Manda unas filas al Worker. Devuelve @{ ok; st; msg }.
function Mandar($filas) {
  try {
    $cuerpo = [Text.Encoding]::UTF8.GetBytes((Json $filas))
    [void](Invoke-RestMethod -Uri $Worker -Method Post -Body $cuerpo -TimeoutSec 15 `
      -ContentType 'application/json; charset=utf-8' -Headers @{ Authorization = "Bearer $token" })
    return @{ ok = $true; st = 200; msg = '' }
  } catch {
    $st = 0; try { $st = [int]$_.Exception.Response.StatusCode } catch {}
    return @{ ok = $false; st = $st; msg = $_.Exception.Message.Trim() }
  }
}

if ($ProbarAviso) {
  if (Avisar 'T+0 en vivo: aviso de prueba' 'Así se ve el aviso cuando el puente deja de mandar en plena rueda.') { Write-Host 'Aviso mostrado.' }
  exit 0
}

if ($Prueba) {
  $d = Leer
  if ($d -is [string]) { Log $d; exit 1 }
  Log "Leí $($d.filas.Count) especies de $Archivo. Esto es lo que mandaría (no mandé nada):"
  Write-Host (Json $d.filas)
  exit 0
}

$token = $env:BONOS_T0_TOKEN
if (-not $token) { $token = [Environment]::GetEnvironmentVariable('BONOS_T0_TOKEN', 'User') }
if (-not $token) {
  Log 'Falta la clave: la variable de entorno de usuario BONOS_T0_TOKEN está vacía.'
  Log 'Generala con el comando de las instrucciones y cargá el mismo valor como T0_TOKEN en el Worker.'
  exit 1
}

# Uno solo por sesión: arranca solo al iniciar sesión, y un doble clic de más no
# tiene que duplicar los envíos.
$unico = New-Object Threading.Mutex($false, 'Local\bonos-ar-t0-puente')
$tengo = $false
try { $tengo = $unico.WaitOne(0) } catch [Threading.AbandonedMutexException] { $tengo = $true }
if (-not $tengo) {
  # Pasa en cada desbloqueo con el puente andando: no va al registro.
  Write-Host 'Ya hay otro puente corriendo en esta sesión: cierro este.'
  Start-Sleep -Seconds 3; exit 0
}
try {
  if ((Get-Item -LiteralPath $REGISTRO -ErrorAction Stop).Length -gt 1MB) {
    $cola = Get-Content -LiteralPath $REGISTRO -Tail 5000 -Encoding UTF8
    Set-Content -LiteralPath $REGISTRO -Value $cola -Encoding UTF8
  }
} catch {}

# El orden no importa: puede arrancar antes que Excel y que Trader. Sin la hoja
# abierta, espera; con la hoja abierta pero quieta (Trader sin conectar, o el
# archivo recién abierto con los precios de la última vez), también: manda sólo
# lo que se movió desde la lectura anterior, así una hoja congelada nunca se
# hace pasar por vivo.
Log "T+0 en vivo: leo $Archivo cada $CadaSeg s y mando a $Worker cuando se mueve. Ctrl+C para cortar."
$previa = $null; $estado = $null; $mandados = 0; $resumen = Get-Date; $pausa = 0; $ultimoMov = Get-Date; $sin24 = $null
# Con Ctrl+C queda anotado el corte; si se cierra la ventana con la X, Windows
# lo termina sin aviso y el registro simplemente se interrumpe.
try {
while ($true) {
  Start-Sleep -Seconds ([Math]::Max($CadaSeg, $pausa)); $pausa = 0
  RevisarCorte
  try { $d = Leer } catch { $d = "Excel no respondió ($($_.Exception.Message.Trim())); reintento." }
  if ($d -is [string]) {
    if ($estado -ne $d) { Log $d; $estado = $d }
    $previa = $null
    continue
  }
  $primera = $null -eq $previa
  $movio = -not $primera -and ($d.firma -ne $previa)
  $previa = $d.firma
  if ($primera) { continue }
  if (-not $movio) {
    # Unos segundos sin cambios en plena rueda no son noticia; dos minutos, sí.
    if ($estado -eq 'ok' -and ((Get-Date) - $ultimoMov).TotalSeconds -lt 120) { continue }
    $quieta = 'La hoja está abierta pero quieta: espero que Trader la mueva (conectado y sincronizando).'
    if ($estado -ne $quieta) { Log $quieta; $estado = $quieta }
    continue
  }
  $ultimoMov = Get-Date
  # Un Worker o una tabla fx_t0 de antes del 17/12/2026 no aceptan el de 24 hs y
  # rechazan el envío entero (400 el Worker, 502 la tabla): entonces va sólo el
  # contado, y el de 24 hs se vuelve a probar a los 10 minutos. Así el Worker,
  # la tabla y este puente se pueden actualizar en cualquier orden.
  $contado = @($d.filas | Where-Object { $_.especie -notlike '* 24HS' })
  $filas = @(if ($sin24 -and ((Get-Date) - $sin24).TotalMinutes -lt 10 -and $contado.Count) { $contado } else { $d.filas })
  $r = Mandar $filas
  if (-not $r.ok -and ($r.st -eq 400 -or $r.st -eq 502) -and $contado.Count -and $contado.Count -lt $filas.Count) {
    $r2 = Mandar $contado
    if ($r2.ok) {
      if (-not $sin24) { Log "El Worker no aceptó el de 24 hs ($($r.msg)): mando sólo el contado y vuelvo a probar cada 10 minutos. Falta pegar el worker.js nuevo en Cloudflare o correr supabase/fx-t0.sql." }
      $sin24 = Get-Date; $r = $r2
    }
  } elseif ($r.ok -and $sin24 -and $filas.Count -gt $contado.Count) {
    Log 'El Worker ya acepta el de 24 hs: mando contado y 24 hs.'; $sin24 = $null
  }
  if ($r.ok) {
    $mandados++
    if ($estado -ne 'ok') { Log 'Mandando.'; $estado = 'ok' }
  } else {
    $msg = switch ($r.st) {
      401     { 'El Worker rechazó la clave: BONOS_T0_TOKEN no coincide con T0_TOKEN.' }
      503     { 'El Worker todavía no tiene T0_TOKEN, o no tiene la ruta /t0 desplegada.' }
      default { "No se pudo mandar ($($r.msg)); reintento." }
    }
    if ($estado -ne $msg) { Log $msg; $estado = $msg }
    if ($r.st -eq 401 -or $r.st -eq 503) { $pausa = 60 }
  }
  if (((Get-Date) - $resumen).TotalMinutes -ge 5) {
    if ($mandados) { Log "Mandé $mandados actualizaciones en los últimos 5 minutos." }
    $mandados = 0; $resumen = Get-Date
  }
}
} finally { Log 'Puente cortado.' }
