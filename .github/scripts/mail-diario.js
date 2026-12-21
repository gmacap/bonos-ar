// Mail de la mañana: el dólar del cierre anterior, el semáforo de liquidez, lo del
// día (datos, emisiones, vencimientos) y los feriados que vienen.
//
//   node .github/scripts/mail-diario.js --salida mail.html            # lo arma, no lo manda
//   node .github/scripts/mail-diario.js --salida mail.html --enviar   # lo arma y lo manda
//
// No calcula nada: abre la app (APP_URL o la publicada) y le pide los números a las
// mismas funciones que pintan sus solapas — la ficha del comentario para el dólar y
// las implícitas, liqSemaforo y liqSemTexto para la liquidez, calEventosRango para el
// día. Así el mail dice lo mismo que la app.
//
// Se manda de dos maneras:
//   · Gmail, con una contraseña de aplicación de Google: MAIL_DE es la cuenta y
//     GMAIL_APP_PASSWORD la contraseña. Con --env <archivo> las lee de un .env con
//     SMTP_USER y SMTP_PASSWORD (y SMTP_HOST y SMTP_PORT, si no es Gmail), el formato
//     del agente de ONs. Del archivo no toma nada más, ni lo pasa al entorno.
//   · Microsoft Graph, desde la cuenta de GMA, con una app de Microsoft 365 que sólo
//     puede enviar desde esa casilla: MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET y
//     MAIL_DE. El servidor de Microsoft con contraseña (SMTP AUTH) no sirve: lo apaga
//     por defecto desde fines de 2026.
// MAIL_PARA o --para es quién lo recibe, varios con coma; si falta, la misma casilla
// que lo manda. MAIL_CCO o --cco, los que lo reciben en copia oculta: no se ven
// entre ellos ni pueden responder a todos (17/12/2026, al sumar al equipo). Si
// hay credenciales de los dos, va por Gmail.
//
// Sale todos los días desde la PC, con la tarea programada que instala
// tools/mail-manana-instalar.ps1 (ver tools/mail-manana.ps1): los horarios de GitHub
// llegan con horas de demora, y el lunes 14/12/2026 no corrió ninguno. Los feriados
// de acá no sale.
//
// --servir <carpeta> sirve esa copia del repo en localhost y abre la app ahí, no la
// publicada: así lee el liquidez.json recién actualizado. El Worker sólo le contesta
// a localhost en los puertos 8000 y 5500 (ALLOWED_ORIGINS en worker.js): prueba esos
// dos y, si están ocupados, va contra la publicada.
const fs = require('fs');
const path = require('path');

const PW_FIJO = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'bonos-ar');
function cargarPlaywright() {
  const candidatos = [
    'playwright',
    process.env.PW_DIR && path.join(process.env.PW_DIR, 'node_modules', 'playwright'),
    PW_FIJO && path.join(PW_FIJO, 'node_modules', 'playwright'),
    path.join(process.cwd(), 'node_modules', 'playwright'),
  ].filter(Boolean);
  for (const c of candidatos) {
    try { return require(c); } catch (e) { /* el siguiente */ }
  }
  console.error('✗ No encuentro playwright (ver cómo instalarlo en ficha.js).');
  process.exit(2);
}
const { chromium } = cargarPlaywright();

const args = process.argv.slice(2);
const flag = n => args.includes('--' + n);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const { appUrl, PUBLICADA } = require('./app-url');
let APP = flag('local') ? 'http://localhost:8000/index.html' : appUrl();
const SALIDA = opt('salida', null);

// Las credenciales del mail. Del .env de --env se leen sólo estas cuatro claves, y
// quedan acá: no van al entorno, que heredaría Chromium.
const MAIL = (() => {
  const e = process.env;
  const m = { de: e.MAIL_DE, pass: e.GMAIL_APP_PASSWORD, para: opt('para', e.MAIL_PARA), cco: opt('cco', e.MAIL_CCO), host: e.SMTP_HOST, port: e.SMTP_PORT };
  const archivo = opt('env', null);
  if (archivo) {
    let texto;
    try { texto = fs.readFileSync(archivo, 'utf8'); } catch (err) { console.error(`✗ No puedo leer el .env de --env (${err.code}).`); process.exit(2); }
    const kv = {};
    for (const l of texto.split(/\r?\n/)) {
      const r = l.match(/^\uFEFF?\s*(SMTP_USER|SMTP_PASSWORD|SMTP_HOST|SMTP_PORT)\s*=\s*(.*?)\s*$/);
      if (r) kv[r[1]] = r[2].replace(/^(['"])(.*)\1$/, '$2');
    }
    m.de = m.de || kv.SMTP_USER; m.pass = m.pass || kv.SMTP_PASSWORD;
    m.host = m.host || kv.SMTP_HOST; m.port = m.port || kv.SMTP_PORT;
  }
  return m;
})();

// ── La copia del repo, en localhost (--servir) ──────────────────────────────
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json' };
function servir(carpeta) {
  const http = require('http');
  const raiz = path.resolve(carpeta);
  const srv = http.createServer((req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { res.writeHead(400); return res.end(); }
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(raiz, p);
    if (!f.startsWith(raiz + path.sep)) { res.writeHead(403); return res.end(); }
    fs.readFile(f, (err, b) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TIPOS[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(b);
    });
  });
  // Windows deja abrir un puerto en el que ya escucha otro programa, y entonces no se
  // sabe cuál de los dos contesta: antes de usarlo, se fija que nadie atienda ahí.
  const ocupado = puerto => new Promise(ok => {
    const c = require('net').connect(puerto, '127.0.0.1');
    c.once('connect', () => { c.destroy(); ok(true); });
    c.once('error', () => ok(false));
    c.setTimeout(1500, () => { c.destroy(); ok(true); });
  });
  const probar = async ([puerto, ...resto]) => {
    if (!puerto) throw new Error('los puertos 8000 y 5500 están ocupados');
    if (await ocupado(puerto)) return probar(resto);
    const listo = await new Promise(ok => {
      srv.once('error', () => ok(false));
      srv.listen(puerto, '127.0.0.1', () => { srv.removeAllListeners('error'); ok(true); });
    });
    return listo ? { srv, url: `http://127.0.0.1:${puerto}/` } : probar(resto);
  };
  return probar([8000, 5500]);
}

// ── Los datos, de la app ────────────────────────────────────────────────────
async function juntar() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ timezoneId: 'America/Argentina/Buenos_Aires' });
    const errores = [];
    page.on('pageerror', e => errores.push(e.message));
    await page.goto(APP, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof fichaConstruir === 'function', null, { timeout: 90000 });
    await page.waitForFunction(() => CER_INDEX.length > 0, null, { timeout: 90000 }).catch(() => {});
    // Las licitaciones y los pagos de ONs los manda la página de Crédito USD.
    await page.evaluate(() => onsCargar());
    const ons = await page.waitForFunction(() => ONS_AGENDA && ONS_AGENDA.dia === hoyAR(), null, { timeout: 45000 })
      .then(() => true, () => false);
    const d = await page.evaluate(async () => {
      const hoy = hoyAR();
      if (!esHabil(parseDate(hoy))) return { hoy, habil: false };
      const ayer = (() => { const x = parseDate(hoy); do x.setDate(x.getDate() - 1); while (!esHabil(x)); return fmtDate(x); })();
      // Con `hasta` la ficha cierra en la rueda de ayer aunque haya fotos de hoy.
      let ficha = null;
      try { ficha = await fichaConstruir('dia', { hasta: ayer, soloArchivado: true }); } catch (e) {}
      await Promise.all([liqCargar(), calCargar(), licCargar()]);
      let sem = null;
      try {
        const S = liqSemaforo();
        if (S) sem = { nivel: S.nivel, texto: liqSemTexto(S), dia: liqSemDia(S.T, S.hoy), ultima: liqDia(S.u.f), atrasado: S.atrasado,
          aviso: liqSemAviso(S), minimo: S.minimo, tasa: S.minimo ? S.u.t : S.u.n, sobrePiso: S.tasa, bcra: S.bcra, bcraOficial: S.bcraOficial, cal: S.cal.map(c => c.t) };
      } catch (e) {}
      const hasta = fmtDate(new Date(parseDate(hoy).getTime() + 16 * 864e5));
      const L = LIC_DATA || {};
      const ult = (L.licitaciones || []).slice(-1)[0] || null;
      let rem = null;
      try { rem = await (await fetch('rem.json', { cache: 'no-cache' })).json(); } catch (e) {}
      return {
        hoy, habil: true,
        ficha: ficha && { ini: ficha.ini, fin: ficha.fin, fx: ficha.fx, implicitas: ficha.implicitasFin, rem: ficha.rem },
        sem, ev: calEventosRango(hoy, hasta, false),
        ultLic: ult && { fecha: ult.fecha, liquidacion: ult.liquidacion, adjudicado: licMonto(ult.adjudicadoVE, 'ARS'),
          rollover: licRollover(ult), instrumentos: (ult.instrumentos || []).map(licNombre) },
        remIpc: rem && rem.ipc,
      };
    });
    d.onsAgenda = ons;
    d.errores = errores;
    return d;
  } finally { await browser.close(); }
}

// ── El HTML ─────────────────────────────────────────────────────────────────
// Para Outlook: tablas y estilos en línea, sin hojas de estilo ni fuentes de afuera.
// Azules (15/12/2026; antes, el verde de la app). El semáforo no: ahí el color es el nivel.
const C = { fondo: '#d6dee9', hoja: '#ffffff', banda: '#12406f', bandaNota: '#c8dbf0', tinta: '#07101c', tinta2: '#2c3f55', tinta3: '#5b6b7e', linea: '#e2e8f0', acento: '#1a5296' };
const SEM = { verde: ['#dcfce7', '#166534', 'Verde'], amarillo: ['#fef3c7', '#92400e', 'Amarillo'], rojo: ['#fee2e2', '#b91c1c', 'Rojo'] };
const SANS = "'Segoe UI',Arial,Helvetica,sans-serif", SERIF = "Georgia,'Times New Roman',serif", MONO = "Consolas,'DM Mono','Courier New',monospace";
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const pd = f => { const [y, m, x] = f.split('-').map(Number); return new Date(y, m - 1, x); };
const iso = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const dm = f => f.slice(8, 10) + '/' + f.slice(5, 7);
const diaCorto = f => DIAS[pd(f).getDay()].slice(0, 3) + ' ' + dm(f);
const fechaLarga = f => { const x = pd(f); return `${DIAS[x.getDay()]} ${x.getDate()} de ${MESES[x.getMonth()]}`; };
const n = (v, k = 2) => v == null || !isFinite(v) ? '—' : (+v).toLocaleString('es-AR', { minimumFractionDigits: k, maximumFractionDigits: k });
const sg = (v, k = 2) => v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + n(Math.abs(v), k);
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Los feriados de la Reserva Federal: esos días no liquida el dólar. La app sólo
// tiene los de acá. Si cae sábado no se corre; si cae domingo, pasa al lunes.
function feriadosUS(y) {
  const nth = (m, wd, k) => { const x = new Date(y, m, 1); while (x.getDay() !== wd) x.setDate(x.getDate() + 1); x.setDate(x.getDate() + 7 * (k - 1)); return x; };
  const ult = (m, wd) => { const x = new Date(y, m + 1, 0); while (x.getDay() !== wd) x.setDate(x.getDate() - 1); return x; };
  const fijo = (m, dd) => { const x = new Date(y, m, dd); if (x.getDay() === 0) x.setDate(x.getDate() + 1); return x.getDay() === 6 ? null : x; };
  return [fijo(0, 1), nth(0, 1, 3), nth(1, 1, 3), ult(4, 1), fijo(5, 19), fijo(6, 4), nth(8, 1, 1), nth(9, 1, 2), fijo(10, 11), nth(10, 4, 4), fijo(11, 25)]
    .filter(Boolean).map(iso);
}

function armar(d) {
  const hoy = d.hoy, ev = d.ev || {}, evHoy = ev[hoy] || [];
  const nada = t => `<div style="font-family:${SANS};font-size:13px;color:${C.tinta3}">${t}</div>`;
  // Un bloque por sección: banda oscura con el título y el cuerpo en blanco; entre
  // bloques se ve el fondo.
  const bloque = (titulo, nota, cuerpo) => `
<tr><td style="padding:0 0 8px 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.hoja};border-radius:6px">
  <tr><td style="background:${C.banda};border-radius:6px 6px 0 0;padding:6px 14px;font-family:${SANS};font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#ffffff">${titulo}${nota ? `<span style="font-weight:400;letter-spacing:0;text-transform:none;color:${C.bandaNota}">&nbsp;&nbsp;${nota}</span>` : ''}</td></tr>
  <tr><td style="padding:8px 14px 10px 14px">${cuerpo}</td></tr>
</table></td></tr>`;

  // Dólar
  const F = d.ficha, fx = (F && F.fx) || {};
  const filasFX = [
    ['Mayorista A3500', fx.A3500 && '$ ' + n(fx.A3500.fin), fx.A3500 && sg(fx.A3500.var) + '%'],
    ['MEP', fx.MEP && '$ ' + n(fx.MEP.fin), fx.MEP && sg(fx.MEP.var) + '%'],
    ['CCL', fx.Cable && '$ ' + n(fx.Cable.fin), fx.Cable && sg(fx.Cable.var) + '%'],
    ['Brecha MEP / mayorista', fx.Brecha && n(fx.Brecha.fin) + '%', fx.Brecha && sg(fx.Brecha.var) + ' pp'],
    ['Canje CCL / MEP', fx.Canje && n(fx.Canje.fin) + '%', fx.Canje && sg(fx.Canje.var) + ' pp'],
  ].filter(r => r[1]);
  const bloqueFX = filasFX.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${filasFX.map(r => {
    // Una raya separa los precios de los porcentajes.
    const raya = r[0].startsWith('Brecha') ? `border-top:1px solid ${C.linea};` : '';
    return `<tr><td style="font-family:${SANS};font-size:13px;color:${C.tinta2};padding:3px 0;${raya}">${r[0]}</td>`
      + `<td align="right" style="font-family:${MONO};font-size:13px;color:${C.tinta};white-space:nowrap;padding:3px 0 3px 8px;${raya}">${r[1]}</td>`
      + `<td align="right" width="84" style="font-family:${MONO};font-size:13px;color:${C.tinta3};white-space:nowrap;padding:3px 0 3px 8px;${raya}">${r[2]}</td></tr>`;
  }).join('')}</table>` : nada('Sin los cierres de ayer: la app no tiene la rueda archivada.');

  // Liquidez: el semáforo y sus tres datos en un renglón; el comentario, en la app.
  // Plegado con <details> no sirve: Gmail lo mostraba abierto y Outlook de escritorio
  // no lo despliega.
  const S = d.sem;
  // Si falta una rueda el aviso va arriba de todo: en letra chica pasaba por el mail
  // de siempre con el semáforo del día anterior.
  let bloqueSem = nada('Sin el semáforo: no hay datos de liquidez.'), notaSem = '', sc = null, avisoSem = '';
  if (S) {
    sc = SEM[S.nivel] || SEM.amarillo;
    notaSem = 'tasa a un día, ' + S.dia + (S.atrasado ? ` · con la última rueda publicada, del ${S.ultima}` : '');
    if (S.aviso) avisoSem = `
<tr><td style="padding:0 0 10px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td style="background:#fef3c7;border-left:4px solid #d97706;padding:9px 14px;font-family:${SANS};font-size:13px;line-height:19px;color:#78350f"><b>Liquidez atrasada.</b> ${esc(S.aviso)}</td>
</tr></table></td></tr>`;
    const linea = [S.minimo ? `REPO ${n(S.tasa)}% con el BCRA adentro (${S.sobrePiso >= 0 ? 'al menos ' : ''}${sg(S.sobrePiso)} pts)` : `REPO sin el BCRA ${n(S.tasa)}% (${sg(S.sobrePiso)} pts)`,
      S.bcra == null ? (S.minimo ? 'lo que absorbió el BCRA, sin dato' : 'tasa en el piso') : `BCRA absorbió $ ${n(S.bcra)} bill.${S.bcraOficial ? '' : ' (est.)'}`,
      S.cal.length ? S.cal.join(' y ') : 'sin calendario'].join(' · ');
    bloqueSem = `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td valign="top" width="1" style="padding-right:10px"><span style="display:inline-block;background:${sc[0]};border-radius:999px;padding:2px 10px;font-family:${SANS};font-size:11px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:${sc[1]};white-space:nowrap">&#9679;&nbsp;${sc[2]}</span></td>
  <td valign="top" style="font-family:${SANS};font-size:13px;line-height:19px;color:${C.tinta}">${esc(linea)}</td>
</tr></table>
<p style="margin:6px 0 0 0;font-family:${SANS};font-size:12px;line-height:17px"><a href="${PUBLICADA}#liquidez" style="color:${C.acento};font-weight:600;text-decoration:none">Ver el comentario en la app &rsaquo;</a></p>`;
  }

  // Hoy: el tipo a la izquierda, lo que hay a la derecha.
  const sub = t => t ? `<div style="font-size:12px;line-height:17px;color:${C.tinta3}">${t}</div>` : '';
  const item = (txt, s) => `<div style="padding:2px 0">${txt}${sub(s)}</div>`;
  // Un título con la cantidad y un renglón por cosa; si el renglón se parte (en el
  // celular), la sangría lo deja abajo del texto y no del punto.
  const renglon = x => `<div style="font-size:12px;line-height:17px;color:${C.tinta2};padding:1px 0 1px 22px;text-indent:-12px">&middot;&nbsp; ${x}</div>`;
  const lista = (uno, varios, filas) => filas.length
    ? item(filas.length > 1 ? `<b>${varios}</b> <span style="color:${C.tinta3}">${filas.length}</span>` : `<b>${uno}</b>`) + filas.map(renglon).join('')
    : null;
  const fila = (et, items, primera) => `<tr>
  <td valign="top" width="92" style="font-family:${SANS};font-size:11px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:${C.tinta3};padding:7px 8px 5px 0;${primera ? '' : `border-top:1px solid ${C.linea};`}">${et}</td>
  <td valign="top" style="font-family:${SANS};font-size:13px;line-height:19px;color:${C.tinta};padding:5px 0;${primera ? '' : `border-top:1px solid ${C.linea};`}">${items.join('')}</td></tr>`;

  const datos = [];
  for (const e of evHoy.filter(e => ['ipc_nacion', 'ipc_caba', 'indec', 'fomc', 'custom'].includes(e.tipo))) {
    let s = '';
    // Día de IPC: lo que esperaba el REM para el mes que se publica y lo que
    // descuenta la curva para los próximos tres meses, contra el REM de esos meses.
    if (e.tipo === 'ipc_nacion') {
      const p = pd(hoy), ref = new Date(p.getFullYear(), p.getMonth() - 1, 1);
      const r = (d.remIpc || []).find(x => x.mes === iso(ref).slice(0, 7));
      const im = F && F.implicitas && F.implicitas[0], rt = F && F.rem && F.rem.tenores && F.rem.tenores[0];
      s = [r ? `REM ${n(r.v, 1)}%` : '', im && rt && im.inflaMensual != null ? `la curva descuenta ${n(im.inflaMensual)}% mensual a 90 días (REM ${n(rt.infla.mensual)}%)` : ''].filter(Boolean).join(' · ');
    }
    const quien = e.tipo === 'fomc' ? 'Fed' : (e.fuente === 'INDEC' || e.fuente === 'Ciudad') ? e.fuente : '';
    datos.push(item(`${e.hora ? `<span style="font-family:${MONO};color:${C.tinta3}">${esc(e.hora)}</span>&nbsp; ` : ''}<b>${esc(e.corto || e.titulo)}</b>${quien ? ` <span style="color:${C.tinta3}">${quien}</span>` : ''}`, s));
  }
  const emis = [];
  for (const e of evHoy) {
    if (e.tipo === 'liquidacion' && d.ultLic && d.ultLic.liquidacion === hoy) {
      const L = d.ultLic, ro = L.rollover;
      emis.push(item(`Liquida la licitación del Tesoro del ${diaCorto(L.fecha)}: adjudicado ${esc(L.adjudicado)}, rollover ${ro ? (ro.est ? 'estimado ' : '') + n(ro.v, 1) + '%' : '—'}`, esc(L.instrumentos.join(', '))));
    } else if (e.tipo === 'liquidacion') emis.push(item(esc(e.titulo)));
    else if (e.tipo === 'licitacion') emis.push(item('<b>Licitación del Tesoro</b>', esc(e.desc || e.titulo)));
    else if (e.tipo === 'llamado') emis.push(item(esc(e.titulo)));
    else if (e.tipo === 'lic_on') {
      // La página de ONs las manda en un solo texto, separadas por " · ": una por renglón.
      const ls = String(e.titulo || '').split(' · ').map(x => x.trim()).filter(Boolean);
      if (ls.length) emis.push(lista('Licitación del MAE', 'Licitaciones del MAE', ls.map(esc)));
    }
  }
  // Vencen y pagan: como las licitaciones, un renglón por bono, ON o futuro.
  const tk = (t, d) => `<b style="color:${C.tinta}">${esc(t)}</b>${d ? ` <span style="color:${C.tinta3}">${esc(d)}</span>` : ''}`;
  // Las ONs llegan de la página de ONs en un texto: "Vence: A, B · Renta o amortización: C".
  const onsDe = (e, clave) => {
    const parte = String(e.desc || '').split(' · ').find(x => x.startsWith(clave));
    return parte ? parte.slice(parte.indexOf(':') + 1).split(',').map(x => x.trim()).filter(Boolean) : [];
  };
  const pagoOn = evHoy.filter(e => e.tipo === 'pago_on');
  const filasVence = [
    ...evHoy.filter(e => e.tipo === 'vencimiento').map(e => tk(e.ticker, e.desc)),
    ...pagoOn.flatMap(e => onsDe(e, 'Vence')).map(t => tk(t, 'ON')),
    ...evHoy.filter(e => e.tipo === 'futuro').map(e => tk(String(e.titulo || '').replace(/^Vence el f/, 'F'), 'A3')),
  ];
  const filasPaga = [
    ...evHoy.filter(e => e.tipo === 'pago').map(e => tk(e.ticker, e.desc)),
    ...pagoOn.flatMap(e => onsDe(e, 'Renta')).map(t => tk(t, 'ON · renta o amortización')),
  ];
  const vtos = [lista('Vence', 'Vencen', filasVence), lista('Paga', 'Pagan', filasPaga)].filter(Boolean);
  const filasHoy = [['Datos', datos], ['Emisiones', emis], ['Vencen y pagan', vtos]].filter(r => r[1].length);
  const bloqueHoy = filasHoy.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${filasHoy.map((r, i) => fila(r[0], r[1], i === 0)).join('')}</table>`
    : nada('Sin datos, emisiones ni vencimientos.');

  // Feriados de las próximas dos semanas, en un renglón.
  const hasta = new Date(pd(hoy).getTime() + 16 * 864e5);
  const fAR = Object.entries(ev).filter(([, es]) => es.some(e => e.tipo === 'feriado')).map(([f]) => f);
  const y = pd(hoy).getFullYear(), fUS = [...feriadosUS(y), ...feriadosUS(y + 1)];
  const ferTxt = [...new Set([...fAR, ...fUS])].filter(f => f > hoy && pd(f) <= hasta).sort().map(f => {
    const ar = fAR.includes(f), us = fUS.includes(f);
    return `<span style="white-space:nowrap"><span style="font-family:${MONO}">${diaCorto(f)}</span> ${ar && us ? 'Argentina y EE.UU.' : ar ? 'Argentina' : 'EE.UU. (no liquida el dólar)'}</span>`;
  }).join(`<span style="color:${C.tinta3}"> &nbsp;·&nbsp; </span>`);

  const titular = fechaLarga(hoy).replace(/^./, c => c.toUpperCase());
  const asunto = `bonos-ar · ${diaCorto(hoy)}${S ? ' · liquidez en ' + sc[2].toLowerCase() + (S.atrasado ? ` (del ${S.ultima})` : '') : ''}`;
  const pre = [S ? `Liquidez en ${sc[2].toLowerCase()}` : '', ...evHoy.filter(e => e.tipo === 'ipc_nacion').map(e => `${e.corto} a las ${e.hora}`),
    ...(() => { const v = evHoy.filter(e => e.tipo === 'vencimiento'); return v.length ? [`vencen ${v.map(e => e.ticker).join(' y ')}`] : []; })()].filter(Boolean).join(' · ');

  const html = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>${esc(asunto)}</title></head>
<body style="margin:0;padding:0;background:${C.fondo}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(pre)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.fondo}"><tr><td align="center" style="padding:16px 10px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
<tr><td style="padding:0 4px 10px 4px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="font-family:${SERIF};font-size:22px;line-height:26px;color:${C.tinta}">${titular}</td>
    <td align="right" style="font-family:${MONO};font-size:11px;letter-spacing:1px;color:${C.acento};white-space:nowrap">BONOS-AR</td>
  </tr></table>
</td></tr>
${avisoSem}${bloque('Dólar', F ? `cierre del ${diaCorto(F.fin)} contra el ${diaCorto(F.ini)}` : '', bloqueFX)}
${bloque('Liquidez', notaSem, bloqueSem)}
${bloque('Hoy', diaCorto(hoy), bloqueHoy)}
${ferTxt ? bloque('Feriados que vienen', '', `<div style="font-family:${SANS};font-size:13px;line-height:20px;color:${C.tinta}">${ferTxt}</div>`) : ''}
<tr><td style="padding:2px 4px 0 4px;font-family:${SANS};font-size:12px;line-height:18px;color:${C.tinta2}">
  Morning Brief a las 9:30 en <a href="${PUBLICADA}#usd" style="color:${C.acento}">bonos-ar</a> (USD › Comentario).
  <div style="font-size:11px;color:${C.tinta3};padding-top:4px">Números de la app bonos-ar. No es una recomendación de inversión.</div>
</td></tr>
</table></td></tr></table></body></html>`;
  return { html, asunto };
}

// ── El envío ────────────────────────────────────────────────────────────────
const lista = s => String(s || '').split(/[,;]/).map(x => x.trim()).filter(Boolean);
const destinatarios = () => lista(MAIL.para || MAIL.de);
const ocultos = () => lista(MAIL.cco);
// Cuántos, nunca quiénes: el log queda en la PC, pero las direcciones no tienen
// por qué andar en ningún archivo.
const aQuienes = () => `${destinatarios().length} en Para${ocultos().length ? ` y ${ocultos().length} en copia oculta` : ''}`;

// Gmail por SMTP, con nodemailer (el workflow lo instala junto con playwright).
async function enviarGmail(html, asunto) {
  let nodemailer = null;
  for (const c of ['nodemailer', PW_FIJO && path.join(PW_FIJO, 'node_modules', 'nodemailer'), path.join(process.cwd(), 'node_modules', 'nodemailer')].filter(Boolean)) {
    try { nodemailer = require(c); break; } catch (e) { /* el siguiente */ }
  }
  if (!nodemailer) throw new Error('falta nodemailer: npm install nodemailer');
  // 465 es TLS directo; 587 (el del agente de ONs) arranca en claro y pasa a TLS.
  const port = Number(MAIL.port) || 465;
  const t = nodemailer.createTransport({ host: MAIL.host || 'smtp.gmail.com', port, secure: port === 465, requireTLS: port !== 465,
    auth: { user: MAIL.de, pass: MAIL.pass.replace(/\s+/g, '') } });
  try {
    await t.sendMail({ from: { name: 'bonos-ar', address: MAIL.de }, to: destinatarios(), ...(ocultos().length ? { bcc: ocultos() } : {}), subject: asunto, html });
  } catch (e) {
    // 535 / 534: la contraseña de aplicación no vale o falta la verificación en dos pasos.
    throw new Error(`Gmail no mandó el mail: ${e.responseCode || ''} ${String(e.response || e.message).split('\n')[0]}`);
  }
}

// Microsoft Graph con credenciales de aplicación: un token y un sendMail. La app
// de Microsoft 365 tiene que tener Mail.Send limitado a la casilla que manda.
async function enviarGraph(html, asunto) {
  const { MS_TENANT_ID: tenant, MS_CLIENT_ID: id, MS_CLIENT_SECRET: secreto } = process.env, de = MAIL.de;
  const r1 = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: id, client_secret: secreto, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
  });
  const t = await r1.json().catch(() => ({}));
  if (!r1.ok || !t.access_token) throw new Error(`Microsoft no dio el token (HTTP ${r1.status}): ${t.error || ''} ${String(t.error_description || '').split('\n')[0]}`);
  const r2 = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(de)}/sendMail`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + t.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ saveToSentItems: true, message: {
      subject: asunto, body: { contentType: 'HTML', content: html },
      toRecipients: destinatarios().map(address => ({ emailAddress: { address } })),
      bccRecipients: ocultos().map(address => ({ emailAddress: { address } })),
    } }),
  });
  if (r2.status !== 202) {
    const e = await r2.json().catch(() => ({}));
    throw new Error(`Microsoft no mandó el mail (HTTP ${r2.status}): ${(e.error && (e.error.code + ' ' + e.error.message)) || ''}`);
  }
}

(async () => {
  let servidor = null;
  if (opt('servir', null)) {
    try { servidor = await servir(opt('servir')); APP = servidor.url; }
    catch (e) { APP = PUBLICADA; console.log(`  ! ${e.message}: va contra la app publicada.`); }
  }
  try {
    const d = await juntar();
    if (!d.habil) { console.log(`${d.hoy}: hoy no hay rueda, no sale el mail.`); return; }
    const { html, asunto } = armar(d);
    console.log(`${d.hoy} · ${asunto}`);
    console.log(`  app: ${APP} · dólar: ${d.ficha ? d.ficha.ini + ' → ' + d.ficha.fin : 'SIN DATOS'} · liquidez: ${d.sem ? d.sem.nivel + (d.sem.atrasado ? ' (atrasada, ' + d.sem.ultima + ')' : '') : 'SIN DATOS'}`
      + ` · eventos de hoy: ${(d.ev[d.hoy] || []).length} · agenda de ONs: ${d.onsAgenda ? 'sí' : 'NO'}`);
    if (d.errores.length) console.log(`  errores de la página: ${d.errores.slice(0, 3).join(' | ')}`);
    if (SALIDA) { fs.writeFileSync(SALIDA, html); console.log(`  → ${SALIDA} (${html.length} bytes)`); }
    if (!flag('enviar')) return;
    const gmail = !!MAIL.pass, graph = ['MS_TENANT_ID', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET'].every(k => !!process.env[k]);
    const faltan = [...(gmail || graph ? [] : ['la contraseña (GMAIL_APP_PASSWORD, o SMTP_PASSWORD en --env)']),
      ...(MAIL.de ? [] : ['la casilla que lo manda (MAIL_DE, o SMTP_USER en --env)'])];
    if (faltan.length) throw new Error(`No se mandó: falta ${faltan.join(' y ')}.`);
    if (gmail) await enviarGmail(html, asunto); else await enviarGraph(html, asunto);
    console.log(`  ✓ mandado por ${gmail ? 'Gmail' : 'Microsoft 365'}, ${aQuienes()}`);
  } finally {
    if (servidor) { servidor.srv.closeAllConnections(); servidor.srv.close(); }
  }
// El log del repo público es de cualquiera: si el servidor de correo devuelve una
// dirección (un destinatario rechazado), se tapa antes de imprimirla.
})().catch(e => { console.error('✗', String(e.message).replace(/[^\s<>"'@,;:]+@[^\s<>"'@,;:]+/g, '<dirección>')); process.exit(1); });
