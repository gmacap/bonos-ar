# ═══════════════════════════════════════════════════════════════════════════
# bonos-ar · Probar el token con el que el Worker dispara los workflows
#
# Le pide a GitHub, con el token que pegás, la corrida de "Daily Market
# Snapshot", lo mismo que hace el Worker a las 17:20, y dice qué contestó.
# El token se escribe oculto, no se guarda en ningún lado y no sale de esta PC
# más que hacia GitHub. Fuera de 17:10 a 23:59 la corrida sale sin archivar
# nada; dentro de ese horario archiva el cierre, como cualquier día.
#
# USO
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\probar-disparo.ps1
# ═══════════════════════════════════════════════════════════════════════════
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$seguro = Read-Host 'Pegá el token de GitHub (no se ve mientras lo pegás) y apretá Enter' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)
try {
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim()
  $codigo = 0; $detalle = ''
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Method Post `
      -Uri 'https://api.github.com/repos/gmacap/bonos-ar/actions/workflows/daily-snapshot.yml/dispatches' `
      -Headers @{ Authorization = "Bearer $token"; Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28'; 'User-Agent' = 'bonos-ar-prueba' } `
      -ContentType 'application/json' -Body '{"ref":"main"}'
    $codigo = [int]$r.StatusCode
  } catch {
    try { $codigo = [int]$_.Exception.Response.StatusCode } catch {}
    try { $detalle = (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() } catch {}
  }
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Variable token -ErrorAction SilentlyContinue
}

Write-Host ''
switch ($codigo) {
  204     { Write-Host 'Resultado 204: el token anda. GitHub aceptó el pedido; en Actions aparece una corrida nueva de "Daily Market Snapshot".' -ForegroundColor Green
            Write-Host 'Si esto anda y el Worker no dispara, el problema está en Cloudflare (el secreto o los triggers).' }
  401     { Write-Host 'Resultado 401: GitHub no reconoce el token. Está mal copiado, vencido o borrado: regeneralo y cargalo de nuevo en Cloudflare.' -ForegroundColor Red }
  403     { Write-Host 'Resultado 403: el token existe pero no tiene permiso para disparar workflows. Falta Actions: Read and write, o la organización no permite este tipo de token.' -ForegroundColor Red }
  404     { Write-Host 'Resultado 404: el token no ve el repo. El dueño del token no es gmacap, bonos-ar no está entre sus repos, o la aprobación de la organización está pendiente.' -ForegroundColor Red }
  0       { Write-Host 'No hubo respuesta de GitHub: revisá la conexión y probá de nuevo.' -ForegroundColor Yellow }
  default { Write-Host "Resultado $($codigo): respuesta inesperada de GitHub." -ForegroundColor Yellow }
}
if ($detalle) { Write-Host "Lo que dijo GitHub: $($detalle.Substring(0, [Math]::Min(300, $detalle.Length)))" }
Write-Host ''
Read-Host 'Enter para cerrar' | Out-Null
