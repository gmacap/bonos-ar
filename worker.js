// ═══════════════════════════════════════════════════════════════════════════════
// royal-resonance-d470  —  worker.js
// Rutas: /mae · /byma · /brief (POST) · /t0 (POST) · /test-snapshot (POST) · /version · BCRA proxy (default)
//        scheduled crons (lunes a viernes): 17:20 y 18/19/20 ART disparan
//        workflows de GitHub (ver DISPAROS)
//
// /rofex y /iol se eliminaron: /rofex apuntaba al entorno demo de Primary
// (api.remarkets.primary.com.ar) y /iol exigía credenciales personales de IOL que
// nunca funcionaron para market data. Los futuros de dólar ahora salen del MAE,
// que es público y no pide autenticación.
//
// Variables de entorno a agregar en Cloudflare Dashboard → Settings → Variables:
//   SUPABASE_URL          https://xxx.supabase.co
//   SUPABASE_SERVICE_KEY  service_role key (bypasa RLS)          [encrypted]
//   SNAPSHOT_TOKEN        secreto para POST /test-snapshot        [encrypted]
//                         Sin esta variable, /test-snapshot devuelve 503.
//                         Generar con: openssl rand -hex 32
//   BRIEF_TOKEN           secreto para POST /brief                [encrypted]
//                         Sin esta variable, /brief devuelve 503. El mismo
//                         valor va como network secret del entorno de la nube
//                         (Authorization: Bearer …), y sólo ahí.
//   T0_TOKEN              secreto para POST /t0                   [encrypted]
//                         Sin esta variable, /t0 devuelve 503. El mismo valor
//                         va en la variable de usuario BONOS_T0_TOKEN de la PC
//                         donde corre tools/t0-puente.ps1, y sólo ahí.
//   GH_DISPATCH_TOKEN     token de GitHub para disparar workflows  [encrypted]
//                         Fine-grained, sólo gmacap/bonos-ar, permiso
//                         Actions: Read and write (nada más). Sin esta variable
//                         los crons de disparo no hacen nada y lo dejan en el log.
//
// Seguridad (ver ALLOWED_ORIGINS / MAE_ALLOWED_PATHS más abajo):
//   · CORS restringido a los orígenes de la app (antes era '*')
//   · /mae sólo acepta paths de una allowlist, no una URL del llamador; el REPO
//     del día (/repo-hoy) lo arma el Worker con la fecha de hoy
//   · /test-snapshot exige X-Snapshot-Token (antes: sin autenticación)
//   · Los parámetros del proxy BCRA se validan antes de interpolarse
//
// Cron triggers (Cloudflare Dashboard → Workers & Pages → royal-resonance-d470
// → Settings → Trigger events → Cron Triggers), en UTC:
//   20 20 * * MON-FRI     17:20 ART  dispara daily-snapshot.yml
//   0 21-23 * * MON-FRI   18, 19 y 20 ART  dispara licitaciones.yml
// Los días van con nombre: en Cloudflare el 1 es domingo, no lunes como en
// GitHub, así que "1-5" es de domingo a jueves. Con "1-5" el 18/12/2026, viernes,
// no disparó nada. La ruta sale del texto del cron y, si está escrito de otra
// forma (como estos, con MON-FRI), de la hora del disparo. Por el texto se puede probar desde el editor de
// Cloudflare: pestaña Schedule, "20 20 * * 1-5", Trigger. Si GitHub rechaza el
// pedido o falta el token, el disparo termina con error: se ve en la consola del
// editor y en la lista de eventos del cron, sin tener que activar los logs.
// El de las 17:15 (takeDailySnapshot) no está puesto, y el 16/12/2026 se vio que
// no lo estaba desde hacía tiempo: el archivo no tiene ni una fila sin TIR, que
// es lo que deja. No conviene volver a ponerlo: pisa sólo el precio, y si la
// corrida de las 17:20 falla, el cierre queda con precio de las 17:15 y TIR de
// otro momento. La ruta queda por /test-snapshot.
// ═══════════════════════════════════════════════════════════════════════════════

// Qué versión está publicada. El Worker se pega a mano en Cloudflare y desde
// afuera no hay otra forma de saber si el último pegado quedó: GET /version.
// Cambiarla cada vez que se toca este archivo.
const VERSION = '2026-12-17 · T+1 en vivo del Trader';

// Devuelve 'YYYY-MM-DD' en hora argentina (UTC-3, sin DST)
function todayAR() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
}

// ── Precios data912.com ────────────────────────────────────────────────────────
function apiBestPrice(api) {
  if (!api) return null;
  if (api.c > 0) return api.c;
  const bid = api.px_bid||0, ask = api.px_ask||0;
  if (bid > 0 && ask > 0) return (bid + ask) / 2;
  return ask || bid || null;
}
async function fetchData912() {
  const ts = Date.now();
  const [rN, rB] = await Promise.all([
    fetch(`https://data912.com/live/arg_notes?_=${ts}`).then(r => r.json()),
    fetch(`https://data912.com/live/arg_bonds?_=${ts}`).then(r => r.json()),
  ]);
  return new Map([...rN, ...rB].map(x => [x.symbol, x]));
}

// ── Supabase helpers ───────────────────────────────────────────────────────────
function supaHeaders(env) {
  return {
    'apikey': env.SUPABASE_SERVICE_KEY,
    'Authorization': `Bearer ${env.SUPABASE_SERVICE_KEY}`,
    'Content-Type': 'application/json',
  };
}
async function supaGet(env, path) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { headers: supaHeaders(env) });
  if (!res.ok) throw new Error(`Supabase GET ${path} → ${res.status}: ${await res.text()}`);
  return res.json();
}
async function supaUpsert(env, table, rows, onConflict) {
  const qs = onConflict ? `?on_conflict=${onConflict}` : '';
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}${qs}`, {
    method: 'POST',
    headers: { ...supaHeaders(env), 'Prefer': 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(rows),
  });
  if (!res.ok) throw new Error(`Supabase upsert ${table} → ${res.status}: ${await res.text()}`);
}

// ── Snapshot diario ────────────────────────────────────────────────────────────
// El Worker solo guarda precios. El frontend calcula TIR/MD desde el precio
// histórico + la definición estática del bono.
//
// Para USD (BOP/BON/GLO) los precios en data912 no están bajo bond.ticker sino
// bajo los símbolos de EQUIV_DATA (ej. "GD30D" para MEP de GD30).
// Se usa el precio MEP (row.mep) como precio USD de referencia.
async function takeDailySnapshot(env) {
  const todayStr = todayAR();

  const KEYS = [
    'bonosAR_glo_v1', 'bonosAR_bon_v1', 'bonosAR_bop_v1',
    'bonosAR_lecaps_v1', 'bonosAR_cer_bonds_v1',
    'bonosAR_tamar_bonds_v1', 'bonosAR_dlk_bonds_v1',
    'bonosAR_equiv_v1',
  ];
  const USD_SECTORS = new Set(['GLO', 'BON', 'BOP']);
  const SECTOR = {
    bonosAR_glo_v1:         'GLO',
    bonosAR_bon_v1:         'BON',
    bonosAR_bop_v1:         'BOP',
    bonosAR_lecaps_v1:      'TF',
    bonosAR_cer_bonds_v1:   'CER',
    bonosAR_tamar_bonds_v1: 'TAMAR',
    bonosAR_dlk_bonds_v1:   'DLK',
  };

  const [priceMap, sharedRows] = await Promise.all([
    fetchData912(),
    supaGet(env, `shared_data?key=in.(${KEYS.join(',')})&select=key,value`),
  ]);

  // Construir mapa equiv: bond.ticker → {ars, mep, cable}
  const equivRaw = sharedRows.find(r => r.key === 'bonosAR_equiv_v1');
  const equivList = equivRaw ? (Array.isArray(equivRaw.value) ? equivRaw.value : JSON.parse(equivRaw.value)) : [];
  const equivMap = new Map(equivList.map(e => [e.ticker, e]));

  const rows = [];
  for (const row of sharedRows) {
    const sector = SECTOR[row.key];
    if (!sector) continue; // bonosAR_equiv_v1 no tiene sector
    const bonds = Array.isArray(row.value) ? row.value : JSON.parse(row.value);

    for (const bond of bonds) {
      let price = null;

      if (USD_SECTORS.has(sector)) {
        // USD: buscar por símbolo MEP (precio en dólares)
        const eq = equivMap.get(bond.ticker);
        const sym = eq?.mep || eq?.cable;
        if (sym) price = apiBestPrice(priceMap.get(sym));
      } else {
        // ARS: buscar directamente por ticker
        price = apiBestPrice(priceMap.get(bond.ticker));
      }

      if (!price) continue;
      rows.push({ snapshot_date: todayStr, ticker: bond.ticker, sector, price: +price.toFixed(4) });
    }
  }

  // Deduplicar por (sector, ticker): hay tickers que viven en dos sectores
  // (TXMJ9/TXMJ8/TXMD8/TXMD9/TXMJ0 en CER y TAMAR; TMVE8 en TAMAR y DLK).
  // Con clave sólo por ticker se perdía una de las dos filas en silencio.
  const deduped = [...new Map(rows.map(r => [`${r.sector}|${r.ticker}`, r])).values()];

  if (deduped.length) await supaUpsert(env, 'bond_price_snapshots', deduped, 'snapshot_date,ticker,sector');
  return deduped.length;
}

// ── Disparos a horario ─────────────────────────────────────────────────────────
// GitHub atrasa las corridas programadas, y mucho: entre el 01 y el 16/12/2026 el
// snapshot de las 17:20 salió con 12,7 horas de mediana y el resultado de la
// licitación del 11/12 recién entró el 12 a la 01:09. El cron de Cloudflare sale
// en el minuto; desde acá se le pide la corrida a GitHub (workflow_dispatch) y
// arranca en segundos. Los crons de GitHub siguen como respaldo.
// Clave: minuto del día en UTC de la hora programada.
const GH_REPO = 'gmacap/bonos-ar';
const DISPAROS = {
  [20 * 60 + 20]: 'daily-snapshot.yml',   // 17:20 ART
  [21 * 60]:      'licitaciones.yml',     // 18:00 ART
  [22 * 60]:      'licitaciones.yml',     // 19:00 ART
  [23 * 60]:      'licitaciones.yml',     // 20:00 ART
};
const DISPAROS_CRON = {
  '20 20 * * 1-5':   'daily-snapshot.yml',
  '0 21-23 * * 1-5': 'licitaciones.yml',
};
const SNAPSHOT_MIN = 20 * 60 + 15;        // 17:15 ART

async function ghDispatch(env, workflow) {
  if (!env.GH_DISPATCH_TOKEN)
    throw new Error(`[cron] falta GH_DISPATCH_TOKEN en Settings → Variables and Secrets: ${workflow} no se dispara`);
  const r = await fetch(`https://api.github.com/repos/${GH_REPO}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'bonos-ar-worker',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (r.status !== 204)
    throw new Error(`[cron] ${workflow}: GitHub respondió ${r.status} ${(await r.text()).slice(0, 200)}`);
  console.log(`[cron] ${workflow} disparado (GitHub respondió 204)`);
  return true;
}

// ── Seguridad ──────────────────────────────────────────────────────────────────
// Orígenes autorizados a llamar al Worker desde un navegador.
// Si algún día servís la app desde otro dominio, agregalo acá.
const ALLOWED_ORIGINS = [
  'https://gmacap.github.io',
  'http://localhost:8000',
  'http://localhost:5500',
  'http://127.0.0.1:8000',
  'http://127.0.0.1:5500',
];

// Proxy MAE: el mercado mayorista no manda header CORS, así que el navegador no
// puede pedirle directo. A diferencia del viejo proxy /iol, que aceptaba una URL
// arbitraria por querystring y hubo que endurecer después, acá la allowlist es de
// paths completos: no hay parámetro que el llamador pueda torcer.
const MAE_BASE = 'https://api.marketdata.mae.com.ar';
// BYMA, datos abiertos (con unos 15 minutos de demora): el respaldo de precios
// de la app cuando data912 no responde. La app lo pide directo y, si su red no
// llega a BYMA, por acá. Sólo los dos paneles que usa, por nombre.
const BYMA_FREE = 'https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free';
const BYMA_PANELES = ['public-bonds', 'lebacs'];
const MAE_ALLOWED_PATHS = [
  '/api/mercado/resumen/FOR',   // FOREX mayorista — UST$T plazo 000 es el contado
  '/api/mercado/resumen/DDF',   // Dólar Diferido a Fix — curva de futuros
];
// El REPO en pesos del día, por rueda (REPO, REPX, simultáneas…): volumen y tasa
// promedio acumulados, apertura, última, máxima y mínima. La consulta del MAE
// lleva la fecha, así que la arma el Worker con la de hoy en Buenos Aires: el
// llamador sólo nombra la ruta y no pasa nada que se interpole.
const MAE_REPO_HOY = '/repo-hoy';
function maeDestino(path) {
  if (MAE_ALLOWED_PATHS.includes(path)) return MAE_BASE + path;
  if (path === MAE_REPO_HOY) {
    const hoy = todayAR();
    return MAE_BASE + '/api/mercado/titulo/historicorepo?oTitulo=' +
      encodeURIComponent(JSON.stringify({ fechaDesde: hoy, fechaHasta: hoy }));
  }
  return null;
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const h = {
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Snapshot-Token',
    'Vary': 'Origin',
  };
  if (ALLOWED_ORIGINS.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

function jsonError(msg, status, cors) {
  return new Response(JSON.stringify({ ok: false, error: msg }),
    { status, headers: { 'Content-Type': 'application/json', ...cors } });
}

// El brief como fila de la tabla, o el motivo por el que no se acepta. Sólo
// pasan los campos conocidos, con su forma y un largo máximo.
function briefFila(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'Cuerpo inválido';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') || isNaN(Date.parse(b.fecha))) return 'fecha inválida (YYYY-MM-DD)';
  if (typeof b.markdown !== 'string' || !b.markdown.trim() || b.markdown.length > 60000) return 'markdown inválido';
  if (typeof b.generado !== 'string' || isNaN(Date.parse(b.generado))) return 'generado inválido (ISO 8601)';
  const fuentes = Array.isArray(b.fuentes) ? b.fuentes : [];
  if (fuentes.length > 100) return 'demasiadas fuentes';
  if (fuentes.some(f => !f || typeof f.url !== 'string' || !/^https:\/\//.test(f.url) || f.url.length > 1000))
    return 'cada fuente necesita una url https';
  return {
    fecha: b.fecha,
    generado: new Date(b.generado).toISOString(),
    actualizado: typeof b.actualizado === 'string' ? b.actualizado.slice(0, 60) : null,
    palabras: Number.isInteger(b.palabras) && b.palabras >= 0 ? b.palabras : null,
    markdown: b.markdown,
    fuentes: fuentes.map(f => ({ titulo: String(f.titulo || '').slice(0, 300), url: f.url })),
    modelo: typeof b.modelo === 'string' ? b.modelo.slice(0, 80) : null,
    subido: new Date().toISOString(),
  };
}

// El dólar en vivo como filas de fx_t0, o el motivo por el que no se acepta: el
// contado (AL30, AL30D y AL30C) y, desde el 17/12/2026, el de 24 hs (las mismas
// con " 24HS", como las nombra BYMA). Cada una a lo sumo una vez, con precios
// positivos o null.
const T0_ESPECIES = ['AL30', 'AL30D', 'AL30C', 'AL30 24HS', 'AL30D 24HS', 'AL30C 24HS'];
function t0Filas(b) {
  if (!b || typeof b !== 'object' || !Array.isArray(b.filas) || !b.filas.length || b.filas.length > T0_ESPECIES.length)
    return 'filas inválidas';
  const recibido = new Date().toISOString(), vistas = new Set(), out = [];
  const precio = v => v == null ? null : (typeof v === 'number' && isFinite(v) && v > 0 && v < 1e8 ? v : NaN);
  for (const f of b.filas) {
    if (!f || typeof f !== 'object' || !T0_ESPECIES.includes(f.especie) || vistas.has(f.especie)) return 'especie inválida';
    vistas.add(f.especie);
    const fila = { especie: f.especie, bid: precio(f.bid), offer: precio(f.offer), ultimo: precio(f.ultimo), cierre_ant: precio(f.cierre_ant) };
    if (Object.values(fila).some(x => Number.isNaN(x))) return `precio inválido en ${f.especie}`;
    let operado = null;
    if (f.operado != null) {
      if (typeof f.operado !== 'string' || f.operado.length > 40 || isNaN(Date.parse(f.operado))) return `operado inválido en ${f.especie}`;
      operado = new Date(f.operado).toISOString();
    }
    out.push({ ...fila, operado, recibido });
  }
  return out;
}

// Comparación en tiempo constante para no filtrar el token por timing
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ═══════════════════════════════════════════════════════════════════════════════
export default {
  async fetch(request, env) {
    const cors = corsHeaders(request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);

    if (url.pathname === '/version')
      return new Response(JSON.stringify({ version: VERSION }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors } });

    // ── Snapshot manual ────────────────────────────────────────────────────────
    // Escribe con SERVICE_ROLE (saltea RLS) → exige token compartido.
    // Configurar SNAPSHOT_TOKEN en Cloudflare → Settings → Variables (encrypted).
    if (url.pathname === '/test-snapshot') {
      if (request.method !== 'POST') return jsonError('POST required', 405, cors);
      if (!env.SNAPSHOT_TOKEN) return jsonError('SNAPSHOT_TOKEN no configurado en el Worker', 503, cors);
      if (!safeEqual(request.headers.get('X-Snapshot-Token') || '', env.SNAPSHOT_TOKEN))
        return jsonError('No autorizado', 401, cors);
      try {
        const n = await takeDailySnapshot(env);
        return new Response(JSON.stringify({ ok: true, rows: n, date: todayAR() }),
          { headers: { 'Content-Type': 'application/json', ...cors } });
      } catch (e) {
        console.error('test-snapshot:', e.message);
        return jsonError(e.message, 500, cors);
      }
    }

    // ── Morning Brief ──────────────────────────────────────────────────────────
    // POST /brief: lo manda la tarea en la nube de las 9:30, con la clave que
    // agrega la red de su entorno (Authorization: Bearer BRIEF_TOKEN). Escribe
    // con SERVICE_ROLE en la tabla briefs, que sólo leen el admin y los mails de
    // brief_lectores (supabase/brief.sql). La clave sirve sólo para esto: no lee
    // nada ni toca otra tabla. Una corrida repetida el mismo día reemplaza la
    // anterior.
    if (url.pathname === '/brief') {
      if (request.method !== 'POST') return jsonError('POST required', 405, cors);
      if (!env.BRIEF_TOKEN) return jsonError('BRIEF_TOKEN no configurado en el Worker', 503, cors);
      if (!safeEqual(request.headers.get('Authorization') || '', `Bearer ${env.BRIEF_TOKEN}`))
        return jsonError('No autorizado', 401, cors);
      const texto = await request.text();
      if (texto.length > 200000) return jsonError('Demasiado grande', 413, cors);
      let b;
      try { b = JSON.parse(texto); } catch (e) { return jsonError('JSON inválido', 400, cors); }
      const fila = briefFila(b);
      if (typeof fila === 'string') return jsonError(fila, 400, cors);
      try {
        await supaUpsert(env, 'briefs', [fila], 'fecha');
        return new Response(JSON.stringify({ ok: true, fecha: fila.fecha }),
          { headers: { 'Content-Type': 'application/json', ...cors } });
      } catch (e) {
        console.error('brief:', e.message);
        return jsonError('No se pudo guardar el brief', 502, cors);
      }
    }

    // ── T+0 y T+1 en vivo ──────────────────────────────────────────────────────
    // POST /t0: lo manda el puente de la PC de la mesa (tools/t0-puente.ps1),
    // que lee la hoja que Trader sincroniza con Excel (contado y 24 hs), con Authorization: Bearer
    // T0_TOKEN. Escribe con SERVICE_ROLE en fx_t0, que sólo lee el equipo
    // (supabase/fx-t0.sql). La clave sirve sólo para esto: no lee nada ni toca
    // otra tabla.
    if (url.pathname === '/t0') {
      if (request.method !== 'POST') return jsonError('POST required', 405, cors);
      if (!env.T0_TOKEN) return jsonError('T0_TOKEN no configurado en el Worker', 503, cors);
      if (!safeEqual(request.headers.get('Authorization') || '', `Bearer ${env.T0_TOKEN}`))
        return jsonError('No autorizado', 401, cors);
      const texto = await request.text();
      if (texto.length > 5000) return jsonError('Demasiado grande', 413, cors);
      let b;
      try { b = JSON.parse(texto); } catch (e) { return jsonError('JSON inválido', 400, cors); }
      const filas = t0Filas(b);
      if (typeof filas === 'string') return jsonError(filas, 400, cors);
      try {
        await supaUpsert(env, 'fx_t0', filas, 'especie');
        return new Response(JSON.stringify({ ok: true, filas: filas.length }),
          { headers: { 'Content-Type': 'application/json', ...cors } });
      } catch (e) {
        console.error('t0:', e.message);
        return jsonError('No se pudo guardar el T+0', 502, cors);
      }
    }

    // ── Proxy MAE ──────────────────────────────────────────────────────────────
    // GET /mae?path=/api/mercado/resumen/DDF · GET /mae?path=/repo-hoy
    // El path tiene que estar en la allowlist tal cual, o ser /repo-hoy: no se
    // arma por concatenación ni se aceptan querystrings del llamador.
    if (url.pathname === '/mae') {
      if (request.method !== 'GET') return jsonError('GET required', 405, cors);
      const path = url.searchParams.get('path') || '';
      const destino = maeDestino(path);
      if (!destino)
        return jsonError(`Path no permitido: ${path}`, 400, cors);

      const maeRes = await fetch(destino, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
      });
      const body = await maeRes.text();
      return new Response(body, {
        status: maeRes.status,
        // El MAE es intradiario: cachear acá escondería el último tick.
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors },
      });
    }

    // ── Proxy BYMA ─────────────────────────────────────────────────────────────
    // GET /byma?panel=public-bonds · GET /byma?panel=lebacs
    // El panel tiene que estar en la lista tal cual; el pedido a BYMA lo arma el
    // Worker, sin nada del llamador más que el nombre.
    if (url.pathname === '/byma') {
      if (request.method !== 'GET') return jsonError('GET required', 405, cors);
      const panel = url.searchParams.get('panel') || '';
      if (!BYMA_PANELES.includes(panel)) return jsonError(`Panel no permitido: ${panel}`, 400, cors);
      const bRes = await fetch(`${BYMA_FREE}/${panel}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: JSON.stringify({ page_size: 3000 }),
      });
      const body = await bRes.text();
      return new Response(body, {
        status: bRes.status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors },
      });
    }

    // ── Proxy BCRA (default) ───────────────────────────────────────────────────
    // Todos los parámetros se validan antes de interpolarse en la URL.
    const rxInt = /^\d{1,7}$/, rxDate = /^\d{4}-\d{2}-\d{2}$/;
    const id     = url.searchParams.get('id')     || '30';
    const desde  = url.searchParams.get('desde')  || '2002-01-01';
    const limit  = url.searchParams.get('limit')  || '15000';
    const offset = url.searchParams.get('offset') || '0';

    if (!rxInt.test(id))      return jsonError('id inválido', 400, cors);
    if (!rxDate.test(desde))  return jsonError('desde inválido (YYYY-MM-DD)', 400, cors);
    if (!rxInt.test(limit))   return jsonError('limit inválido', 400, cors);
    if (!rxInt.test(offset))  return jsonError('offset inválido', 400, cors);

    const lim = Math.min(parseInt(limit, 10), 15000);
    const bcraTarget = `https://api.bcra.gob.ar/estadisticas/v4.0/Monetarias/${id}?desde=${desde}&limit=${lim}&offset=${parseInt(offset, 10)}`;
    const resp = await fetch(bcraTarget, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' } });
    const body = await resp.text();
    return new Response(body, { status: resp.status, headers: { 'Content-Type': 'application/json', ...cors } });
  },

  // Crons: ver el encabezado. Se espera el disparo en vez de dejarlo en segundo
  // plano: así, si falla, el evento del cron queda marcado con error.
  async scheduled(event, env, ctx) {
    const t = new Date(event.scheduledTime);
    const min = t.getUTCHours() * 60 + t.getUTCMinutes();
    const wf = DISPAROS_CRON[String(event.cron || '').trim().replace(/\s+/g, ' ')] || DISPAROS[min];
    console.log(`[cron] "${event.cron}" (${t.toISOString()}) → ${wf || (min === SNAPSHOT_MIN ? 'snapshot de precios' : 'nada')}`);
    if (wf) { await ghDispatch(env, wf); return; }
    if (min === SNAPSHOT_MIN) { await takeDailySnapshot(env); return; }
  },
};

