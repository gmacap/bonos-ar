// Completa credito_ruedas con las ruedas cerradas de Crédito $ que falten.
//
//   node .github/scripts/credito-ruedas.js
//   DRY_RUN=1 APP_URL=http://localhost:8000/ node .github/scripts/credito-ruedas.js
//
// Abre la app en un navegador headless y corre su propio croArchivar: la misma
// lectura de BYMA, la misma corrección por pagos y la misma TIR que se ven en
// pantalla. BYMA corta si se le piden muchas series juntas, así que la lectura
// va de a dos bonos y tarda alrededor de un minuto.
//
// Con DRY_RUN=1 no se loguea ni escribe: cuenta lo que guardaría.
// Requiere los secrets SUPABASE_BOT_EMAIL y SUPABASE_BOT_PASSWORD.

const { chromium } = require('playwright');

const { appUrl } = require('./app-url');
const APP_URL = appUrl();
const EMAIL = process.env.SUPABASE_BOT_EMAIL;
const PASSWORD = process.env.SUPABASE_BOT_PASSWORD;
const DRY = process.env.DRY_RUN === '1';

function fatal(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

(async () => {
  if (!DRY && (!EMAIL || !PASSWORD))
    fatal('Faltan los secrets SUPABASE_BOT_EMAIL / SUPABASE_BOT_PASSWORD.');

  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(120000);
  page.on('pageerror', e => console.error('  [pageerror]', e.message));

  try {
    console.log(`→ Abriendo la app (${APP_URL})...`);
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof supa !== 'undefined' && supa.auth && typeof croArchivar === 'function', null, { timeout: 60000 })
      .catch(() => fatal('La app no tiene croArchivar: ¿es una versión sin Crédito $?'));

    if (!DRY) {
      console.log('→ Autenticando como bot...');
      const login = await page.evaluate(async ([email, password]) => {
        const { data, error } = await supa.auth.signInWithPassword({ email, password });
        return error ? { ok: false, error: error.message } : { ok: true, uid: data.user.id };
      }, [EMAIL, PASSWORD]);
      if (!login.ok) fatal(`Login rechazado: ${login.error}`);
      console.log(`  autenticado (uid ${login.uid.slice(0, 8)}…)`);
    }

    // La TIR de los TAMAR y BADLAR usa el sendero de Proyecciones, que carga
    // con la app. Sin él esos bonos se guardarían sin TIR.
    console.log('→ Esperando la carga de la app (20 s)...');
    await page.waitForTimeout(20000);

    console.log('→ Leyendo BYMA y completando el archivo...');
    const r = await page.evaluate(async seco => {
      try {
        const x = await croArchivar({ seco });
        delete x.filas;
        return x;
      } catch (e) { return { error: e.message || String(e) }; }
    }, DRY);
    if (r.error) fatal(`croArchivar: ${r.error}`);

    const rango = r.ruedas.length ? `${r.ruedas[0]} a ${r.ruedas[r.ruedas.length - 1]}` : '—';
    console.log(`\n  ya guardadas  ${r.guardadas}`);
    console.log(`  ${DRY ? 'guardaría' : 'nuevas'}       ${r.nuevas} filas, ${r.ruedas.length} ruedas (${rango}), ${r.conTir} con TIR`);
    console.log(`  bonos         ${r.bonos} leídos, ${r.fallas} sin respuesta de BYMA`);
    if (r.esperan.length) console.log(`  esperan pago  ${r.esperan.join(', ')}`);

    // BYMA cortó: lo que falta se completa en la próxima corrida, pero que se vea.
    if (r.fallas > r.bonos / 2) fatal(`BYMA no respondió para ${r.fallas} de ${r.bonos} bonos.`);
    if (r.nuevas && !r.conTir) fatal('Se leyeron cierres pero ninguno con TIR: la valuación no corrió.');

    if (!DRY && r.nuevas) {
      const n = await page.evaluate(async () => (await croDbLeer('fecha,ticker')).length);
      console.log(`  en la tabla   ${n} filas`);
      if (n < r.guardadas + r.nuevas) fatal(`Se mandaron ${r.nuevas} filas y la tabla tiene ${n}: revisar permisos.`);
    }
    console.log(`\n✓ ${DRY ? 'Prueba sin escribir.' : 'Archivo al día.'}\n`);
  } finally {
    await browser.close();
  }
})().catch(e => fatal(e.message));
