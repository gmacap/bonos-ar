// Smoke test de la app publicada.
//
//   node .github/scripts/smoke.js
//
// No reemplaza a una suite de tests, pero cubre la clase de error que este
// archivo produce con más frecuencia: identificadores usados antes de
// declararse, y funciones que dejan de existir o cambian de firma tras un
// refactor. Ambos son invisibles hasta que alguien abre la pestaña afectada.
//
// Ya atajó dos: usdFamDRenderFlows con nombres de parámetro equivocados
// (ReferenceError al abrir cualquier bono USD) y onclick generados que
// apuntaban siempre a bop. Los dos pasaban node --check sin problema.

const { chromium } = require('playwright');

const USD_LABEL = { bop: 'Bopreales', bon: 'Bonares', glo: 'Globales' };
const { appUrl } = require('./app-url');
// Más que esto, en pb, en la última licitación es un cálculo roto y no un premio.
const LIC_PREMIO_MAX_SMOKE = 800;
const APP = appUrl();

let ok = 0, bad = 0;
const check = (cond, label, detalle = '') => {
  if (cond) { ok++;  console.log(`  \x1b[32mOK\x1b[0m    ${label}`); }
  else      { bad++; console.log(`  \x1b[31mFALLA\x1b[0m ${label}${detalle ? '  → ' + detalle : ''}`); }
};
// Para lo que depende de que el mercado haya operado. Sin precios en vivo la
// aserción no prueba nada, y hacerla fallar convertiría el domingo en un rojo
// que nadie mira.
const omitir = (label, motivo) =>
  console.log(`  \x1b[33m--\x1b[0m    ${label}: ${motivo}`);

(async () => {
  const browser = await chromium.launch();
  // En hora argentina, como los usuarios: el runner está en UTC, y entre las 21 y la
  // medianoche la fecha del navegador ya sería la de mañana (TODAY) y no la de hoyAR.
  const page = await browser.newPage({ timezoneId: 'America/Argentina/Buenos_Aires' });
  page.setDefaultTimeout(60000);

  const errores = [];
  const req400 = [];
  page.on('pageerror', e => errores.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errores.push(m.text()); });
  page.on('response', r => { if (r.status() >= 400) req400.push(`${r.status()} ${r.url().slice(0, 120)}`); });

  console.log(`\nSmoke test — ${APP}\n`);

  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof supa !== 'undefined', null, { timeout: 60000 });
  // Sin el refresco automático: en horario de rueda cae cada 5 minutos, pisa los
  // precios que un check acaba de escribir y vuelve a armar la tabla con una
  // casilla abierta. Los checks que lo necesitan llaman a refrescoCiclo a mano.
  await page.evaluate(() => { if (typeof _refrescoTimer !== 'undefined' && _refrescoTimer) { clearInterval(_refrescoTimer); _refrescoTimer = null; } });

  // Esperar la CONDICIÓN, no un tiempo fijo. Los precios USD dependen de que
  // supaLoadSharedData() traiga primero las equivalencias ticker → símbolo MEP,
  // y ese encadenamiento tarda distinto según de dónde se sirva la app. Con un
  // waitForTimeout el test quedaba atado a la suerte del timing.
  try {
    await page.waitForFunction(() => {
      const ars = typeof LECAPS !== 'undefined' && LECAPS.some(b => b.precio != null);
      const usd = [BOP_BONDS, BON_BONDS, GLO_BONDS].flat().some(b => b.lastPrecio != null);
      return ars && usd;
    }, null, { timeout: 90000 });
  } catch (e) {
    // Si no llegan, seguimos igual: los checks de abajo reportan qué faltó.
    const d = await page.evaluate(async () => {
      const out = {
        equiv: typeof EQUIV_DATA !== 'undefined' ? EQUIV_DATA.length : -1,
        usdBonos: [BOP_BONDS, BON_BONDS, GLO_BONDS].flat().length,
        moneda: typeof usdCurrency !== 'undefined' ? usdCurrency : '?',
        api: String(USD_PRICE_API),
        mercado: typeof mercadoActivo === 'function' ? mercadoActivo() : '?',
      };
      // Reproducir el camino real y ver dónde se corta
      try {
        const r = await usdFetchPriceMap();
        out.mapSize = Object.keys(r.map || {}).length;
        out.gd30d = r.map ? r.map['GD30D'] : undefined;
        const eq = (EQUIV_DATA || []).find(e => e.ticker === 'GD30');
        out.equivGD30 = eq ? JSON.stringify(eq) : 'no está';
      } catch (e) { out.errFetch = e.message; }
      try {
        await usdRefreshPrices();
        out.trasRefresh = [BOP_BONDS, BON_BONDS, GLO_BONDS].flat()
          .filter(b => b.lastPrecio != null).length;
      } catch (e) { out.errRefresh = e.message; }
      return out;
    });
    console.log('  \x1b[33m(timeout esperando precios)\x1b[0m');
    for (const [k, v] of Object.entries(d)) console.log(`     ${k}: ${v}`);
  }
  await page.waitForTimeout(3000);

  console.log('Fechas y días hábiles');
  const u = await page.evaluate(() => ({
    hoy: hoyAR(),
    fmt: fmtDate(parseDate('2026-03-01')),
    sab: esHabil(parseDate('2026-09-05')),
    lun: esHabil(parseDate('2026-09-07')),
    mercado: typeof mercadoActivo === 'function',
  }));
  check(/^\d{4}-\d{2}-\d{2}$/.test(u.hoy), 'hoyAR() con formato válido', u.hoy);
  check(u.fmt === '2026-03-01', 'fmtDate hace round-trip', u.fmt);
  check(u.sab === false, 'sábado no es hábil');
  check(u.lun === true, 'lunes sí es hábil');
  check(u.mercado, 'mercadoActivo() existe');

  console.log('\nCarga de precios');
  const px = await page.evaluate(() => ({
    ars: (typeof LECAPS !== 'undefined' ? LECAPS : []).filter(b => b.precio != null).length,
    arsTot: (typeof LECAPS !== 'undefined' ? LECAPS : []).length,
    usd: [BOP_BONDS, BON_BONDS, GLO_BONDS].flat().filter(b => b.lastPrecio != null).length,
    api: String(USD_PRICE_API),
  }));
  check(px.api.startsWith('https://'), 'USD_PRICE_API definido al arrancar', px.api);
  check(px.ars > 0, `LECAPS con precio: ${px.ars}/${px.arsTot}`);
  check(px.usd > 0, `bonos USD con precio: ${px.usd}`);

  // Libro: puntas y volumen. data912 mandaba seis campos por instrumento y la
  // app usaba uno. El monto es lo que decide si un spread se puede pagar.
  console.log('\nLibro: spread y volumen');
  const libro = await page.evaluate(async () => {
    await fetchAllPrices();
    await new Promise(r => setTimeout(r, 6000));
    const pesos = [LECAPS, CER_BONDS, TAMAR_BONDS, DLK_BONDS].flat();
    const usd = [BOP_BONDS, GLO_BONDS, BON_BONDS].flat();
    const conLibro = pesos.filter(b => b.bid > 0 && b.ask > 0);
    const conMonto = pesos.filter(b => b.monto > 0);
    // El spread es (ask − bid) sobre el medio, y el monto es nominales por
    // precio sobre 100: el campo crudo viene en láminas, no en plata.
    const x = conMonto[0] || null;
    return {
      pesos: pesos.length, conLibro: conLibro.length, conMonto: conMonto.length,
      usdConLibro: usd.filter(b => b.lastBid > 0 && b.lastAsk > 0).length,
      usdConMonto: usd.filter(b => b.lastMonto > 0).length,
      spreadOk: conLibro.every(b => {
        const s = libroSpread(b.bid, b.ask);
        return s == null || Math.abs(s - (b.ask - b.bid) / ((b.ask + b.bid) / 2) * 100) < 1e-9;
      }),
      montoOk: x ? Math.abs(x.monto - x.vol * x.precio / 100) < 1e-6 : null,
      montoDistintoDeVol: x ? x.monto !== x.vol : null,
      // Los cortes del semáforo, contra los que se pintan los colores.
      sem: [libroSemaforo(2e9), libroSemaforo(5e7), libroSemaforo(5e6), libroSemaforo(0)],
      // Un spread negativo o cruzado no es un spread.
      cruzado: libroSpread(101, 100),
      sinPuntas: libroSpread(0, 100),
      hora: new Date().toLocaleTimeString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false }),
    };
  });
  // Antes de la apertura data912 ya publica las puntas, pero el monto operado
  // está en cero, y en la primera media hora operan pocos bonos. Hasta las 11:30
  // un volumen flaco no prueba nada; después sí es una falla, así que el
  // margen no esconde un campo de volumen que dejó de llegar.
  const [hh, mm] = String(libro.hora || '').split(':').map(Number);
  const antesDeOperar = hh * 60 + mm < 11 * 60 + 30 && libro.conMonto <= 10;
  if (!libro.conLibro) {
    omitir('libro de puntas y volumen', 'data912 no devolvió precios ahora');
  } else {
    check(libro.conLibro > 10, 'las puntas llegan a los bonos en pesos',
          libro.conLibro + '/' + libro.pesos + ' con libro');
    if (antesDeOperar) {
      omitir('el volumen', `la rueda todavía no operó: ${libro.conMonto} bonos con monto a las ${libro.hora}`);
      check(libro.usdConLibro > 0, 'y las puntas a los bonos en dólares', libro.usdConLibro + ' con libro');
    } else {
      check(libro.conMonto > 10, 'el volumen también', libro.conMonto + ' con monto');
      check(libro.usdConLibro > 0 && libro.usdConMonto > 0,
            'y a los bonos en dólares, las tres familias',
            libro.usdConLibro + ' con libro, ' + libro.usdConMonto + ' con monto');
    }
    check(libro.spreadOk, 'el spread es punta a punta sobre el medio');
    // La cuenta del monto se puede chequear con un solo bono que haya operado.
    if (libro.montoOk == null && antesDeOperar) {
      omitir('el monto es nominales por precio', 'ningún bono operó todavía');
    } else {
      check(libro.montoOk === true, 'el monto es nominales por precio, no el campo crudo');
      check(libro.montoDistintoDeVol === true, 'el monto no es el volumen en láminas');
    }
    check(JSON.stringify(libro.sem) === JSON.stringify(['verde', 'amarillo', 'rojo', null]),
          'el semáforo corta en mil y en diez millones', JSON.stringify(libro.sem));
    check(libro.cruzado === null && libro.sinPuntas === null,
          'un libro cruzado o sin punta no devuelve spread');
  }

  // Las siete tablas tienen las dos columnas, y los encabezados cuadran con las
  // celdas: una columna de más en el thead desalinea toda la fila.
  const tablas = [];
  for (const [sec, tab, body] of [
    ['pesos', 'lecap', 'table-body'], ['pesos', 'cer', 'cer-table-body'],
    ['pesos', 'tamar', 'tamar-table-body'], ['pesos', 'dlk', 'dlk-table-body'],
    ['usd', 'usd-globales', 'glo-summary-tbody'], ['usd', 'usd-bonares', 'bon-summary-tbody'],
    ['usd', 'usd-bopreales', 'bop-summary-tbody'],
  ]) {
    await page.evaluate(([s, t]) => { switchSection(s); (s === 'usd' ? switchUsdTab : switchTab)(t); }, [sec, tab]);
    await page.waitForTimeout(1400);
    const r = await page.evaluate(id => {
      const tb = document.getElementById(id);
      const tr = tb && tb.querySelector('tr');
      const tabla = tb && tb.closest('table');
      return {
        tds: tr ? tr.querySelectorAll('td').length : 0,
        ths: tabla ? tabla.querySelectorAll('thead th').length : 0,
        cab: tabla ? tabla.querySelector('thead').textContent.toUpperCase() : '',
      };
    }, body);
    tablas.push({ tab, ...r });
  }
  const cuadran = tablas.filter(t => t.tds > 0 && t.tds === t.ths);
  const conCols = tablas.filter(t => /SPREAD/.test(t.cab) && /MONTO/.test(t.cab));
  check(conCols.length === 7, 'las siete tablas tienen spread y monto',
        conCols.map(t => t.tab).join(', '));
  check(cuadran.length === tablas.filter(t => t.tds > 0).length,
        'los encabezados cuadran con las celdas',
        tablas.map(t => t.tab + ' ' + t.tds + '/' + t.ths).join(' · '));

  // Datos de mercado: no viajan a Supabase, igual que los precios.
  const noViaja = await page.evaluate(() => {
    // Lo que se sube a la lista compartida pasa por supaSinPrecios.
    const b = supaSinPrecios('bonosAR_lecaps_v1', [{ ticker: 'X', precio: 1, bid: 1, ask: 1, vol: 1, ops: 1, monto: 1 }])[0];
    return ['precio', 'bid', 'ask', 'vol', 'ops', 'monto'].every(k => b[k] === null) && /supaSinPrecios\(/.test(supaSaveSharedKey.toString());
  });
  check(noViaja, 'el libro no se sincroniza: es dato de mercado, no definición');

  // Volumen en las series: barras bajo la línea de la tasa, con un solo bono
  // elegido. Las columnas pueden no existir todavía en la tabla, así que la
  // prueba simula el monto: lo que se verifica es el dibujo, no el dato.
  const vol = await page.evaluate(async () => {
    switchSection('pesos'); switchTab('series-ars');
    await new Promise(r => setTimeout(r, 6000));
    const st = seriesEstado.ars;
    const ts = [...st.cache.porBono.keys()];
    if (!ts.length) return { sinDatos: true };
    const m = new Map();
    st.cache.fechas.forEach((f, i) => m.set(f, 1e9 * (1 + (i % 5) / 4)));
    st.cache.montos = new Map([[ts[0], m]]);
    const barras = () => {
      const d = st.chart && st.chart.data.datasets.find(x => x.type === 'bar');
      return d ? d.data.filter(v => v != null).length : 0;
    };
    seriesVolumen = true;
    seriesTodos('ars', false); seriesToggle('ars', ts[0]);
    await new Promise(r => setTimeout(r, 700));
    const uno = barras();
    // El cartel de la barra es un monto, no una tasa: antes salía "5190017294.91%".
    const lbl = st.chart.options.plugins.tooltip.callbacks.label;
    const dsBar = st.chart.data.datasets.find(x => x.type === 'bar');
    const dsLinea = st.chart.data.datasets.find(x => x.type !== 'bar');
    const cartelBarra = dsBar ? lbl({ parsed: { y: 5190017294.91 }, raw: 5190017294.91, dataset: dsBar }) : '';
    const cartelLinea = dsLinea ? lbl({ parsed: { y: 21.84 }, raw: 21.84, dataset: dsLinea }) : '';
    const tope = st.chart.scales.yv ? st.chart.scales.yv.max : null;
    const mayor = Math.max(...[...m.values()]);
    const ejeTasa = st.chart.scales.y.max;
    if (ts[1]) seriesToggle('ars', ts[1]);
    await new Promise(r => setTimeout(r, 700));
    const dos = barras();
    seriesTodos('ars', false); seriesToggle('ars', ts[0]);
    await new Promise(r => setTimeout(r, 500));
    seriesToggleVolumen();
    await new Promise(r => setTimeout(r, 500));
    const apagado = barras();
    seriesToggleVolumen();
    await new Promise(r => setTimeout(r, 500));
    // Se deja como estaba: el monto simulado y el filtro no pueden quedar
    // puestos para las pruebas que vienen después.
    st.cache.montos = new Map();
    seriesTodos('ars', true);
    await new Promise(r => setTimeout(r, 500));
    return { uno, dos, apagado, tope, mayor, ejeTasa, ruedas: st.cache.fechas.length, cartelBarra, cartelLinea };
  });
  if (vol.sinDatos) {
    omitir('volumen en las series', 'no hay ruedas en el rango ahora');
  } else {
    check(vol.uno > 0, 'con un bono elegido aparecen las barras de monto', vol.uno + ' barras');
    check(vol.dos === 0, 'con dos bonos no: el monto de dos bonos no se compara en una escala');
    check(vol.apagado === 0, 'el botón de volumen las saca');
    check(vol.tope != null && Math.abs(vol.tope - vol.mayor * 4) < 1,
          'el eje del volumen se estira a cuatro veces la barra más alta',
          vol.tope + ' vs ' + vol.mayor);
    check(/\$5\.2 MM$/.test(vol.cartelBarra) && !vol.cartelBarra.includes('%') && /21\.84%$/.test(vol.cartelLinea),
          'el cartel de la barra muestra el monto abreviado y el de la línea la tasa',
          `${vol.cartelBarra} · ${vol.cartelLinea}`);
  }

  // Las páginas de pantalla completa descontaban un encabezado más chico que el
  // real y se pasaban del borde inferior. Con barras eso tapaba su base.
  const altos = [];
  for (const [sec, tab, id] of [
    ['pesos', 'series-ars', 'page-series-ars'], ['usd', 'usd-series', 'page-usd-series'],
    ['pesos', 'curvas-ars', 'page-curvas-ars'], ['usd', 'usd-curvas', 'page-usd-curvas'],
  ]) {
    await page.evaluate(([s, t]) => { switchSection(s); (s === 'usd' ? switchUsdTab : switchTab)(t); }, [sec, tab]);
    await page.waitForTimeout(1800);
    const d = await page.evaluate(i => {
      const e = document.getElementById(i).getBoundingClientRect();
      return Math.round(e.bottom - window.innerHeight);
    }, id);
    altos.push({ id, d });
  }
  check(altos.every(a => a.d <= 0), 'las páginas de pantalla completa entran en la ventana',
        altos.map(a => a.id.replace('page-', '') + ' ' + a.d).join(' · '));



  // El selector de moneda no puede tocar lo que se archiva. Viaja entre
  // dispositivos por SUPA_SHARED_KEYS y el bot del snapshot lo hereda: el
  // 03/09/2026 corrió en cable y guardó los 21 bonos en dólares ~4% abajo.
  console.log('\nBase MEP del histórico USD');
  const base = await page.evaluate(async () => {
    const todos = () => [BOP_BONDS, BON_BONDS, GLO_BONDS].flat();
    const foto = () => Object.fromEntries(todos()
      .filter(b => b.lastPrecioMEP != null).map(b => [b.ticker, b.lastPrecioMEP]));
    const prev = usdCurrency;
    usdCurrency = 'MEP'; await usdRefreshPrices();
    const mep = foto();
    const coincide = todos().filter(b => b.lastPrecioMEP != null && b.lastPrecio != null)
      .every(b => Math.abs(b.lastPrecioMEP - b.lastPrecio) < 0.011);
    usdCurrency = 'Cable'; await usdRefreshPrices();
    const cable = foto();
    const tickers = Object.keys(mep).filter(t => cable[t] != null);
    // Tolerancia de 1%: las dos fotos son dos pedidos distintos y durante la
    // rueda los precios se mueven entre uno y otro. El spread MEP/cable ronda el
    // 4%, así que sigue distinguiendo "misma base" de "se archivó el cable".
    const estable = tickers.filter(t => Math.abs(mep[t] / cable[t] - 1) < 0.01).length;
    const bajo = todos().filter(b => b.lastPrecio != null && b.lastPrecioMEP != null
      && b.lastPrecio < b.lastPrecioMEP * 0.999).length;
    const fila = curvasSnapshotFromMemory('GLO').find(r => cable[r.ticker] != null);
    const archivaMEP = fila ? Math.abs(fila.price - cable[fila.ticker]) < 0.011 : null;
    usdCurrency = prev; await usdRefreshPrices();
    return { n: tickers.length, estable, coincide, bajo, archivaMEP };
  });
  if (!base.n) {
    omitir('base MEP del histórico USD', 'data912 no devolvió precios ahora');
  } else {
    check(base.coincide, 'en MEP, el precio archivado es el de pantalla');
    check(base.estable === base.n,
          'cambiar a cable no mueve el precio que se archiva',
          `${base.estable}/${base.n} tickers estables`);
    check(base.bajo > 0, 'en cable el precio de pantalla sí baja',
          `${base.bajo} bonos por debajo de su MEP`);
    check(base.archivaMEP !== false,
          'curvasSnapshotFromMemory devuelve el precio MEP aun en cable');
  }

  // Un bono sin precio en vivo en la moneda elegida no se queda con el de otra:
  // en cable mostraba el MEP de la última vez. Va el último cierre de ESE ticker,
  // marcado, y si tampoco hay, sin precio. El cierre viejo no se archiva.
  console.log('\nDólares sin precio de hoy');
  const sinHoy = await page.evaluate(async () => {
    const realMapa = usdFetchPriceMap, realHist = seriesHist912, realByma = bymaCierresAnteriores, monedaPrev = usdCurrency;
    let base;
    try { base = await realMapa(); } catch (e) { return { sinDatos: true }; }
    const bond = [...GLO_BONDS, ...BON_BONDS].find(b => {
      const r = EQUIV_DATA.find(e => e.ticker === b.ticker);
      return r && r.cable && r.mep && r.ars && base.map[r.cable] > 0 && base.map[r.mep] > 0;
    });
    if (!bond) return { sinDatos: true };
    const row = EQUIV_DATA.find(e => e.ticker === bond.ticker);
    // El día anterior al de la Argentina, no al del navegador: entre las 21 y la
    // medianoche el runner de CI, en UTC, ya está en el día siguiente, y "ayer"
    // caía en el hoy de la app, que lo descarta a propósito.
    const ayer = fmtDate(restarHabiles(parseDate(hoyAR()), 1));
    const sin = (...syms) => { const m = { ...base, map: { ...base.map } }; syms.forEach(x => delete m.map[x]); return m; };
    const histCon = (sym, mapa) => async x => x === sym ? mapa : realHist(x);
    const sec = GLO_BONDS.includes(bond) ? 'GLO' : 'BON';
    const enMemoria = () => curvasSnapshotFromMemory(sec).some(r => r.ticker === bond.ticker);
    const out = { ticker: bond.ticker, ayer };
    try {
      usdFetchPriceMap = async () => base;
      usdCurrency = 'MEP'; await usdRefreshPrices();
      out.mep = bond.lastPrecio;
      // En cable sin el ticker cable: su cierre anterior —no el de hoy, que
      // data912 no publica, pero si viniera tampoco vale—, no el MEP.
      usdFetchPriceMap = async () => sin(row.cable);
      seriesHist912 = histCon(row.cable, new Map([[ayer, 12.34], [hoyAR(), 99.99]]));
      usdCurrency = 'Cable'; await usdRefreshPrices();
      out.cable = { precio: bond.lastPrecio, fecha: bond.lastPrecioCierre && bond.lastPrecioCierre.fecha,
        var: bond.lastPctChange, monto: bond.lastMonto, spread: bond.lastBid };
      const html = usdSumRowHtml({ b: bond }, false, 'x', 'glo');
      out.marca = /cierre \d\d\/\d\d/.test(html) && /último operado/.test(html);
      // Si data912 no tiene historia de ese ticker —le pasa con los ilíquidos—,
      // el cierre anterior de BYMA, sin fecha.
      seriesHist912 = histCon(row.cable, new Map());
      bymaCierresAnteriores = async () => new Map([[row.cable, { h24: 45.67, ci: 45.11 }]]);
      await usdRefreshPrices();
      out.byma = { precio: bond.lastPrecio, ci: bond.lastPrecioCierre,
        marca: /cierre ant\./.test(usdSumRowHtml({ b: bond }, false, 'x', 'glo')) };
      // La marca de "a mano" sin precio —así llegaba la lista compartida— no
      // frena la búsqueda del cierre.
      bond.manualOverride = true; bond.lastPrecio = null; bond.lastPrecioCierre = null;
      await usdRefreshPrices();
      out.marcaVacia = { precio: bond.lastPrecio, manual: bond.manualOverride, fuente: bond.lastPrecioCierre && bond.lastPrecioCierre.fuente };
      // Sin cierre en ninguno de los dos: sin precio, nunca el MEP.
      bymaCierresAnteriores = async () => new Map();
      PRECIOS_ARCH = { ts: Date.now(), p: Promise.resolve([]) };
      await usdRefreshPrices();
      out.nada = { precio: bond.lastPrecio, ci: bond.lastPrecioCierre,
        sinMarca: !/cierre (\d\d\/\d\d|ant\.)/.test(usdSumRowHtml({ b: bond }, false, 'x', 'glo')) };
      // En MEP sin MEP ni pesos: el cierre se muestra, pero no se archiva.
      usdFetchPriceMap = async () => sin(row.mep, row.ars);
      seriesHist912 = histCon(row.mep, new Map([[ayer, 23.45]]));
      usdCurrency = 'MEP'; await usdRefreshPrices();
      out.archivo = { precio: bond.lastPrecio,
        enMemoria: enMemoria() };
      // Con precio en vivo otra vez, la marca se va.
      usdFetchPriceMap = async () => base;
      seriesHist912 = realHist; bymaCierresAnteriores = realByma;
      usdCurrency = 'Cable'; await usdRefreshPrices();
      out.vuelta = { precio: bond.lastPrecio, ci: bond.lastPrecioCierre, cable: base.map[row.cable], enMemoria: enMemoria() };
    } finally {
      usdFetchPriceMap = realMapa; seriesHist912 = realHist; bymaCierresAnteriores = realByma; usdCurrency = monedaPrev; PRECIOS_ARCH = null;
      await usdRefreshPrices();
    }
    return out;
  });
  if (sinHoy.sinDatos) {
    omitir('dólares sin precio de hoy', 'data912 no devolvió precios ahora');
  } else {
    check(sinHoy.cable.precio === 12.34 && sinHoy.cable.fecha === sinHoy.ayer && sinHoy.cable.precio !== sinHoy.mep,
          'en cable, sin precio en vivo, el bono toma el último cierre del ticker cable y no el MEP',
          `${sinHoy.ticker}: ${JSON.stringify(sinHoy.cable)} · MEP ${sinHoy.mep}`);
    check(sinHoy.cable.var == null && sinHoy.cable.monto == null && sinHoy.cable.spread == null,
          'un precio del cierre anterior no trae variación, puntas ni monto del día');
    check(sinHoy.marca, 'la tabla lo marca con la fecha del cierre');
    check(sinHoy.byma.precio === 45.67 && sinHoy.byma.ci && sinHoy.byma.ci.fuente === 'byma' && sinHoy.byma.marca,
          'si data912 no tiene historia del ticker, usa el cierre anterior de BYMA, del mismo plazo', JSON.stringify(sinHoy.byma));
    check(sinHoy.marcaVacia.precio === 45.67 && sinHoy.marcaVacia.manual === false && sinHoy.marcaVacia.fuente === 'byma',
          'una marca de "a mano" sin precio no frena la búsqueda del cierre', JSON.stringify(sinHoy.marcaVacia));
    check(sinHoy.nada.precio == null && sinHoy.nada.ci && sinHoy.nada.ci.sinPrecio && sinHoy.nada.sinMarca,
          'sin cierre en ninguno queda sin precio, nunca con el de otra moneda', JSON.stringify(sinHoy.nada));
    check(sinHoy.archivo.precio === 23.45 && !sinHoy.archivo.enMemoria && sinHoy.vuelta.enMemoria,
          'el cierre anterior se muestra pero no se archiva como precio de hoy', JSON.stringify(sinHoy.archivo));
    check(sinHoy.vuelta.precio === +sinHoy.vuelta.cable.toFixed(4) && !sinHoy.vuelta.ci,
          'con precio en vivo otra vez, la marca se va', JSON.stringify(sinHoy.vuelta));
  }

  // Lo mismo en pesos: una LECAP, un CER, un TAMAR y un DLK sin precio en vivo
  // toman el cierre anterior, marcado, en vez de quedarse con el de la última vez.
  console.log('\nPesos sin precio de hoy');
  const pesosHoy = await page.evaluate(async () => {
    const realFetch = fetchData912, realHist = seriesHist912, realByma = bymaCierresAnteriores;
    const liq = G_LIQ || addHabiles(TODAY, 1);
    const vivo = b => b && b.precio > 0 && b.vcto && diasACT(liq, parseDate(b.vcto)) > 5 && !b.manualOverride;
    const tk = (lista, fuera) => (lista.find(b => vivo(b) && !fuera.some(l => l.some(x => x.ticker === b.ticker))) || {}).ticker;
    const elegidos = {
      TF: tk(LECAPS, []), CER: tk(CER_BONDS, [TAMAR_BONDS]),
      TAMAR: tk(TAMAR_BONDS, [CER_BONDS, DLK_BONDS]), DLK: tk(DLK_BONDS, [TAMAR_BONDS]),
    };
    const quitar = new Set(Object.values(elegidos).filter(Boolean));
    if (quitar.size < 4) return { sinDatos: true, elegidos };
    const cierres = new Map([...quitar].map((t, i) => [t, { h24: 100 + i, ci: 90 + i }]));
    const de = t => [LECAPS, CER_BONDS, TAMAR_BONDS, DLK_BONDS].flat().find(b => b.ticker === t);
    const out = { elegidos };
    try {
      fetchData912 = async ep => (await realFetch(ep)).filter(x => !quitar.has(x.symbol));
      seriesHist912 = async () => new Map();
      bymaCierresAnteriores = async () => cierres;
      await fetchAllPrices(true);
      out.al = Object.fromEntries(Object.entries(elegidos).map(([sec, t]) => {
        const b = de(t);
        return [sec, { t, precio: b.precio, esperado: cierres.get(t).h24, fuente: b.precioCierre && b.precioCierre.fuente, vol: b.vol, monto: b.monto }];
      }));
      const html = id => (document.getElementById(id) || {}).innerHTML || '';
      out.marcas = {
        TF: html('table-body').includes('cierre ant.'), CER: html('cer-table-body').includes('cierre ant.'),
        TAMAR: html('tamar-table-body').includes('cierre ant.'), DLK: html('dlk-table-body').includes('cierre ant.'),
      };
      out.estado = (document.getElementById('api-status') || {}).textContent || '';
      out.enMemoria = curvasSnapshotFromMemory('TF').some(r => r.ticker === elegidos.TF);
      // Sin BYMA: lo último que archivó la app, con su fecha y su marca.
      bymaCierresAnteriores = async () => new Map();
      const fArch = fmtDate(restarHabiles(parseDate(hoyAR()), 2)), dm = fArch.slice(8, 10) + '/' + fArch.slice(5, 7);
      PRECIOS_ARCH = { ts: Date.now(), p: Promise.resolve([...quitar].map((t, i) => ({ symbol: t, c: 200 + i, _fecha: fArch, _fuente: 'archivo' }))) };
      await fetchAllPrices(true);
      out.arch = [...quitar].map((t, i) => { const b = de(t); return { t, ok: b.precio === 200 + i && !!b.precioCierre && b.precioCierre.fuente === 'archivo' && b.precioCierre.fecha === fArch }; });
      out.marcasArch = ['table-body', 'cer-table-body', 'tamar-table-body', 'dlk-table-body'].every(id => html(id).includes('arch. ' + dm));
      out.textoArch = /archivó la app/.test(pesosCierreTexto(de(elegidos.DLK)));
      // Sin cierre en ninguna fuente: sin precio, no el de antes.
      PRECIOS_ARCH = { ts: Date.now(), p: Promise.resolve([]) };
      await fetchAllPrices(true);
      out.sin = Object.values(elegidos).map(t => { const b = de(t); return { t, precio: b.precio, sinPrecio: !!(b.precioCierre && b.precioCierre.sinPrecio) }; });
      out.estadoSin = (document.getElementById('api-status') || {}).textContent || '';
      // Un precio escrito a mano no se toca. Escribirlo borra la marca, así que
      // llega sin ella.
      const manual = pesosSinPrecioHoy({ ...de(elegidos.TF), manualOverride: true, precio: 99, precioCierre: null }, liq);
      out.manualIntacto = manual.precio === 99 && !manual.precioCierre;
      // La marca de "a mano" sin precio —así llegaba la lista compartida— no es
      // un precio escrito: el bono busca su cierre como cualquier otro.
      const vacio = pesosSinPrecioHoy({ ...de(elegidos.DLK), manualOverride: true, precio: null, precioCierre: null }, liq);
      out.marcaVacia = vacio.manualOverride === false && !!(vacio.precioCierre && vacio.precioCierre.buscando);
      // ...y la lista compartida ya no la lleva: sólo las definiciones.
      const sp = supaSinPrecios('bonosAR_dlk_bonds_v1', [{ ticker: 'D29E7', vcto: '2027-01-29', precio: 157000, manualOverride: true, precioCierre: { fecha: '2026-11-20' }, fuentePx: 'byma' }])[0];
      const su = supaSinPrecios('bonosAR_glo_v1', [{ ticker: 'GD30', vencimiento: '2030-07-09', lastPrecio: 60, lastPrecioDisplay: 60, manualOverride: true }])[0];
      out.compartida = sp.precio === null && sp.manualOverride === false && sp.precioCierre === null && sp.fuentePx === null && sp.vcto === '2027-01-29'
        && su.lastPrecio === null && su.lastPrecioDisplay === null && su.manualOverride === false && su.vencimiento === '2030-07-09';
    } finally {
      fetchData912 = realFetch; seriesHist912 = realHist; bymaCierresAnteriores = realByma; PRECIOS_ARCH = null;
      await fetchAllPrices(true);
    }
    out.vuelta = Object.values(elegidos).map(t => { const b = de(t); return { t, precio: b.precio, ci: b.precioCierre || null }; });
    return out;
  });
  if (pesosHoy.sinDatos) {
    omitir('pesos sin precio de hoy', 'faltan bonos con precio en alguna curva: ' + JSON.stringify(pesosHoy.elegidos));
  } else {
    const al = Object.values(pesosHoy.al);
    check(al.every(x => x.precio === x.esperado && x.fuente === 'byma'),
          'en las cuatro curvas, sin precio en vivo, el bono toma el cierre anterior de BYMA', JSON.stringify(pesosHoy.al));
    check(al.every(x => x.vol == null && x.monto == null), 'un precio del cierre anterior no trae volumen ni monto del día');
    check(Object.values(pesosHoy.marcas).every(Boolean), 'las cuatro tablas lo marcan', JSON.stringify(pesosHoy.marcas));
    check(/al cierre anterior:/.test(pesosHoy.estado), 'el estado de ↻ Precios dice cuáles quedaron al cierre', pesosHoy.estado);
    check(!pesosHoy.enMemoria, 'el cierre anterior no entra a la curva de hoy');
    check(pesosHoy.arch.every(x => x.ok) && pesosHoy.marcasArch && pesosHoy.textoArch,
          'sin data912 ni BYMA para ese bono, toma lo último que archivó la app, con su fecha y la marca arch. en las cuatro tablas', JSON.stringify(pesosHoy.arch) + ' marcas ' + pesosHoy.marcasArch);
    check(pesosHoy.sin.every(x => x.precio == null && x.sinPrecio) && /sin precio:/.test(pesosHoy.estadoSin),
          'sin cierre en ninguna fuente queda sin precio, no con el de antes', JSON.stringify(pesosHoy.sin));
    check(pesosHoy.manualIntacto, 'un precio escrito a mano no se reemplaza');
    check(pesosHoy.marcaVacia, 'una marca de "a mano" sin precio no frena la búsqueda del cierre');
    check(pesosHoy.compartida, 'la lista compartida lleva sólo las definiciones: ni precios ni la marca de "a mano", en pesos y en dólares');
    check(pesosHoy.vuelta.every(x => x.precio > 0 && !x.ci), 'con precio en vivo otra vez, la marca se va',
          JSON.stringify(pesosHoy.vuelta));
  }

  console.log('\nFamilias USD: descriptor y envoltorios');
  const fam = await page.evaluate(() => {
    const r = {};
    for (const id of ['bop', 'bon', 'glo']) {
      const f = USD_FAM[id];
      r[id] = {
        bonds: Array.isArray(f.bonds) ? f.bonds.length : -1,
        id: f.id,
        tieneFns: ['save', 'chartRender', 'renderSummary', 'renderRows',
                   'dRenderFlows', 'dSaveEdits', 'showDetail', 'dCalc', 'dPreviewRow']
          .every(k => typeof f[k] === 'function'),
      };
    }
    r.wrappers = ['SortBy', 'RenderSummaryRows', 'RenderSummary', 'DeleteDirect',
                  'DToggleEdit', 'DCancelEdit', 'Select', 'DSaveEdits',
                  'ShowDetail', 'ChartRender', 'DRenderFlows', 'DCalc', 'DPreviewRow']
      .flatMap(s => ['bop', 'bon', 'glo'].map(p => p + s))
      .filter(n => typeof window[n] !== 'function');
    return r;
  });
  for (const id of ['bop', 'bon', 'glo']) {
    check(fam[id].id === id, `USD_FAM.${id}.id correcto`);
    check(fam[id].bonds > 0, `USD_FAM.${id}.bonds lee la lista real`, `${fam[id].bonds} bonos`);
    check(fam[id].tieneFns, `USD_FAM.${id} tiene todas las funciones`);
  }
  check(fam.wrappers.length === 0, 'los 39 nombres originales siguen existiendo',
        fam.wrappers.length ? 'faltan: ' + fam.wrappers.join(', ') : '');

  console.log('\nPestañas USD: renderizado');
  await page.evaluate(() => switchSection('usd'));
  for (const [tab, tbody] of [
    ['usd-bopreales', 'bop-summary-tbody'],
    ['usd-bonares',   'bon-summary-tbody'],
    ['usd-globales',  'glo-summary-tbody'],
  ]) {
    await page.evaluate(t => switchUsdTab(t), tab);
    await page.waitForTimeout(1200);
    const filas = await page.evaluate(id => {
      const el = document.getElementById(id);
      return el ? el.querySelectorAll('tr').length : -1;
    }, tbody);
    check(filas > 0, `${tab} renderiza filas`, `${filas} filas`);
  }

  console.log('\nOrdenamiento');
  const sort = await page.evaluate(() => {
    bopSortBy('tir');
    const a = { col: bopSortCol, asc: bopSortAsc };
    bopSortBy('tir');
    const b = { col: bopSortCol, asc: bopSortAsc };
    return { a, b, filas: document.getElementById('bop-summary-tbody').querySelectorAll('tr').length };
  });
  check(sort.a.col === 'tir', 'bopSortBy cambia la columna', sort.a.col);
  check(sort.a.asc !== sort.b.asc, 'repetir la columna invierte el sentido');
  check(sort.filas > 0, 'la tabla sigue con filas tras ordenar', `${sort.filas}`);

  console.log('\nSelección, gráfico, flujos y cálculo');
  for (const id of ['bop', 'bon', 'glo']) {
    const tab = 'usd-' + ({ bop: 'bopreales', bon: 'bonares', glo: 'globales' })[id];
    await page.evaluate(t => switchUsdTab(t), tab);
    await page.waitForTimeout(900);
    const r = await page.evaluate(f => {
      const fm = USD_FAM[f];
      const t = fm.bonds[0] && fm.bonds[0].ticker;
      if (!t) return { err: 'sin bonos' };
      window[f + 'Select'](t);
      window[f + 'DCalc']();
      const tb = document.getElementById(f + '-d-tbody');
      const info = document.getElementById(f + '-d-flows-info');
      const dur = document.getElementById(f + '-d-dur');
      const btn = document.getElementById(f + '-d-edit-btn');
      const det = document.getElementById(f + '-view-detail');
      const nom = document.getElementById(f + '-detail-name');
      return {
        ticker: t, sel: fm.sel,
        flows: Array.isArray(fm.flows) ? fm.flows.length : -1,
        visible: det ? det.style.display : null,
        nombre: nom ? nom.textContent : null,
        chart: !!fm.chart,
        etiqueta: fm.chart && fm.chart.data.datasets[0] ? fm.chart.data.datasets[0].label : null,
        filas: tb ? tb.querySelectorAll('tr').length : -1,
        info: info ? info.textContent.slice(0, 40) : '',
        dur: dur ? dur.textContent : '',
        handler: btn ? btn.getAttribute('onclick') : null,
      };
    }, id);
    if (r.err) { check(false, `${id}Select`, r.err); continue; }
    check(r.sel === r.ticker, `${id}Select fija la selección`, `${r.sel}`);
    check(r.flows > 0, `${id}Select genera los flujos`, `${r.flows}`);
    check(r.visible === 'flex', `${id} abre el panel de detalle`, String(r.visible));
    check(r.nombre === r.ticker, `${id} muestra el ticker en el panel`, String(r.nombre));
    check(r.chart, `${id} crea la instancia del gráfico`);
    check(r.etiqueta === USD_LABEL[id], `${id} usa su propia etiqueta`, String(r.etiqueta));
    check(r.filas > 0, `${id} renderiza el flujo de fondos`, `${r.filas} filas`);
    check(/Precio:/.test(r.info), `${id}DCalc escribe precio y paridad`, r.info);
    check(/MD /.test(r.dur), `${id}DCalc escribe la duration`, r.dur);
    check(r.handler === `${id}DToggleEdit()`, `${id} genera su propio onclick`, String(r.handler));
  }

  console.log('\nSpread de legislación (solapa SLEG)');
  await page.evaluate(() => switchUsdTab('usd-curvas'));
  await page.waitForTimeout(1500);
  const sleg = await page.evaluate(async () => {
    curvasUsdSetSector('SLEG');
    await new Promise(r => setTimeout(r, 2500));
    const chips = document.getElementById('curvas-usd-bonds');
    const msg = document.getElementById('curvas-usd-msg');
    const pares = _curvasSpreadCache.pares || [];
    return {
      chipSLEG: !!document.querySelector('#curvas-usd-tipo .msel-item[data-v="SLEG"]'),
      pares: pares.length,
      conDato: pares.filter(p => p.s1 != null || p.s2 != null).length,
      etiquetas: pares.slice(0, 3).map(p => p.label),
      chips: chips ? chips.querySelectorAll('.msel-panel > .msel-item').length : 0,
      msg: msg ? msg.textContent : '',
      chart: !!curvasUsdChart,
      ejeY: curvasUsdChart ? curvasUsdChart.options.scales.y.title.text : '',
    };
  });
  check(sleg.chipSLEG, 'Spread Leg. está en el desplegable de tipo');
  check(sleg.pares > 0, 'arma pares Global/Bonar', `${sleg.pares}: ${sleg.etiquetas.join(', ')}`);
  check(sleg.conDato > 0, 'calcula spreads', `${sleg.conDato}/${sleg.pares} con dato`);
  check(sleg.chips === sleg.pares, 'una casilla por par en la lista de pares', `${sleg.chips} casillas`);
  check(sleg.chart, 'dibuja el gráfico');
  check(/Spread/.test(sleg.ejeY), 'el eje Y es el spread', sleg.ejeY);

  const volver = await page.evaluate(async () => {
    curvasUsdSetSector('GLO');
    await new Promise(r => setTimeout(r, 2500));
    return curvasUsdChart ? curvasUsdChart.options.scales.y.title.text : '';
  });
  check(/TIR/.test(volver), 'volver a Globales restaura la curva de tasa', volver);

  console.log('\nPesos: tablas por tipo');
  await page.evaluate(() => switchSection('pesos'));
  for (const [tab, tbody, arr] of [
    ['lecap', 'table-body',       'DATA'],
    ['cer',   'cer-table-body',   'CER_DATA'],
    ['tamar', 'tamar-table-body', 'TAMAR_DATA'],
    ['dlk',   'dlk-table-body',   'DLK_DATA'],
  ]) {
    await page.evaluate(t => switchTab(t), tab);
    await page.waitForTimeout(1000);
    const r = await page.evaluate(([id, name]) => {
      const el = document.getElementById(id);
      const filas = el ? el.querySelectorAll('tr').length : -1;
      let datos = -1, conTasa = -1;
      try {
        const a = eval(name);
        if (Array.isArray(a)) {
          datos = a.length;
          conTasa = a.filter(x => [x.tna, x.tir, x.margenTNA]
            .some(v => v != null && !isNaN(v))).length;
        }
      } catch (e) {}
      return { filas, datos, conTasa };
    }, [tbody, arr]);
    check(r.filas > 0, `${tab} renderiza filas`, `${r.filas} filas`);
    check(r.conTasa > 0, `${tab} calcula tasas`, `${r.conTasa}/${r.datos} con tasa`);
  }

  console.log('\nIndicador del snapshot');
  const snap = await page.evaluate(async () => {
    await snapEstadoRefrescar();
    const el = document.getElementById('snap-estado');
    return el ? { txt: el.textContent, title: el.title } : null;
  });
  check(!!snap, 'el indicador existe');
  check(snap && /snapshot/.test(snap.txt), 'muestra la fecha del último snapshot', snap && snap.txt);
  check(snap && /bonos/.test(snap.title), 'el tooltip trae el detalle', snap && snap.title);

  console.log('\nSeries de tiempo');
  for (const [sec, tab, ir] of [
    ['ars', 'series-ars', 'switchTab'],
    ['usd', 'usd-series', 'switchUsdTab'],
  ]) {
    await page.evaluate(([t, fn]) => {
      if (fn === 'switchTab') { switchSection('pesos'); switchTab(t); }
      else { switchSection('usd'); switchUsdTab(t); }
    }, [tab, ir]);
    await page.waitForTimeout(3500);

    const r = await page.evaluate(s => {
      const st = seriesEstado[s], cfg = SERIES_CFG[s];
      const chips = document.getElementById(`series-${s}-bonos`);
      const d1 = document.getElementById(`series-${s}-d1`);
      const d2 = document.getElementById(`series-${s}-d2`);
      return {
        sector: st.sector,
        sectores: cfg.sectores.map(o => o.v),
        fechas: st.cache.fechas.length,
        bonos: st.cache.porBono.size,
        chips: chips ? chips.querySelectorAll('.msel-panel > .msel-item').length : 0,
        // Las barras de volumen son un dataset más y no una línea por bono.
        series: st.chart ? st.chart.data.datasets.filter(d => d.type !== 'bar').length : -1,
        ejeY: st.chart ? st.chart.options.scales.y.title.text : '',
        d1: d1 ? d1.value : '', d2: d2 ? d2.value : '',
      };
    }, sec);

    check(r.fechas > 0, `${sec}: trae ruedas`, `${r.fechas}`);
    check(r.bonos > 0, `${sec}: arma series por bono`, `${r.bonos}`);
    check(r.chips === r.bonos, `${sec}: una casilla por bono con datos en la lista`, `${r.chips} casillas`);
    check(r.series === r.bonos, `${sec}: todos seleccionados al abrir`, `${r.series} líneas`);
    check(r.d1 < r.d2, `${sec}: rango por defecto válido`, `${r.d1} a ${r.d2}`);
    check(/%/.test(r.ejeY), `${sec}: eje Y con la métrica`, r.ejeY);

    // Destildar uno saca su línea.
    // Si Supabase no devolvió ruedas no hay gráfico, y sin esta guarda el
    // evaluate tira un TypeError que aborta el smoke entero: el resto de las
    // secciones queda sin correr y el log no dice por qué.
    const tog = await page.evaluate(s => {
      const st = seriesEstado[s];
      if (!st.chart || !st.cache.porBono.size) return { sinDatos: true };
      const t = [...st.cache.porBono.keys()].sort()[0];
      const lineas = () => st.chart ? st.chart.data.datasets.filter(d => d.type !== 'bar').length : -1;
      const antes = lineas();
      seriesToggle(s, t);
      return { t, antes, despues: lineas() };
    }, sec);
    check(!tog.sinDatos && tog.despues === tog.antes - 1, `${sec}: destildar quita la línea`,
          tog.sinDatos ? 'sin ruedas: no se armó el gráfico' : `${tog.t}: ${tog.antes} → ${tog.despues}`);

    // Cambiar de sector recarga
    const otro = await page.evaluate(async s => {
      const cfg = SERIES_CFG[s];
      const dest = cfg.sectores[1].v;
      seriesSetSector(s, dest);
      await new Promise(r => setTimeout(r, 3000));
      const st = seriesEstado[s];
      return { dest, sector: st.sector, bonos: st.cache.porBono.size,
               ejeY: st.chart ? st.chart.options.scales.y.title.text : '' };
    }, sec);
    check(otro.sector === otro.dest, `${sec}: cambia de sector`, otro.dest);
    check(otro.bonos > 0, `${sec}: el sector nuevo trae datos`, `${otro.bonos} bonos`);
  }

  // Colores con pocos bonos: salen de la paleta, son distintos entre sí y cada uno
  // conserva el suyo al agregar o sacar otro. Antes el círculo cromático se
  // repartía entre todos los bonos del sector aunque se vieran tres, y dos
  // vencimientos seguidos quedaban con casi el mismo tono.
  const col = await page.evaluate(() => {
    const st = seriesEstado.ars;
    const ts = ordenarPorVencimiento([...st.cache.porBono.keys()]);
    if (!st.chart || ts.length < 4) return { sinDatos: true, n: ts.length };
    const colores = () => Object.fromEntries(st.chart.data.datasets
      .filter(d => d.type !== 'bar').map(d => [d.label, d.borderColor]));
    seriesTodos('ars', false);
    ts.slice(0, 3).forEach(t => seriesToggle('ars', t));
    const tres = colores();
    seriesToggle('ars', ts[3]);
    const cuatro = colores();
    seriesToggle('ars', ts[0]);
    const sinPrimero = colores();
    seriesTodos('ars', true);
    const todos = Object.values(colores());
    return { ts: ts.slice(0, 4), paleta: SERIES_PALETA, tres, cuatro, sinPrimero, todos };
  });
  if (col.sinDatos) omitir('colores de las series', `${col.n} bonos en el sector: hacen falta 4`);
  else {
    const [a, b, c, d] = col.ts;
    const t3 = [a, b, c].map(t => col.tres[t]);
    check(t3.every(x => col.paleta.includes(x)) && new Set(t3).size === 3,
          'series: tres bonos seguidos toman tres colores distintos de la paleta', t3.join(' '));
    check([a, b, c].every(t => col.cuatro[t] === col.tres[t]) && col.paleta.includes(col.cuatro[d])
          && !t3.includes(col.cuatro[d]),
          'series: agregar un bono no repinta a los otros', `${d}: ${col.cuatro[d]}`);
    check([b, c, d].every(t => col.sinPrimero[t] === col.cuatro[t]),
          'series: sacar un bono no repinta a los otros', [b, c, d].map(t => col.sinPrimero[t]).join(' '));
    if (col.todos.length > col.paleta.length) {
      const vecinosIguales = col.todos.filter((x, k) => k && x === col.todos[k - 1]).length;
      check(new Set(col.todos).size === col.todos.length && vecinosIguales === 0,
            'series: con muchos bonos, cada uno con su color', `${col.todos.length} bonos`);
    }
  }

  // Spread Leg. como serie temporal (solo USD)
  const slegSerie = await page.evaluate(async () => {
    seriesSetSector('usd', 'SLEG');
    await new Promise(r => setTimeout(r, 3000));
    const st = seriesEstado.usd;
    return {
      bonos: st.cache.porBono.size,
      pares: [...st.cache.porBono.keys()].slice(0, 3),
      ejeY: st.chart ? st.chart.options.scales.y.title.text : '',
    };
  });
  check(slegSerie.bonos > 0, 'usd: Spread Leg. como serie', `${slegSerie.bonos} pares: ${slegSerie.pares.join(', ')}`);
  check(/Spread/.test(slegSerie.ejeY), 'usd: eje Y del spread', slegSerie.ejeY);

  // Monedas: siete series armadas en el momento con el BCRA y data912, más un
  // breakeven por LECAP. Dos unidades que no se pueden leer sobre la misma
  // regla, así que dos paneles apilados, y cada uno aparece sólo si tiene algo.
  const fx = await page.evaluate(async () => {
    const d1 = document.getElementById('series-usd-d1');
    if (d1) d1.value = '2026-04-01';
    seriesSetSector('usd', 'FX');
    await new Promise(r => setTimeout(r, 12000));
    const st = seriesEstado.usd;
    // La última rueda del rango puede ser la de hoy: el BCRA ya publicó las
    // bandas y el mercado todavía no cerró. Se busca la última completa.
    const tiene = (k, d) => { const m = st.cache.porBono.get(k); return !!(m && m.has(d)); };
    const f = [...st.cache.fechas].reverse()
      .find(d => ['A3500', 'MEP', 'Cable'].every(k => tiene(k, d))) || st.cache.fechas[0];
    const v = (k, d) => { const m = st.cache.porBono.get(k); return m && m.has(d || f) ? m.get(d || f) : null; };
    const paneles = () => {
      const w1 = document.getElementById('series-usd-wrap1');
      const w2 = document.getElementById('series-usd-wrap2');
      return { p1: w1.style.display !== 'none', p2: w2.style.display !== 'none',
               ds1: st.chart ? st.chart.data.datasets.map(x => x.label) : null,
               ds2: st.chart2 ? st.chart2.data.datasets.map(x => x.label) : null };
    };
    const claves = [...st.cache.porBono.keys()];
    const be = claves.filter(k => k.startsWith('BE '));
    const mep = v('MEP'), cable = v('Cable'), of = v('A3500'),
          canje = v('Canje'), brecha = v('Brecha');
    const ambos = paneles();
    const ejeY = st.chart ? st.chart.options.scales.y.title.text : '';
    const pts = st.cache.puntos || [];
    const dsBE = st.chart && st.chart.data.datasets.find(dd => /BE/.test(dd.label));
    const ultimo = pts.length ? parseDate(pts[pts.length - 1].vcto).getTime() : null;
    const grafico = {
      tipoBE: dsBE ? dsBE.type : null,
      ejeTipo: st.chart ? st.chart.options.scales.x.type : null,
      enVcto: !!(dsBE && pts.length && dsBE.data.every((q, j) =>
        q.x === parseDate(pts[j].vcto).getTime() && q.ticker === pts[j].ticker)),
      llegaAlUltimo: !!(st.chart && ultimo && st.chart.options.scales.x.max >= ultimo),
    };
    // Sólo niveles
    seriesTodos('usd', false);
    ['A3500', 'MEP', 'Cable', 'Banda inf.', 'Banda sup.'].forEach(t => seriesToggle('usd', t));
    await new Promise(r => setTimeout(r, 600));
    const soloNivel = paneles();
    // Sólo porcentajes
    seriesTodos('usd', false);
    ['Canje', 'Brecha'].forEach(t => seriesToggle('usd', t));
    await new Promise(r => setTimeout(r, 600));
    const soloPct = paneles();
    // Un breakeven contra su aritmética. Cada punto trae el precio y el MEP con
    // los que se calculó, que pueden ser los de hoy o los del último cierre.
    let bePrueba = null;
    for (const x of pts) {
      const bo = LECAPS.find(b => b.ticker === x.ticker);
      if (!bo) continue;
      const vf = calcVF(bo.tem_emision, parseDate(bo.emision), parseDate(bo.vcto));
      bePrueba = { t: x.ticker, be: x.be, esperado: x.mep * vf / x.precio,
                   vence: x.vcto > fmtDate(TODAY) };
      break;
    }
    return { claves, be: be.length, f, mep, cable, of, canje, brecha,
      nPuntos: pts.length, ...grafico,
      vivas: pts.every(x => x.vcto > fmtDate(TODAY)),
      canjeOk: mep && cable && canje != null ? Math.abs((cable / mep - 1) * 100 - canje) < 1e-9 : null,
      brechaOk: mep && of && brecha != null ? Math.abs((mep / of - 1) * 100 - brecha) < 1e-9 : null,
      ambos, soloNivel, soloPct, bePrueba, ejeY,
    };
  });
  if (!fx.claves.length) {
    omitir('usd: serie de monedas', 'el BCRA o data912 no respondieron ahora');
  } else {
    check(['A3500', 'MEP', 'Cable', 'Canje', 'Brecha', 'Banda inf.', 'Banda sup.']
            .every(k => fx.claves.includes(k)),
          'usd: las cinco monedas y las dos bandas', fx.claves.slice(0, 7).join(', '));
    check(fx.of > 0 && fx.mep > 0 && fx.cable > 0, 'usd: oficial, MEP y cable en niveles',
          `${fx.f}: A3500 ${fx.of} · MEP ${fx.mep} · cable ${fx.cable}`);
    check(fx.canjeOk === true, 'usd: el canje es cable sobre MEP', String(fx.canje));
    check(fx.brechaOk === true, 'usd: la brecha es MEP sobre el oficial', String(fx.brecha));
    check(fx.ambos.p1 && fx.ambos.p2
          && fx.ambos.ds1.includes('MEP') && fx.ambos.ds2.includes('Canje')
          && !fx.ambos.ds1.includes('Canje'),
          'usd: niveles arriba y porcentajes abajo, en paneles separados',
          JSON.stringify(fx.ambos));
    check(fx.soloNivel.p1 && !fx.soloNivel.p2, 'usd: sólo niveles deja un panel',
          JSON.stringify(fx.soloNivel));
    check(!fx.soloPct.p1 && fx.soloPct.p2, 'usd: sólo porcentajes deja un panel',
          JSON.stringify(fx.soloPct));
    check(/\$/.test(fx.ejeY), 'usd: el panel de niveles se mide en pesos', fx.ejeY);
    check(fx.ejeTipo === 'linear', 'usd: el panel de niveles va por fecha, no por rueda',
          String(fx.ejeTipo));
    if (!fx.nPuntos) {
      omitir('usd: breakeven de las letras', 'ninguna LECAP tiene precio ahora');
    } else {
      check(fx.be === 1 && fx.tipoBE === 'scatter',
            'usd: los breakeven son una nube de puntos, no una serie por letra',
            `${fx.be} serie · ${fx.nPuntos} puntos · ${fx.tipoBE}`);
      check(fx.vivas, 'usd: sólo entran letras que no vencieron');
      check(fx.enVcto, 'usd: cada punto cae en el vencimiento de su letra');
      check(fx.llegaAlUltimo, 'usd: el eje llega hasta el último vencimiento');
      check(fx.bePrueba && Math.abs(fx.bePrueba.be - fx.bePrueba.esperado) < 1e-6,
            'usd: el breakeven es MEP por VF sobre precio', JSON.stringify(fx.bePrueba));
    }
  }

  // Las monedas no son una tasa con duración: en forwards no se pueden elegir.
  const fxFwd = await page.evaluate(async () => {
    seriesSetModo('usd', 'fwd');
    await new Promise(r => setTimeout(r, 2500));
    const antes = seriesEstado.usd.sector;
    seriesSetSector('usd', 'FX');
    await new Promise(r => setTimeout(r, 500));
    const despues = seriesEstado.usd.sector;
    seriesSetModo('usd', 'tasas');
    await new Promise(r => setTimeout(r, 2500));
    return { antes, despues };
  });
  check(fxFwd.antes !== 'FX' && fxFwd.despues !== 'FX',
        'usd: monedas no es elegible en forwards', JSON.stringify(fxFwd));

  // Dinero: el costo de fondearse en pesos, que hasta ahora no estaba en
  // ninguna serie. La caución sale de los pases entre terceros del BCRA porque
  // BYMA publica la rueda del día y nada de historia.
  console.log('\nSeries de pesos: Dinero');
  const din = await page.evaluate(async () => {
    switchSection('pesos'); switchTab('series-ars');
    await new Promise(r => setTimeout(r, 2000));
    const d1 = document.getElementById('series-ars-d1');
    if (d1) d1.value = '2026-03-01';
    seriesSetSector('ars', 'DINERO');
    await new Promise(r => setTimeout(r, 14000));
    const st = seriesEstado.ars, ch = st.chart;
    const claves = [...st.cache.porBono.keys()];
    const par = (a, b) => {
      const ma = st.cache.porBono.get(a), mb = st.cache.porBono.get(b);
      if (!ma || !mb) return null;
      const d = [...ma.keys()].filter(f => mb.has(f)).map(f => Math.abs(ma.get(f) - mb.get(f)));
      if (!d.length) return null;
      d.sort((x, y) => x - y);
      return d[Math.floor(d.length / 2)];
    };
    return {
      claves, ruedas: st.cache.fechas.length,
      cobertura: Object.fromEntries(claves.map(k => [k, st.cache.porBono.get(k).size])),
      // Caución y BAIBAR son el mismo dinero a un día: tienen que ir pegadas.
      difCauBaibar: par('Caución 1d', 'BAIBAR'),
      ejeY: ch ? ch.options.scales.y.title.text : null,
      tipoX: ch ? (ch.options.scales.x.type || 'category') : null,
      panel2: (document.getElementById('series-ars-wrap2') || {}).style.display,
      nota: st.cache.nota || '',
      msg: (document.getElementById('series-ars-msg') || {}).textContent || '',
      positivas: claves.every(k => [...st.cache.porBono.get(k).values()].every(v => v > 0 && v < 300)),
    };
  });
  if (!din.ruedas) {
    omitir('series de dinero', 'el BCRA no devolvió las series ahora');
  } else {
    check(din.claves.length === 4, 'las cuatro series del costo del dinero', din.claves.join(', '));
    check(din.positivas, 'todas las tasas son plausibles', JSON.stringify(din.cobertura));
    check(din.difCauBaibar != null && din.difCauBaibar < 2,
          'caución y BAIBAR van pegadas: es el mismo dinero a un día',
          din.difCauBaibar + ' puntos de diferencia mediana');
    check(/TNA/.test(din.ejeY) && din.tipoX === 'category' && din.panel2 === 'none',
          'una sola unidad, un solo panel', din.ejeY + ' · ' + din.tipoX + ' · panel2 ' + din.panel2);
    check(din.nota && din.msg.indexOf(din.nota) >= 0,
          'la nota dice de dónde sale la caución', din.nota.slice(0, 60));
  }

  // El dinero no es un bono con duración: en forwards no se puede elegir.
  const dinFwd = await page.evaluate(async () => {
    seriesSetModo('ars', 'fwd');
    await new Promise(r => setTimeout(r, 2500));
    const antes = seriesEstado.ars.sector;
    seriesSetSector('ars', 'DINERO');
    await new Promise(r => setTimeout(r, 500));
    const despues = seriesEstado.ars.sector;
    seriesSetModo('ars', 'tasas');
    await new Promise(r => setTimeout(r, 2500));
    return { antes, despues };
  });
  check(dinFwd.antes !== 'DINERO' && dinFwd.despues !== 'DINERO',
        'dinero no es elegible en forwards', JSON.stringify(dinFwd));

  // Riesgo país en Series, en las dos secciones: una sola línea, en pb, con
  // las ruedas del rango. No es un bono: ni forwards ni precios.
  console.log('\nSeries: riesgo país');
  const rpSer = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    for (const [sec, ir] of [['usd', () => { switchSection('usd'); switchUsdTab('usd-series'); }],
                             ['ars', () => { switchSection('pesos'); switchTab('series-ars'); }]]) {
      ir(); await espera(1500);
      const st = seriesEstado[sec], antes = st.tipos.slice(), modo = st.modo, r = {};
      out[sec] = r;
      try {
        r.menu = seriesTiposMenu(sec)[2].items.some(o => o.v === 'RP');
        st.modo = 'precios'; r.sinPrecio = !seriesTipoSirve(sec, 'RP');
        st.modo = 'fwd'; r.sinFwd = !seriesTipoSirve(sec, 'RP');
        st.modo = modo;
        if (modo !== 'tasas') { seriesSetModo(sec, 'tasas'); await espera(2500); }
        const d1 = document.getElementById(`series-${sec}-d1`), d1Antes = d1.value;
        d1.value = '2026-01-01';
        seriesTipoToggle(sec, 'RP');
        for (let k = 0; k < 80 && !(st.cache.porBono && st.cache.porBono.has('Riesgo país')) && !st.cache.aviso; k++) await espera(250);
        await espera(400);
        const m = st.cache.porBono.get('Riesgo país'), ch = st.chart, u = rpUltimos();
        r.tipos = st.tipos.join(); r.n = m ? m.size : 0; r.aviso = st.cache.aviso || null;
        if (m) {
          const fs = [...m.keys()];
          r.habiles = fs.every(rpHabil) && fs.every(f => f >= '2026-01-01') && fs.every(f => m.get(f) > 0);
          r.ultimo = !!u && m.get(u.f) === u.v;
          r.eje = ch ? ch.options.scales.y.title.text : null;
          r.tick = ch ? ch.options.scales.y.ticks.callback(1234.4) : null;
          r.globo = ch ? ch.options.plugins.tooltip.callbacks.label({ parsed: { y: 985.2 }, raw: null, dataset: { label: 'Riesgo país' }, dataIndex: 0 }) : null;
          r.lista = (document.querySelector(`#series-${sec}-bonos .msel-btn`) || {}).textContent || '';
          r.nota = /EMBI/.test(st.cache.nota || '') && /EMBI/.test(document.getElementById(`series-${sec}-msg`).textContent);
        }
        d1.value = d1Antes;
        for (const x of antes) seriesTipoToggle(sec, x);
        await espera(300);
        r.vuelve = st.tipos.join() === antes.join();
        if (modo !== 'tasas') { seriesSetModo(sec, modo); await espera(1500); }
      } catch (e) { r.err = e.message; }
    }
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  for (const sec of ['usd', 'ars']) {
    const r = rpSer[sec] || {};
    if (r.err) { check(false, `${sec}: riesgo país en Series`, r.err); continue; }
    check(r.menu && r.sinPrecio && r.sinFwd, `${sec}: riesgo país está entre las otras series, sin precios ni forwards`, JSON.stringify(r));
    if (!r.n) { omitir(`${sec}: la serie del riesgo país`, r.aviso || 'la fuente no devolvió datos'); continue; }
    check(r.tipos === 'RP' && r.habiles && r.ultimo, `${sec}: una línea con las ruedas del rango, hasta el último dato`, JSON.stringify({ n: r.n, tipos: r.tipos }));
    check(r.eje === 'Riesgo país (pb)' && r.tick === '1.234' && r.globo === 'Riesgo país — 985 pb',
          `${sec}: el eje y el globo en pb, sin decimales ni %`, JSON.stringify({ eje: r.eje, tick: r.tick, globo: r.globo }));
    check(/^Series/.test(r.lista) && r.nota, `${sec}: la lista dice Series y el pie dice de dónde sale`, r.lista);
    check(r.vuelve, `${sec}: vuelve a los tipos que estaban`);
  }


  console.log('\nForwards históricos');
  for (const [sec, tab, ir] of [
    ['ars', 'series-ars', 'switchTab'],
    ['usd', 'usd-series', 'switchUsdTab'],
  ]) {
    await page.evaluate(([t, fn]) => {
      if (fn === 'switchTab') { switchSection('pesos'); switchTab(t); }
      else { switchSection('usd'); switchUsdTab(t); }
    }, [tab, ir]);
    await page.waitForTimeout(800);

    // Entrar al modo forwards. La sección USD quedó en Spread Leg., que no
    // tiene duración: el propio cambio de modo tiene que sacarla de ahí.
    const ent = await page.evaluate(async s => {
      seriesSetModo(s, 'fwd');
      await new Promise(r => setTimeout(r, 3500));
      const st = seriesEstado[s];
      const bar = document.getElementById(`series-${s}-fwdbar`);
      const selC = document.getElementById(`series-${s}-fwd-corto`);
      const selL = document.getElementById(`series-${s}-fwd-largo`);
      const sleg = document.querySelector(`#series-${s}-tipo .msel-item[data-v="SLEG"] input`);
      const tod = document.getElementById(`series-${s}-todos`);
      return {
        modo: st.modo, sector: st.sector,
        activo: document.getElementById(`series-${s}-vista`).value === 'fwd',
        barra: bar ? bar.style.display : '',
        todos: tod ? tod.style.display : '',
        opciones: selC ? selC.options.length : 0,
        corto: selC ? selC.value : '', largo: selL ? selL.value : '',
        bonos: st.cacheFwd.porBono.size,
        conDur: [...st.cacheFwd.porBono.values()]
          .every(m => [...m.values()].every(v => v.dur > 0 && isFinite(v.tasa))),
        slegBloqueado: sleg ? sleg.disabled : null,
        pares: st.cache.porBono.size,
        lineas: st.chart ? st.chart.data.datasets.length : 0,
      };
    }, sec);
    check(ent.modo === 'fwd' && ent.activo, `${sec}: entra en modo forwards`);
    check(ent.barra === 'flex', `${sec}: aparece la barra de combinación`, ent.barra);
    check(ent.todos === 'none', `${sec}: se esconde Todos/Ninguno`, ent.todos);
    check(ent.sector !== 'SLEG', `${sec}: el spread no queda elegido`, ent.sector);
    check(ent.bonos > 1, `${sec}: trae tasa y duración por bono`, `${ent.bonos} bonos`);
    check(ent.conDur, `${sec}: toda fila tiene duración positiva y tasa finita`);
    check(ent.opciones === ent.bonos, `${sec}: un ítem por bono con datos`, `${ent.opciones}`);
    check(!!ent.corto && !!ent.largo && ent.corto !== ent.largo,
          `${sec}: arranca con corto y largo distintos`, `${ent.corto} / ${ent.largo}`);
    // El pedido explícito: no graficar todas las combinaciones por defecto.
    check(ent.pares === 0 && ent.lineas === 0, `${sec}: no grafica nada hasta elegir`, `${ent.pares} pares`);

    const add = await page.evaluate(s => {
      const st = seriesEstado[s];
      const c = document.getElementById(`series-${s}-fwd-corto`).value;
      const l = document.getElementById(`series-${s}-fwd-largo`).value;
      seriesFwdAgregar(s);
      const ds = st.chart ? st.chart.data.datasets : [];
      const serie = st.cache.porBono.get(c + '→' + l);
      const vals = serie ? [...serie.values()] : [];
      // Recálculo del forward sobre la primera rueda con datos en ambos bonos:
      // confirma que la línea salió de ESTE par y no de otro.
      let esperado = null, obtenido = null;
      for (const f of st.cacheFwd.fechas) {
        const a = st.cacheFwd.porBono.get(c).get(f), b = st.cacheFwd.porBono.get(l).get(f);
        if (a && b && b.dur !== a.dur) {
          esperado = (b.tasa * b.dur - a.tasa * a.dur) / (b.dur - a.dur);
          obtenido = serie ? serie.get(f) : null;
          break;
        }
      }
      const guardado = (JSON.parse(localStorage.getItem('bonosAR_series_fwd_v1') || '{}').pares || {})[s] || {};
      return {
        c, l, lineas: ds.length, label: ds.length ? ds[0].label : '',
        puntos: vals.length, finitos: vals.length > 0 && vals.every(v => isFinite(v)),
        esperado, obtenido,
        ejeY: st.chart ? st.chart.options.scales.y.title.text : '',
        chips: document.getElementById(`series-${s}-bonos`).querySelectorAll('.msel-panel > .msel-item').length,
        guardadas: (guardado[st.sector] || []).length,
      };
    }, sec);
    check(add.lineas === 1, `${sec}: agregar dibuja una línea`, `${add.lineas}`);
    check(add.label === `${add.c}→${add.l}`, `${sec}: la serie se llama por el par`, add.label);
    check(add.finitos, `${sec}: la serie tiene puntos finitos`, `${add.puntos} puntos`);
    check(add.esperado !== null && Math.abs(add.esperado - add.obtenido) < 1e-9,
          `${sec}: el forward graficado es el del par elegido`, `${add.esperado} vs ${add.obtenido}`);
    check(/Forward/.test(add.ejeY), `${sec}: eje Y de forwards`, add.ejeY);
    check(add.chips === 1, `${sec}: una fila por combinación en la lista de pares`, `${add.chips}`);
    check(add.guardadas === 1, `${sec}: la combinación queda guardada`, `${add.guardadas}`);

    const rech = await page.evaluate(s => {
      const st = seriesEstado[s];
      const n0 = st.cache.porBono.size;
      seriesFwdAgregar(s);                                  // el mismo par de nuevo
      const dup = st.cache.porBono.size;
      const selC = document.getElementById(`series-${s}-fwd-corto`);
      const selL = document.getElementById(`series-${s}-fwd-largo`);
      selL.value = selC.value;
      seriesFwdAgregar(s);                                  // un bono contra sí mismo
      return { n0, dup, igual: st.cache.porBono.size,
               msg: document.getElementById(`series-${s}-msg`).textContent };
    }, sec);
    check(rech.dup === rech.n0, `${sec}: no repite una combinación`, `${rech.dup}`);
    check(rech.igual === rech.n0, `${sec}: rechaza un bono contra sí mismo`, rech.msg);

    const quit = await page.evaluate(s => {
      const st = seriesEstado[s];
      const [c, l] = [...st.cache.porBono.keys()][0].split('→');
      seriesFwdQuitar(s, c, l);
      return { pares: st.cache.porBono.size, lineas: st.chart ? st.chart.data.datasets.length : 0 };
    }, sec);
    check(quit.pares === 0 && quit.lineas === 0, `${sec}: quitar saca la línea`, `${quit.pares}`);

    // Volver a tasas para no arrastrar el modo a las verificaciones siguientes.
    // La serie se vuelve a pedir: se espera a que llegue, no un tiempo fijo.
    await page.evaluate(async s => {
      seriesSetModo(s, 'tasas');
      const st = seriesEstado[s];
      for (let k = 0; k < 40; k++) {
        await new Promise(r => setTimeout(r, 250));
        const y = st.chart ? st.chart.options.scales.y.title.text : '';
        if (st.cache && st.cache.porBono.size && y && !/Forward/.test(y)) break;
      }
    }, sec);
    const vuelta = await page.evaluate(s => {
      const st = seriesEstado[s];
      const bar = document.getElementById(`series-${s}-fwdbar`);
      return { modo: st.modo, barra: bar ? bar.style.display : '', bonos: st.cache.porBono.size,
               ejeY: st.chart ? st.chart.options.scales.y.title.text : '' };
    }, sec);
    check(vuelta.modo === 'tasas' && vuelta.barra === 'none', `${sec}: vuelve a modo tasas`);
    check(vuelta.bonos > 0 && !/Forward/.test(vuelta.ejeY), `${sec}: recupera la serie de tasas`, vuelta.ejeY);
  }

  // Serie de precios: el mismo histórico leído en la otra columna. Lo que hay
  // que sostener es la moneda —el tipo de cambio es el MEP de CADA rueda, no el
  // de hoy— y que una rueda sin MEP no se dibuje en vez de heredar el de ayer.
  // La barra de liquidación dejó de existir: sus 58px en todas las solapas se
  // repartieron entre la barra de dólares (la fecha) y el header (las acciones).
  // Lo que hay que sostener es que nada de eso dejó de funcionar por mudarse.
  console.log('\nLa barra de liquidación, repartida');
  const bar = await page.evaluate(() => {
    // Con la sección USD activa el nav de pesos está oculto y mide 0: las barras se
    // miden paradas donde el usuario abre la app.
    switchSection('pesos');
    const caja = sel => { const el = document.querySelector(sel);
      return el ? Math.round(el.getBoundingClientRect().height) : null; };
    const out = {
      barraVieja: !!document.querySelector('.sbar'),
      // Los tres campos siguen existiendo, ahora en la barra de dólares.
      enUsdBar: ['g-fecha-op', 'g-plazo', 'g-liq-display']
        .map(id => { const el = document.getElementById(id); return !!el && !!el.closest('#usd-bar'); }),
      // Y las acciones, en el header.
      enHeader: ['hdr-datos-btn', 'api-status', 'g-cer-status', 'g-tamar-status', 'g-dlk-status']
        .map(id => { const el = document.getElementById(id); return !!el && !!el.closest('header.header'); }),
      altos: { header: caja('header.header'), nav: caja('#nav-pesos'), usdBar: caja('#usd-bar') },
    };
    // La fecha sigue mandando sobre la liquidación, que es con la que calcula todo.
    const f = document.getElementById('g-fecha-op'), p = document.getElementById('g-plazo');
    const fAntes = f.value, pAntes = p.value;
    f.value = '2026-09-21'; p.value = '2'; updateSettlement();
    out.liq = G_LIQ ? fmtDate(G_LIQ) : null;
    out.texto = document.getElementById('g-liq-display').textContent;
    f.value = fAntes; p.value = pAntes; updateSettlement();
    out.vuelta = G_LIQ ? fmtDate(G_LIQ) : null;
    // El menú abre, cierra con un clic afuera y con Escape.
    const m = document.getElementById('hdr-datos-menu');
    hdrDatosToggle(); out.abre = m.style.display === 'block';
    document.body.click(); out.cierraClic = m.style.display === 'none';
    hdrDatosToggle();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    out.cierraEsc = m.style.display === 'none';
    // Un clic adentro no lo cierra: Import abre el diálogo de archivos y el menú
    // tiene que seguir ahí cuando el navegador devuelve el foco.
    hdrDatosToggle();
    m.querySelector('span').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    out.sigueAbierto = m.style.display === 'block';
    hdrDatosCerrar();
    return out;
  });
  check(!bar.barraVieja, 'la barra de liquidación ya no está');
  check(bar.enUsdBar.every(Boolean), 'fecha, plazo y liquidación viven en la barra de dólares',
        JSON.stringify(bar.enUsdBar));
  check(bar.enHeader.every(Boolean), 'los refrescos y el portafolio viven en el header',
        JSON.stringify(bar.enHeader));
  check(bar.altos.header + bar.altos.nav + bar.altos.usdBar === 113,
        'las barras fijas ocupan 113px, no 171', JSON.stringify(bar.altos));
  // 21/09/2026 es lunes: dos hábiles caen el miércoles 23.
  check(bar.liq === '2026-09-23' && /23\/09/.test(bar.texto),
        'la fecha de operación sigue mandando sobre la liquidación', `${bar.liq} · ${bar.texto}`);
  check(bar.vuelta != null, 'y vuelve al valor anterior', bar.vuelta);
  check(bar.abre && bar.cierraClic && bar.cierraEsc && bar.sigueAbierto,
        'el menú Datos abre, cierra afuera y con Escape, y no se cierra solo adentro',
        JSON.stringify([bar.abre, bar.cierraClic, bar.cierraEsc, bar.sigueAbierto]));

  // Cada página tiene que terminar donde termina la ventana: el alto sale de una
  // variable CSS, y si quedara desfasada se ve como una franja muerta o como
  // scroll de más en todas las solapas a la vez.
  const altoPaginas = await page.evaluate(() => {
    const ver = (fn, id) => { fn(); const el = document.getElementById(id);
      return { id, sobra: Math.round(window.innerHeight - el.getBoundingClientRect().bottom) }; };
    const out = [];
    out.push(ver(() => { switchSection('pesos'); switchTab('breakeven'); }, 'page-breakeven'));
    out.push(ver(() => switchTab('forwards'), 'page-forwards'));
    out.push(ver(() => { switchSection('usd'); switchUsdTab('usd-forwards'); }, 'page-usd-forwards'));
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(altoPaginas.every(a => Math.abs(a.sobra) <= 1), 'cada página termina donde termina la ventana',
        JSON.stringify(altoPaginas));

  // Un pago que cae en día no hábil se cobra el hábil siguiente. El monto no se
  // toca —se devenga contra la fecha nominal, y los fixings también— pero el
  // descuento sí: un bono que vence sábado se cobra el lunes y rinde dos días
  // menos. Los bonos en dólares ya lo hacían; los de pesos descontaban contra la
  // fecha nominal y mostraban una TIR que nadie podía capturar.
  console.log('\nPago en día no hábil');
  const hab = await page.evaluate(() => {
    const out = {};
    // El helper solo: fin de semana al lunes, y un hábil no se mueve.
    const f = s => fmtDate(siguienteHabil(parseDate(s)));
    out.helper = { sabado: f('2026-09-12'), domingo: f('2026-09-13'), habil: f('2026-09-15') };
    // El de dólares quedó como alias del mismo: un solo calendario.
    out.mismoQueUsd = f('2026-11-07') === fmtDate(bopSiguienteHabil(parseDate('2026-11-07')));
    const liq = G_LIQ || addHabiles(TODAY, 1);
    // Los bonos que ya vencían en fin de semana descuentan al hábil siguiente.
    out.finde = (CER_BONDS || []).filter(b => b.vcto && !esHabil(parseDate(b.vcto)) && b.precio)
      .map(b => { const e = cerEnrich(b);
        return { t: b.ticker, vcto: b.vcto, pago: f(b.vcto),
                 dias: e.dias, nominal: diasACT(liq, parseDate(b.vcto)) }; });
    // Y uno que vence en día hábil no se mueve ni un día.
    const sano = (CER_BONDS || []).find(b => b.vcto && esHabil(parseDate(b.vcto)) && b.precio
                                             && diasACT(liq, parseDate(b.vcto)) > 5);
    if (sano) { const e = cerEnrich(sano);
      out.sano = { t: sano.ticker, dias: e.dias, nominal: diasACT(liq, parseDate(sano.vcto)) }; }
    // Declarar feriado el día del vencimiento corre el pago, alarga el plazo y
    // baja la tasa; el monto —factor CER y fecha de fixing— queda igual.
    const b = (CER_BONDS || []).find(x => x.precio && x.vcto && esHabil(parseDate(x.vcto))
                                          && diasACT(liq, parseDate(x.vcto)) > 20);
    if (b) {
      const antes = cerEnrich(b);
      const fixAntes = fmtDate(cerGetFechaCer(parseDate(b.vcto)));
      _FERIADOS_EXTRA.push({ fecha: b.vcto, desc: 'Smoke: feriado de prueba' });
      feriadosRebuildSet();
      const despues = cerEnrich(b);
      const fixDespues = fmtDate(cerGetFechaCer(parseDate(b.vcto)));
      _FERIADOS_EXTRA.pop(); feriadosRebuildSet();
      const vuelta = cerEnrich(b);
      out.feriado = { t: b.ticker, vcto: b.vcto,
        diasAntes: antes.dias, diasDespues: despues.dias, diasVuelta: vuelta.dias,
        tirAntes: antes.tir, tirDespues: despues.tir,
        factorIgual: antes.factor === despues.factor, fixIgual: fixAntes === fixDespues };
    }
    return out;
  });
  check(hab.helper.sabado === '2026-09-14' && hab.helper.domingo === '2026-09-14'
        && hab.helper.habil === '2026-09-15',
        'el fin de semana se cobra el lunes y un hábil no se mueve', JSON.stringify(hab.helper));
  check(hab.mismoQueUsd, 'los bonos en dólares usan el mismo calendario, no otro');
  if (!hab.finde.length) omitir('un vencimiento en fin de semana descuenta al hábil siguiente',
                                'ningún bono CER vence en fin de semana');
  else check(hab.finde.every(x => x.dias > x.nominal && x.pago > x.vcto),
             'un vencimiento en fin de semana descuenta al hábil siguiente',
             JSON.stringify(hab.finde));
  if (!hab.sano) omitir('un vencimiento en día hábil no se mueve', 'sin bono con vencimiento lejano');
  else check(hab.sano.dias === hab.sano.nominal, 'un vencimiento en día hábil no se mueve',
             JSON.stringify(hab.sano));
  if (!hab.feriado) omitir('declarar feriado el vencimiento corre el pago', 'sin bono CER con precio');
  else {
    check(hab.feriado.diasDespues === hab.feriado.diasAntes + 1,
          'declarar feriado el día del vencimiento agrega un día de espera',
          JSON.stringify(hab.feriado));
    check(hab.feriado.tirDespues < hab.feriado.tirAntes,
          'y con el mismo monto más lejos, la tasa baja',
          `${hab.feriado.t}: ${hab.feriado.tirAntes.toFixed(4)}% \u2192 ${hab.feriado.tirDespues.toFixed(4)}%`);
    check(hab.feriado.factorIgual && hab.feriado.fixIgual,
          'el monto no cambia: mismo factor CER y mismo fixing',
          JSON.stringify([hab.feriado.factorIgual, hab.feriado.fixIgual]));
    check(hab.feriado.diasVuelta === hab.feriado.diasAntes,
          'y sacando el feriado vuelve al plazo original', String(hab.feriado.diasVuelta));
  }

  console.log('\nSeries de precios');
  const tc = await page.evaluate(async () => {
    const t = await seriesMepSerie();
    const fs = [...t.mapa.keys()].sort();
    const medio = fs[Math.floor(fs.length / 2)];
    return { n: t.mapa.size, ult: t.ult, vivo: t.vivo,
             // Una rueda del medio tiene su propio MEP, distinto del último.
             medio, mepMedio: t.de(medio), mepUlt: t.de(t.ult),
             // Un hueco viejo no se rellena; una rueda posterior al último cierre
             // toma el MEP en vivo, que es del mismo momento que el precio en vivo.
             hueco: t.de('2021-01-04'), futura: t.de('2999-01-01') };
  });
  // El MEP sale del histórico de data912, que a veces no responde. Sin él no hay
  // nada que probar sobre la conversión: se omite, no se falla.
  const hayMep = tc.n > 0;
  if (!hayMep) omitir('el MEP histórico se arma rueda a rueda', 'data912 no devolvió el histórico de AL30');
  else {
    check(tc.n > 100 && tc.ult > '2024-01-01', 'el MEP histórico se arma rueda a rueda',
          `${tc.n} ruedas, última ${tc.ult}`);
    check(tc.mepMedio > 0 && tc.mepUlt > 0 && tc.mepMedio !== tc.mepUlt,
          'cada rueda tiene su propio MEP, no el de hoy',
          `${tc.medio}: ${tc.mepMedio && tc.mepMedio.toFixed(2)} vs ${tc.ult}: ${tc.mepUlt && tc.mepUlt.toFixed(2)}`);
    check(tc.hueco === null, 'una rueda sin MEP no hereda el del día anterior');
  }
  if (tc.vivo == null || !hayMep) omitir('la rueda que data912 no cerró toma el MEP en vivo', 'sin MEP en vivo');
  else check(tc.futura === tc.vivo, 'la rueda que data912 no cerró toma el MEP en vivo',
             String(tc.vivo && tc.vivo.toFixed(2)));

  for (const [sec, tab, ir, sector, guardaUsd] of [
    ['ars', 'series-ars', 'switchTab', 'CER', false],
    ['usd', 'usd-series', 'switchUsdTab', 'BON', true],
  ]) {
    const pr = await page.evaluate(async ([s, t, fn, sector, guardaUsd]) => {
      const esperar = ms => new Promise(r => setTimeout(r, ms));
      if (fn === 'switchTab') { switchSection('pesos'); switchTab(t); }
      else { switchSection('usd'); switchUsdTab(t); }
      const modoPrevio = seriesEstado[s].modo, monedaPrevia = seriesEstado[s].moneda;
      // La moneda "propia" del sector primero: ahí no hay conversión ninguna.
      seriesSetModo(s, 'precios');
      seriesSetSector(s, sector);
      seriesSetMoneda(s, guardaUsd ? 'USD' : 'ARS');
      await esperar(5000);
      const st = seriesEstado[s];
      const out = { modo: st.modo, ejeY: st.chart ? st.chart.options.scales.y.title.text : '',
                    bonos: st.cache.porBono.size, ruedas: st.cache.fechas.length };
      // Los tipos que no son un bono quedan bloqueados en el desplegable.
      out.bloqueados = SERIES_CFG[s].sectores.filter(o => {
        const el = document.querySelector(`#series-${s}-tipo .msel-item[data-v="${o.v}"] input`);
        return el && el.disabled;
      }).map(o => o.v);
      out.sinPrecio = SERIES_CFG[s].sectores.filter(o => o.precio === false).map(o => o.v);
      if (!st.cache.porBono.size) { out.sinDatos = true; return out; }
      // El bono con más ruedas que siga cotizando en la última. El primero de la
      // lista puede ser una letra ya vencida, sin precio al final: el 08/10/2026
      // tocó la S17A6 y los tres checks de abajo fallaron sin que hubiera error.
      const fUlt = st.cache.fechas[st.cache.fechas.length - 1];
      const tk = [...st.cache.porBono.entries()].filter(([, m]) => m.has(fUlt))
        .sort((x, y) => y[1].size - x[1].size).map(([k]) => k)[0] || [...st.cache.porBono.keys()][0];
      const propia = new Map(st.cache.porBono.get(tk));
      const idx = st.cache.fechas.length - 1;
      out.tip = st.chart.options.plugins.tooltip.callbacks.label(
        { parsed: { y: propia.get(st.cache.fechas[idx]) }, raw: propia.get(st.cache.fechas[idx]),
          dataset: { label: tk }, dataIndex: idx });
      // Y ahora la otra: cada punto tiene que ser el mismo, al MEP de SU rueda.
      seriesSetMoneda(s, guardaUsd ? 'ARS' : 'USD');
      // Convertir pide el MEP histórico y el vivo: se le da aire de sobra para que
      // un data912 lento no se lea como un error de conversión.
      await esperar(9000);
      const st2 = seriesEstado[s];
      out.ejeYOtra = st2.chart ? st2.chart.options.scales.y.title.text : '';
      const elMsg = document.getElementById(`series-${s}-msg`);
      out.msg = elMsg ? elMsg.textContent : '';
      const otra = st2.cache.porBono.get(tk) || new Map();
      const t2 = await seriesMepSerie();
      let comparadas = 0, tcs = new Set();
      const malas = [], vivas = [];
      for (const [f, v] of otra) {
        const base = propia.get(f), mep = t2.de(f);
        if (base == null || !(mep > 0)) continue;
        const esperado = guardaUsd ? base * mep : base / mep;
        const error = Math.abs(v - esperado) / Math.abs(esperado);
        tcs.add(Math.round((guardaUsd ? v / base : base / v) * 100) / 100);
        // La rueda que data912 todavía no cerró se valúa con el MEP EN VIVO, que
        // se mueve entre una medición y la otra: ahí la igualdad exacta no aplica
        // —cada vista es coherente en el momento en que se dibuja— y lo que se
        // exige es que siga siendo el mismo tipo de cambio, no otro.
        if (!t2.mapa.has(f)) { if (error > 0.02) vivas.push({ f, error: +error.toFixed(5) }); continue; }
        comparadas++;
        if (error > 1e-9) malas.push({ f, v, esperado: +esperado.toFixed(6) });
      }
      out.comparadas = comparadas; out.malas = malas; out.vivas = vivas; out.tcsDistintos = tcs.size;
      out.ticker = tk;
      // Volver a tasas no puede dejar el gráfico roto.
      seriesSetModo(s, 'tasas');
      await esperar(4000);
      out.vuelta = { modo: seriesEstado[s].modo,
                     ejeY: seriesEstado[s].chart ? seriesEstado[s].chart.options.scales.y.title.text : '',
                     bonos: seriesEstado[s].cache.porBono.size };
      seriesSetModo(s, modoPrevio); seriesSetMoneda(s, monedaPrevia);
      await esperar(3000);
      return out;
    }, [sec, tab, ir, sector, guardaUsd]);

    const simb = guardaUsd ? 'US$' : '$';
    const otro = guardaUsd ? '$' : 'US$';
    check(pr.modo === 'precios' && pr.ejeY === `Precio (${simb})`,
          `${sec}: el eje dice precio y en qué moneda`, pr.ejeY);
    check(pr.sinPrecio.length > 0 && pr.sinPrecio.every(v => pr.bloqueados.includes(v)),
          `${sec}: lo que no es un bono no se puede pedir en precios`,
          `sin precio ${JSON.stringify(pr.sinPrecio)} · bloqueados ${JSON.stringify(pr.bloqueados)}`);
    if (pr.sinDatos) { omitir(`${sec}: la serie de precios`, 'sin ruedas con precio guardado'); continue; }
    check(pr.bonos > 0 && pr.ruedas > 0, `${sec}: trae un precio por bono y por rueda`,
          `${pr.bonos} bonos · ${pr.ruedas} ruedas`);
    check(Array.isArray(pr.tip) && pr.tip.length === 2 && pr.tip[0].includes(simb) && /%$/.test(pr.tip[1]),
          `${sec}: el globo muestra el precio y debajo la tasa de esa rueda`, JSON.stringify(pr.tip));
    if (!hayMep) {
      omitir(`${sec}: el precio en la otra moneda`, 'data912 no devolvió el histórico de AL30');
      check(/sin MEP/.test(pr.msg || ''), `${sec}: y el gráfico dice por qué quedó vacío`, pr.msg);
    } else {
      check(pr.ejeYOtra === `Precio (${otro})`, `${sec}: el botón de moneda cambia el eje`, pr.ejeYOtra);
      check(pr.comparadas > 0 && pr.malas.length === 0,
            `${sec}: cada punto es el mismo precio al MEP de su rueda`,
            `${pr.ticker}: ${pr.comparadas} ruedas` + (pr.malas.length ? ' \u2014 ' + JSON.stringify(pr.malas.slice(0, 3)) : ''));
      check(pr.vivas.length === 0,
            `${sec}: la rueda con MEP en vivo sigue al mismo tipo de cambio`,
            JSON.stringify(pr.vivas.slice(0, 3)));
      check(pr.tcsDistintos > 1, `${sec}: el tipo de cambio es el de cada rueda, no uno solo`,
            `${pr.tcsDistintos} valores distintos en ${pr.comparadas} ruedas`);
    }
    check(pr.vuelta.modo === 'tasas' && pr.vuelta.bonos > 0 && /%/.test(pr.vuelta.ejeY),
          `${sec}: volver a tasas recupera la serie`, pr.vuelta.ejeY);
  }

  // La moneda elegida sobrevive, como el modo: se guardan juntas.
  const monLs = await page.evaluate(() => {
    seriesFwdLoad();
    const antes = JSON.parse(JSON.stringify(seriesFwdMoneda));
    seriesFwdMoneda.ars = 'USD'; seriesFwdSave();
    seriesFwdMoneda.ars = 'ARS'; seriesFwdLoad();
    const leido = seriesFwdMoneda.ars;
    seriesFwdMoneda = antes; seriesFwdSave();
    return { leido, restaurado: seriesFwdMoneda.ars };
  });
  check(monLs.leido === 'USD', 'la moneda del precio se guarda junto al modo', JSON.stringify(monLs));

  console.log('\nMAE — mayorista y futuros de dólar');

  // Lo puro primero: no depende de la red ni del horario.
  const puro = await page.evaluate(() => ({
    // El MAE serializa la hora argentina con forma de unix UTC, así que hay que
    // leer las partes en UTC a propósito. El runner de CI corre en UTC, con lo
    // cual esto vigila el formato; la conversión en sí se ve en la app.
    hora: maeHoraART(Date.UTC(2026, 8, 9, 14, 59) / 1000),
    horaPad: maeHoraART(Date.UTC(2026, 8, 9, 9, 5) / 1000),
    // DLR + MM + YYYY
    tk: maeTickerFromVcto('2026-09-30'),
    tkEnero: maeTickerFromVcto('2027-01-15'),
    tkNulo: maeTickerFromVcto('no-es-fecha'),
    tieneCierre: typeof MAE_CIERRE_H === 'number' && MAE_CIERRE_H === 15,
  }));
  check(puro.hora === '14:59', 'lee la hora del tick del MAE', puro.hora);
  check(puro.horaPad === '09:05', 'rellena hora y minuto con cero', puro.horaPad);
  check(puro.tk === 'DLR092026', 'mapea vencimiento a contrato', puro.tk);
  check(puro.tkEnero === 'DLR012027', 'rellena el mes con cero', puro.tkEnero);
  check(puro.tkNulo === null, 'una fecha inválida no arma ticker', String(puro.tkNulo));
  check(puro.tieneCierre, 'el cierre de la rueda mayorista es a las 15');

  // Precedencia del A3500. Es la razón de ser del refactor: antes el refresco
  // escribía en dlkTCOverride y te pisaba el valor que habías puesto a mano.
  // Se controlan las tres entradas para que el resultado no dependa de si el BCRA
  // ya publicó el fix de hoy: con el índice real, el oficial tapa al intradiario
  // y no se podría ver el orden completo.
  const prec = await page.evaluate(() => {
    const bkOver = dlkTCOverride, bkLive = A3500_LIVE, bkIdx = DLK_INDEX;
    const viejo = { fecha: '2026-01-02', valor: 900 };
    const out = {};
    try {
      // Sin fix de hoy publicado: manda el intradiario del MAE.
      DLK_INDEX = [viejo];
      dlkTCOverride = null; A3500_LIVE = { valor: 1111.11, hora: '12:34' };
      out.live = dlkTCHoy(); out.fLive = dlkTCFuente().tipo;
      // Con el fix de hoy publicado: el oficial le gana al intradiario.
      DLK_INDEX = [viejo, { fecha: hoyAR(), valor: 1500 }];
      out.oficial = dlkTCHoy(); out.fOficial = dlkTCFuente().tipo;
      // Lo escrito a mano le gana a todo.
      dlkTCOverride = 2222.22;
      out.manual = dlkTCHoy(); out.fManual = dlkTCFuente().tipo;
      // Sin manual ni intradiario ni fix de hoy: último cierre disponible.
      dlkTCOverride = null; A3500_LIVE = null; DLK_INDEX = [viejo];
      out.cierre = dlkTCHoy(); out.fCierre = dlkTCFuente().tipo;
    } finally {
      dlkTCOverride = bkOver; A3500_LIVE = bkLive; DLK_INDEX = bkIdx;
    }
    return out;
  });
  check(prec.manual === 2222.22 && prec.fManual === 'manual',
        'lo escrito a mano le gana a todo', `${prec.manual} / ${prec.fManual}`);
  check(prec.oficial === 1500 && prec.fOficial === 'oficial',
        'el fix del BCRA del día le gana al intradiario', `${prec.oficial} / ${prec.fOficial}`);
  check(prec.live === 1111.11 && prec.fLive === 'mae',
        'sin fix del día, manda el mayorista del MAE', `${prec.live} / ${prec.fLive}`);
  check(prec.cierre === 900 && prec.fCierre === 'cierre',
        'sin nada más, cae al último cierre oficial', `${prec.cierre} / ${prec.fCierre}`);

  // La red, solo si la rueda está abierta: fuera de 10-15 ART no hay nada nuevo
  // que pedir y afirmar lo contrario haría fallar el build por horario.
  const red = await page.evaluate(async () => {
    if (!maeRuedaAbierta()) return { cerrada: true };
    // Un timeout suelto contra una API pública no es una regresión del código.
    // Se reintenta una vez: si el Worker o el MAE están realmente caídos, el
    // segundo intento también falla y el build se pone en rojo igual.
    const conReintento = async fn => {
      try { return await fn(); }
      catch (e) { await new Promise(r => setTimeout(r, 3000)); return fn(); }
    };
    try {
      const spot = await conReintento(() => maeFetchSpot());
      const curva = await conReintento(() => maeFetchFuturos());
      const ar = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }));
      return {
        cerrada: false, horaAr: ar.getHours() + ar.getMinutes() / 60,
        spot: spot && spot.valor, hora: spot && spot.hora,
        n: curva.length,
        ordenada: curva.every((c, i) => i === 0 ||
          (c.anio > curva[i - 1].anio || (c.anio === curva[i - 1].anio && c.mes > curva[i - 1].mes))),
        precios: curva.every(c => c.precio > 0),
      };
    } catch (e) { return { cerrada: false, error: e.message }; }
  });
  if (red.cerrada) {
    console.log('  \x1b[33m--\x1b[0m    rueda mayorista cerrada: no se verifica la red del MAE');
  } else if (red.error) {
    // Sin el Worker redeployado con la ruta /mae esto falla, y tiene que verse.
    check(false, 'el MAE responde por el Worker', red.error);
  } else {
    // En la primera hora puede no haber operado nadie todavía: el 01/12/2026 a
    // las 10:32 el MAE no tenía ninguna operación de UST$T. Desde las 11, sin
    // mayorista es una falla.
    if (!(red.spot > 0) && red.horaAr < 11) omitir('el mayorista del MAE', 'en la primera hora de la rueda todavía no operó');
    else check(red.spot > 0, 'llega el mayorista (contado, o de 24 hs si ese día no hubo contado)', `${red.spot} a las ${red.hora}`);
    // El MAE devuelve sólo los contratos que ya operaron ese día, así que la
    // curva se va llenando durante la rueda: a las 10:20 había 3 contratos y al
    // cierre 12. Exigir un número fijo haría fallar el build por la hora.
    check(red.n >= 1, 'llega la curva de futuros', `${red.n} contratos`);
    check(red.ordenada, 'la curva viene ordenada por vencimiento');
    check(red.precios, 'todos los contratos traen precio');
  }

  // El ciclo automático tiene que VOLCAR la curva sobre los sintéticos, no sólo
  // traerla. Traerla sin volcarla dejaba el precio del futuro viejo y era la
  // diferencia entre "se actualiza solo" y "hay que apretar el botón".
  // El pedido al MAE vive en maeRefrescar, que es por donde entran el arranque,
  // el ciclo y el botón ↻ Precios. La cadena que se verifica acá es
  // refrescoCiclo → fetchAllPrices → maeRefrescar → maeAplicarFuturos.
  const auto = await page.evaluate(() => ({
    existe: typeof maeAplicarFuturos === 'function',
    enCiclo: /maeAplicarFuturos/.test(maeRefrescar.toString())
          && /maeRefrescar/.test(fetchAllPrices.toString())
          && /fetchAllPrices/.test(refrescoCiclo.toString()),
    spotEnCiclo: /maeFetchSpot/.test(maeRefrescar.toString()),
  }));
  check(auto.existe, 'existe el volcado de la curva a los sintéticos');
  check(auto.enCiclo, 'el ciclo automático aplica la curva, no sólo la trae');
  check(auto.spotEnCiclo, 'el ciclo automático trae el mayorista');

  const volcado = await page.evaluate(() => {
    const bkS = SINT_BONDS, bkD = DLK_BONDS, bkT = currentTab;
    try {
      currentTab = 'lecap';   // que no intente redibujar la tabla de sintéticos
      DLK_BONDS = [{ ticker: 'TESTDLK', vcto: '2026-10-31' }];
      SINT_BONDS = [{ ticker: 'TESTDLK', precioFuturo: 1 }];
      const n = maeAplicarFuturos([
        { ticker: 'DLR092026', mes: 9,  anio: 2026, precio: 1529.5, hora: '14:59' },
        { ticker: 'DLR102026', mes: 10, anio: 2026, precio: 1553.5, hora: '14:59' },
      ]);
      return { n, precio: SINT_BONDS[0].precioFuturo };
    } finally {
      SINT_BONDS = bkS; DLK_BONDS = bkD; currentTab = bkT;
      sintSaveBonds();   // deshacer lo que el volcado guardó con el fixture
    }
  });
  check(volcado.n === 1 && volcado.precio === 1553.5,
        'el volcado toma el contrato del mes del vencimiento', String(volcado.precio));

  // El Resumen grafica los sintéticos y es la solapa que queda abierta todo el
  // día. Actualizar el dato sin repintarla deja la tasa vieja en pantalla, que
  // es peor que no actualizar: parece fresca y no lo es.
  const resumen = await page.evaluate(() => ({
    hook: typeof beRefreshIfVisible === 'function',
    desdeTC: /beRefreshIfVisible/.test(a3500Repropagar.toString()),
    desdeFuturos: /beRefreshIfVisible/.test(maeAplicarFuturos.toString()),
    graficaSint: /SINT_BONDS/.test(beRenderChartTF.toString()),
  }));
  check(resumen.hook, 'existe el refresco del Resumen');
  check(resumen.graficaSint, 'el Resumen grafica los sintéticos');
  check(resumen.desdeTC, 'un cambio de tipo de cambio repinta el Resumen');
  check(resumen.desdeFuturos, 'un cambio de futuros repinta el Resumen');

  // Dos regresiones que aparecieron usando la app, no en el test:
  //  · dlkFetchPrices llamaba a dlkResetA3500, que estampaba la fecha del último
  //    cierre en la etiqueta. El valor mostrado era el del MAE, pero al lado
  //    decía "09/09/2026", y eso se lee como dato viejo.
  //  · SINT_BONDS sólo se cargaba al abrir la solapa, así que el volcado de la
  //    curva no encontraba nada que actualizar.
  const etiq = await page.evaluate(() => {
    const bkLive = A3500_LIVE, bkOver = dlkTCOverride;
    try {
      dlkTCOverride = null;
      A3500_LIVE = { valor: 1234.5, hora: '11:22' };
      const esperada = dlkTCFuente().etiqueta;
      dlkResetA3500();
      return {
        esperada,
        trasReset: (document.getElementById('usd-a3500-label') || {}).textContent,
        // Los dos caminos de refresco: el de la solapa DLK y el global, que es
        // el que se usa todo el día.
        refrescoNoResetea: !/dlkResetA3500/.test(dlkFetchPrices.toString())
                        && !/dlkResetA3500/.test(fetchAllPrices.toString()),
        sintVuelca: /maeAplicarFuturos/.test(sintInit.toString()),
        volcadoCargaBonos: /sintCargarEstado/.test(maeAplicarFuturos.toString()),
      };
    } finally { A3500_LIVE = bkLive; dlkTCOverride = bkOver; a3500Pintar(); }
  });
  check(etiq.trasReset === etiq.esperada, 'el ↺ deja la etiqueta de la fuente vigente',
        `"${etiq.trasReset}" vs "${etiq.esperada}"`);
  check(etiq.refrescoNoResetea, 'refrescar precios no pisa el A3500 con el último cierre');
  check(etiq.sintVuelca, 'abrir Sintéticos vuelca la curva de futuros');
  check(etiq.volcadoCargaBonos, 'el volcado carga los sintéticos si no están en memoria');

  // ↻ Precios no pedía nada al MAE: el mayorista y los futuros quedaban como
  // estaban y había que ir hasta Sintéticos a apretar ↻ MAE. Y al arrancar, la
  // curva llegaba antes que las definiciones DLK, así que el volcado se iba sin
  // hacer nada y sólo se recuperaba al abrir esa solapa.
  const mae = await page.evaluate(async () => {
    const bkSpot = maeFetchSpot, bkFut = maeFetchFuturos, bkRueda = maeRuedaAbierta;
    let spots = 0, futs = 0;
    try {
      window.maeFetchSpot = async () => { spots++; return null; };
      window.maeFetchFuturos = async () => { futs++; return []; };
      window.maeRuedaAbierta = () => false;
      await maeRefrescar(false);
      const cerrado = spots + futs;
      await maeRefrescar(true);
      return {
        cerrado, forzado: spots + futs,
        enPrecios: /maeRefrescar/.test(fetchAllPrices.toString()),
        enCiclo: /fetchAllPrices\(true\)/.test(refrescoCiclo.toString()),
        trasSupabase: /maeAplicarFuturos/.test(supaLoadSharedData.toString()),
      };
    } finally {
      window.maeFetchSpot = bkSpot;
      window.maeFetchFuturos = bkFut;
      window.maeRuedaAbierta = bkRueda;
    }
  });
  check(mae.enPrecios, 'refrescar precios también pide el MAE');
  check(mae.enCiclo, 'el ciclo automático refresca por el mismo camino que el botón');
  check(mae.cerrado === 0, 'con la rueda cerrada el ciclo no pide nada al MAE',
        `${mae.cerrado} pedidos`);
  check(mae.forzado === 2, 'un pedido explícito trae el cierre igual',
        `${mae.forzado} pedidos`);
  check(mae.trasSupabase, 'al llegar las definiciones DLK se vuelca la curva pendiente');

  // La tasa de descuento de los sintéticos se leía sólo al abrir esa solapa,
  // pero el Resumen los grafica desde el arranque. Al recargar la página salían
  // calculados con descuento 0: el sintético más corto daba 41,49% de TNA en vez
  // de 15,05% y ese punto solo estiraba el eje del gráfico de 14-30 a 20-45.
  const sintTasa = await page.evaluate(() => {
    const bkTasa = SINT_TASA_DESC, bkLs = localStorage.getItem('bonosAR_sint_tasa_desc_v1');
    try {
      localStorage.setItem('bonosAR_sint_tasa_desc_v1', '30');
      _sintCargado = false; SINT_TASA_DESC = null;
      beRenderChartTF();               // el camino del Resumen, sin pasar por Sintéticos
      const trasChart = SINT_TASA_DESC;
      _sintCargado = false; SINT_TASA_DESC = null;
      beCPEnrich({ ticker: (SINT_BONDS[0] || {}).ticker || 'X', tipo: 'sint' });
      const trasTabla = SINT_TASA_DESC;   // el comparador del Resumen
      _sintCargado = false; SINT_TASA_DESC = null;
      maeAplicarFuturos([]);           // el camino del volcado del MAE
      return { trasChart, trasTabla, trasMae: SINT_TASA_DESC };
    } finally {
      SINT_TASA_DESC = bkTasa;
      if (bkLs == null) localStorage.removeItem('bonosAR_sint_tasa_desc_v1');
      else localStorage.setItem('bonosAR_sint_tasa_desc_v1', bkLs);
    }
  });
  check(sintTasa.trasChart === 30, 'graficar el Resumen carga la tasa de descuento de los sintéticos',
        String(sintTasa.trasChart));
  check(sintTasa.trasTabla === 30, 'la tabla del Resumen también la carga', String(sintTasa.trasTabla));
  check(sintTasa.trasMae === 30, 'el volcado del MAE también la carga', String(sintTasa.trasMae));

  // Caución: el tramo corto de la curva de pesos, que hasta ahora arrancaba en
  // la LECAP más corta. Sale de BYMA directo del navegador, sin pasar por el
  // Worker, porque manda la cabecera CORS con el origen que la pide.
  console.log('\nCaución en pesos');
  const cau = await page.evaluate(async () => {
    await caucionFetch(true);
    const bk = SINT_TASA_DESC;
    try {
      SINT_TASA_DESC = null;
      const auto = sintTasaDescEfectiva();
      SINT_TASA_DESC = 44.4;
      const manual = sintTasaDescEfectiva();
      SINT_TASA_DESC = null;
      return {
        n: CAUCION_ARS.length,
        corta: caucionCorta(),
        primera: CAUCION_ARS[0] || null,
        creciente: CAUCION_ARS.every((c, i) => i === 0 || c.dias > CAUCION_ARS[i - 1].dias),
        sinCeros: CAUCION_ARS.every(c => c.tna > 0 && c.dias > 0),
        auto, manual,
      };
    } finally { SINT_TASA_DESC = bk; sintPintarTasaDesc(); }
  });
  if (!cau.n) {
    omitir('caución en pesos', 'BYMA no devolvió la rueda de cauciones ahora');
  } else {
    check(cau.n >= 3, 'trae la curva de caución en pesos', cau.n + ' plazos');
    check(cau.creciente && cau.sinCeros, 'ordenada por plazo y sin tasas en cero',
          JSON.stringify(cau.primera));
    check(cau.corta > 0 && cau.corta < 200, 'la más corta es una tasa plausible',
          cau.corta + '% TNA a ' + cau.primera.dias + ' día(s)');
    check(cau.auto === cau.corta, 'sin tasa escrita, el sintético descuenta a la caución',
          cau.auto + ' vs ' + cau.corta);
    check(cau.manual === 44.4, 'con tasa escrita, manda la tuya', String(cau.manual));

    const capa = await page.evaluate(async () => {
      switchSection('pesos'); switchTab('breakeven');
      await new Promise(r => setTimeout(r, 2500));
      const dsCau = () => (beChartTF && beChartTF.data.datasets.find(x => /cauci/i.test(x.label))) || null;
      const bk = beChartCaucion;
      beChartCaucion = true; beRenderChartTF();
      await new Promise(r => setTimeout(r, 400));
      const d = dsCau();
      const pts = d ? d.data : [];
      const con = pts.length;
      beChartCaucion = false; beRenderChartTF();
      await new Promise(r => setTimeout(r, 400));
      const sin = dsCau() ? dsCau().data.length : 0;
      beChartCaucion = bk; beRenderChartTF();
      await new Promise(r => setTimeout(r, 400));
      const tf = ((beChartTF.data.datasets.find(x => x.label === 'tf')) || {}).data || [];
      return {
        con, sin,
        xCau: pts.length ? Math.min.apply(null, pts.map(p => p.x)) : null,
        xTf: tf.length ? Math.min.apply(null, tf.map(p => p.x)) : null,
        montos: pts.every(p => p.monto >= 1e9),
      };
    });
    check(capa.con > 0 && capa.sin === 0, 'la capa entra al gráfico y el botón la saca',
          capa.con + ' puntos con, ' + capa.sin + ' sin');
    check(capa.montos, 'sólo entran los plazos con monto operado');
    // La caución cubre el tramo corto SIEMPRE QUE las letras no lleguen ahí solas.
    // Los días previos a un vencimiento la letra más corta queda en dos o tres días,
    // debajo del plazo más corto que la rueda de cauciones opera con volumen, y la
    // comparación deja de decir algo: no es que la capa falle, es que ese día no
    // hay tramo que cerrar.
    if (capa.xTf == null) {
      omitir('la caución cierra el tramo corto', 'no hay LECAPs con precio ahora');
    } else if (capa.xCau >= capa.xTf) {
      omitir('la caución cierra el tramo que las letras no cubren',
             `hay una letra a ${capa.xTf} días, más corta que la caución más corta (${capa.xCau})`);
    } else {
      check(capa.xCau < capa.xTf, 'la caución cierra el tramo que las letras no cubren',
            'caución desde ' + capa.xCau + ' días, letras desde ' + capa.xTf);
    }
  }


  // IOL se eliminó por completo: no debe quedar ni el modal ni las credenciales.
  const iol = await page.evaluate(() => ({
    modal: !!document.getElementById('iol-creds-modal'),
    funcs: ['rofexFetch', 'iolGetToken', 'iolCredsOpen', 'iolAuth']
      .filter(f => typeof window[f] === 'function'),
    creds: !!localStorage.getItem('bonosAR_iol_creds_v1'),
    token: !!localStorage.getItem('bonosAR_iol_token_v1'),
    boton: (document.getElementById('sint-rofex-btn') || {}).textContent || '',
  }));
  check(!iol.modal, 'no queda el modal de credenciales de IOL');
  check(iol.funcs.length === 0, 'no quedan funciones de IOL', iol.funcs.join(', '));
  check(!iol.creds && !iol.token, 'las credenciales guardadas de IOL se borran');
  check(/MAE/.test(iol.boton), 'el botón de futuros apunta al MAE', iol.boton);

  // ── Senderos proyectados: REM, TAMAR y dólar ──────────────────────────────
  console.log('\nProyecciones — REM, TAMAR y dólar');

  const rem = await page.evaluate(async () => {
    await remFetch(true);
    if (!REM_DATA) return { falla: 'rem.json no se pudo leer' };
    const dias = Math.round((Date.now() - new Date(REM_DATA.relevamiento + 'T00:00:00Z')) / 86400000);
    return {
      relevamiento: REM_DATA.relevamiento, dias,
      ipc: REM_DATA.ipc.length, tamar: REM_DATA.tamar.length, tcn: REM_DATA.tcn.length,
      anclas: Object.keys(REM_DATA.anclas || {}).length,
      tcnEsNivel: REM_DATA.tcn.every(p => p.v > 100),
      tamarEsTNA: REM_DATA.tamar.every(p => p.v > 0 && p.v < 300),
    };
  });
  check(!rem.falla, 'rem.json se sirve y parsea', rem.falla || '');
  check(rem.ipc >= 5 && rem.tamar >= 5 && rem.tcn >= 5,
        'el REM trae las tres series mensuales', JSON.stringify(rem));
  // El REM sale una vez por mes. Más de 75 días sin renovarse significa que el
  // workflow dejó de andar y la app está proyectando con datos viejos.
  check(rem.dias != null && rem.dias <= 75,
        'el relevamiento del REM está al día', `${rem.relevamiento} (${rem.dias} días)`);
  check(rem.tcnEsNivel, 'el tipo de cambio del REM viene en niveles, no en variación');
  check(rem.tamarEsTNA, 'la TAMAR del REM viene como TNA en porcentaje');

  // La extensión por anclas tiene que aterrizar exactamente sobre el ancla.
  const anc = await page.evaluate(() => {
    const hasta = proyMesAdd(proyMesHoy(), 72);
    const out = {};
    const tcn = proyExtender(REM_DATA.tcn, REM_DATA.anclas.tcn, 'tcn', hasta);
    const tam = proyExtender(REM_DATA.tamar, REM_DATA.anclas.tamar, 'tamar', hasta);
    const ipc = proyExtender(REM_DATA.ipc, REM_DATA.anclas.ipc, 'ipc', hasta);
    for (const [k, path, anclas] of [['tcn', tcn, REM_DATA.anclas.tcn],
                                      ['tamar', tam, REM_DATA.anclas.tamar]]) {
      const mes = Object.keys(anclas).sort().pop();
      const p = path.find(x => x.mes === mes);
      out[k] = { mes, esperado: anclas[mes], obtenido: p ? p.v : null };
    }
    // El acumulado del año calendario tiene que reproducir el ancla interanual.
    const mesIpc = Object.keys(REM_DATA.anclas.ipc).sort().pop();
    const anio = mesIpc.substring(0, 4);
    const delAnio = ipc.filter(x => x.mes.startsWith(anio + '-'));
    let acc = 1; delAnio.forEach(x => acc *= 1 + x.v / 100);
    out.ipc = { anio, meses: delAnio.length, esperado: REM_DATA.anclas.ipc[mesIpc],
                obtenido: (acc - 1) * 100 };
    out.largo = tcn.length;
    out.creciente = tcn.every((p, i) => i === 0 || p.v >= tcn[i - 1].v - 1e-9);
    return out;
  });
  check(anc.tcn.obtenido != null && Math.abs(anc.tcn.obtenido - anc.tcn.esperado) < 0.01,
        'el sendero del dólar aterriza en el ancla anual del REM', JSON.stringify(anc.tcn));
  check(anc.tamar.obtenido != null && Math.abs(anc.tamar.obtenido - anc.tamar.esperado) < 0.01,
        'el sendero de TAMAR aterriza en el ancla anual del REM', JSON.stringify(anc.tamar));
  check(anc.ipc.meses === 12 && Math.abs(anc.ipc.obtenido - anc.ipc.esperado) < 0.01,
        'la inflación acumulada del año reproduce el ancla interanual', JSON.stringify(anc.ipc));
  check(anc.largo >= 60, 'el sendero cubre el horizonte completo', 'meses: ' + anc.largo);
  check(anc.creciente, 'el sendero del dólar es monótono');

  // El método de 5 días tiene que reproducirse exactamente: es el caso
  // degenerado del sendero nuevo, no un camino de código aparte.
  const tam5 = await page.evaluate(() => {
    const b = [...TAMAR_BONDS].filter(x => x.precio != null && x.vcto)
      .sort((a, c) => c.vcto.localeCompare(a.vcto))[0];
    if (!b) return { sinBonos: true };
    const prev = PROJ_FUENTE.tamar;
    PROJ_FUENTE.tamar = '5dias'; proyInvalidar();
    const e = tamarEnrich(b);
    PROJ_FUENTE.tamar = prev; proyInvalidar();
    return { t: b.ticker,
      identico: e.tna === e.tnaProy && e.tir === e.tirProy &&
                e.tem === e.temProy && e.margenTNA === e.margenTNAProy };
  });
  check(tam5.sinBonos || tam5.identico,
        'con fuente 5 días la proyección reproduce el cálculo de siempre', JSON.stringify(tam5));

  // La fuente '1 día': el sendero plano en el último dato, el margen contra su
  // TEM, lo congelado quieto, y el panel valúa con la misma fuente que la fila.
  const tam1 = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const hoy = fmtDate(TODAY);
    const b = [...TAMAR_BONDS].filter(x => x.precio != null && x.vcto && x.vcto > hoy)
      .sort((a, c) => c.vcto.localeCompare(a.vcto))[0];
    if (!b || !TAMAR_INDEX.length) return { sinBonos: true };
    const prev = PROJ_FUENTE.tamar;
    try {
      proySetFuente('tamar', '1dia');
      const ult = [...TAMAR_INDEX].sort((x, y) => x.fecha.localeCompare(y.fecha)).pop();
      const e = tamarEnrich(b), d = e._debug;
      const mensual = Math.pow(Math.pow(1 + (ult.valor + (b.margen || 0)) / 100 * 32 / 365, 365 / 32), 1 / 12) - 1;
      const out = { t: b.ticker, ult: ult.valor,
        plano: tamarSendero().lista.every(p => p.v === ult.valor && p.origen === '1dia'),
        proyF: d.DIAS_TAMAR_PROYECTAR === 0 || Math.abs(d.TAMAR_MARGEN_PROY_F / 100 - mensual) < 1e-12,
        margen: Math.abs(e.margenTNAProy - (e.temProy - tamarTEM(ult.valor)) * 12) < 1e-9,
        selector: [...document.querySelectorAll('[data-proy-sel="tamar"] select')].every(x => x.value === '1dia')
          && proyFuenteLabel('tamar') === '1 día' };
      PROJ_FUENTE.tamar = '5dias'; proyInvalidar();
      const e5 = tamarEnrich(b);
      out.congelado = e5.margenTNA === e.margenTNA && e5.tna === e.tna && e5.vpv === e.vpv;
      proySetFuente('tamar', '1dia');
      switchSection('pesos'); switchTab('tamar'); await espera(300);
      tamarOpenPanel(b.ticker); await espera(100);
      const fila = TAMAR_DATA.find(x => x.ticker === b.ticker);
      const txt = id => (document.getElementById(id) || {}).textContent;
      out.panel = { tir: txt('tp-r-tir'), esperadaTir: fmtPct(fila.tir),
        margen: txt('tp-r-margen-tna'), esperadoMargen: fmtPct(fila.margenTNA), fuente: txt('tp-r-fuente') };
      // Cambiar la fuente con el panel abierto lo repinta
      proySetFuente('tamar', '5dias'); await espera(100);
      out.panel.repinta = txt('tp-r-fuente') === '5 días' && txt('tp-r-tir') === fmtPct(tamarEnrich(b).tir);
      tamarClosePanel();
      return out;
    } finally { proySetFuente('tamar', prev); }
  });
  if (tam1.sinBonos) omitir('la fuente 1 día de TAMAR', 'no hay bonos TAMAR vigentes con precio');
  else {
    check(tam1.plano && tam1.proyF && tam1.margen && tam1.selector && tam1.congelado,
          'TAMAR con fuente 1 día: sendero plano en el último dato, margen contra su TEM, y el snapshot de curvas quieto', JSON.stringify(tam1));
    const p = tam1.panel || {};
    check(p.tir === p.esperadaTir && p.margen === p.esperadoMargen && p.fuente === '1 día' && p.repinta,
          'el panel de TAMAR valúa con la fuente del selector, igual que la fila, y se repinta al cambiarla', JSON.stringify(p));
  }

  // La que protege el histórico: cambiar la fuente NO puede mover los campos
  // que _curvasSnapshotTodayImpl guarda en Supabase.
  const congelado = await page.evaluate(() => {
    const out = { tamar: [], dlk: [], movio: [] };
    const prevT = PROJ_FUENTE.tamar, prevD = PROJ_FUENTE.tcn, prevM = PROJ_FUENTE.dlkModo;
    for (const b of TAMAR_BONDS.filter(x => x.precio != null && x.vcto).slice(0, 6)) {
      PROJ_FUENTE.tamar = '5dias'; proyInvalidar();
      const a = tamarEnrich(b);
      PROJ_FUENTE.tamar = 'rem'; proyInvalidar();
      const c = tamarEnrich(b);
      if (a.margenTNA !== c.margenTNA) out.movio.push('TAMAR ' + b.ticker);
      out.tamar.push(b.ticker);
    }
    for (const b of DLK_BONDS.filter(x => x.precio != null && x.vcto).slice(0, 6)) {
      PROJ_FUENTE.tcn = 'futuros'; PROJ_FUENTE.dlkModo = 'usd'; proyInvalidar();
      const a = dlkEnrich(b);
      PROJ_FUENTE.tcn = 'rem'; PROJ_FUENTE.dlkModo = 'pesos'; proyInvalidar();
      const c = dlkEnrich(b);
      if (a.tna !== c.tna || a.tir !== c.tir) out.movio.push('DLK ' + b.ticker);
      out.dlk.push(b.ticker);
    }
    PROJ_FUENTE.tamar = prevT; PROJ_FUENTE.tcn = prevD; PROJ_FUENTE.dlkModo = prevM;
    proyInvalidar();
    return out;
  });
  check(congelado.movio.length === 0,
        'el selector no mueve los campos que guarda el snapshot de curvas',
        congelado.movio.join(', '));
  check(congelado.tamar.length > 0 && congelado.dlk.length > 0,
        'la prueba anterior corrió sobre bonos reales',
        `TAMAR ${congelado.tamar.length} · DLK ${congelado.dlk.length}`);

  // Bonos fijados: un CER cuyo índice del vencimiento ya se publicó paga pesos
  // conocidos y va con la tasa fija, con la TNA de una LECAP; uno que vence
  // lejos sigue en CER. Con dos letras de prueba, que después se sacan.
  const fij = await page.evaluate(() => {
    const ult = projGetLastCerReal();
    if (!ult) return { sinCer: true };
    const liq = G_LIQ || addHabiles(TODAY, 1);
    // El último hábil cuyo CER de 10 hábiles antes ya está publicado, a más de
    // CURVAS_DIAS_MIN días.
    let vto = addHabiles(parseDate(ult.fecha), 10);
    while (fmtDate(cerGetFechaCer(vto)) > ult.fecha) vto = restarHabiles(vto, 1);
    if (diasAlPago(liq, vto) <= CURVAS_DIAS_MIN + 2) return { sinVentana: true };
    const em = fmtDate(restarHabiles(liq, 200));
    const cerca = { ticker: 'ZZFIJ1', tipo: 'lecer', emision: em, vcto: fmtDate(vto), precio: 100 };
    const lejos = { ticker: 'ZZFIJ2', tipo: 'lecer', emision: em, vcto: fmtDate(addHabiles(liq, 400)), precio: 100 };
    const pago = 100 * cerGetValorCer(vto) / cerGetValorCer(parseDate(em));
    cerca.precio = +(pago / 1.02).toFixed(2); lejos.precio = cerca.precio;
    CER_BONDS.push(cerca, lejos);
    try {
      const f = fijTasas(cerca), dias = diasAlPago(liq, vto);
      const enCER = curvasSnapshotFromMemory('CER').map(r => r.ticker), enTF = curvasSnapshotFromMemory('TF');
      const tf = enTF.find(r => r.ticker === 'ZZFIJ1');
      return {
        tna: f && f.tna, esperada: calcTNA(cerca.precio, pago, dias), lejos: fijTasas(lejos),
        cercaEnCER: enCER.includes('ZZFIJ1'), lejosEnCER: enCER.includes('ZZFIJ2'), tfTir: tf && tf.tir,
        resumenTF: beGetBondsForTipo('tf').some(b => b.ticker === 'ZZFIJ1'), resumenCER: beGetBondsForTipo('cer').some(b => b.ticker === 'ZZFIJ1'),
        marca: /fijado/.test(fijMarca(cerca)) && !fijMarca(lejos),
      };
    } finally {
      CER_BONDS.splice(CER_BONDS.indexOf(cerca), 1);
      CER_BONDS.splice(CER_BONDS.indexOf(lejos), 1);
    }
  });
  if (fij.sinCer || fij.sinVentana) omitir('un CER que ya fijó va con la tasa fija', fij.sinCer ? 'sin índice CER' : 'el CER publicado no alcanza para una letra de prueba');
  else {
    check(fij.tna != null && Math.abs(fij.tna - fij.esperada) < 1e-9 && fij.lejos === null,
          'un CER con el índice del vencimiento publicado paga pesos conocidos: TNA como la de una LECAP; uno lejano no fijó', JSON.stringify(fij));
    check(!fij.cercaEnCER && fij.lejosEnCER && Math.abs(fij.tfTir - fij.tna) < 1e-9 && fij.resumenTF && !fij.resumenCER && fij.marca,
          'el que fijó sale de la curva CER y entra en la de tasa fija, en vivo y en el Resumen, y su tabla lo marca', JSON.stringify(fij));
  }

  // dlkTCProy: coincide con el contrato en su fin de mes e interpola adentro.
  const tcproy = await page.evaluate(() => {
    const guardado = (typeof MAE_FUTUROS !== 'undefined' ? MAE_FUTUROS : []).slice();
    const prev = PROJ_FUENTE.tcn;
    const spot = dlkTCHoy();
    const hoyMes = proyMesHoy();
    MAE_FUTUROS = [];
    for (let k = 0; k < 12; k++) {
      const mes = proyMesAdd(hoyMes, k);
      const [y, m] = mes.split('-').map(Number);
      MAE_FUTUROS.push({ ticker: `DLR${String(m).padStart(2, '0')}${y}`, mes: m, anio: y,
                         precio: +(spot * Math.pow(1.02, k + 1)).toFixed(2), hora: '14:00' });
    }
    PROJ_FUENTE.tcn = 'futuros'; proyInvalidar();
    const c = MAE_FUTUROS[2];
    const mesC = `${c.anio}-${String(c.mes).padStart(2, '0')}`;
    const enFin = dlkTCProy(proyUltDiaMes(mesC));
    const medio = dlkTCProy(`${mesC}-15`);
    const anterior = MAE_FUTUROS[1].precio;
    const cola = dlkSendero().lista[14].origen;
    MAE_FUTUROS = guardado; PROJ_FUENTE.tcn = prev; proyInvalidar();
    return { coincide: Math.abs(enFin - c.precio) < 0.01,
             interpola: medio > anterior && medio < c.precio, cola,
             enFin: +enFin.toFixed(2), contrato: c.precio };
  });
  check(tcproy.coincide, 'el sendero devuelve el precio del contrato en su fin de mes',
        `${tcproy.enFin} vs ${tcproy.contrato}`);
  check(tcproy.interpola, 'interpola dentro del mes entre dos cierres');
  check(tcproy.cola === 'respaldo' || tcproy.cola === 'extrap',
        'pasado el último contrato el sendero sigue con el respaldo', tcproy.cola);

  // Un mes sin precio en el medio: va entre sus vecinos a ritmo diario constante. Antes
  // repetía el último, el dólar quedaba quieto y después saltaba.
  const hueco = await page.evaluate(() => {
    const guardado = (typeof MAE_FUTUROS !== 'undefined' ? MAE_FUTUROS : []).slice();
    const prev = PROJ_FUENTE.tcn, spot = dlkTCHoy(), hoyMes = proyMesHoy();
    const sembrar = salteo => {
      MAE_FUTUROS = [];
      for (let k = 0; k < 12; k++) {
        const [y, m] = proyMesAdd(hoyMes, k).split('-').map(Number);
        // El mes 7 sube más que el resto: si el hueco lo copiara de un lado, se nota.
        MAE_FUTUROS.push({ ticker: `X${k}`, mes: m, anio: y, precio: salteo.includes(k) ? 0 : +(spot * Math.pow(1.02, k + 1) * (k >= 7 ? 1.1 : 1)).toFixed(2), hora: '14:00' });
      }
      PROJ_FUENTE.tcn = 'futuros'; proyInvalidar();
      return dlkSendero().lista.slice(0, 12).map(p => ({ mes: p.mes, v: p.v, origen: p.origen, fin: proyUltDiaMes(p.mes) }));
    };
    const ritmo = (a, b) => Math.log(b.v / a.v) / diasACT(parseDate(a.fin), parseDate(b.fin));
    const l = sembrar([5, 6]), entero = sembrar([]);
    const r = [ritmo(l[4], l[5]), ritmo(l[5], l[6]), ritmo(l[6], l[7])];
    // Falta el primero: arranca en el dólar de hoy, no se queda quieto un mes.
    const p = sembrar([0, 1]);
    MAE_FUTUROS = guardado; PROJ_FUENTE.tcn = prev; proyInvalidar();
    return { origenes: l.map(x => x.origen).join(), parejo: Math.max(...r) - Math.min(...r) < 1e-12 && r[0] > 0,
             contratos: l.every((x, k) => [5, 6].includes(k) || x.v === entero[k].v), sinHueco: entero.every(x => x.origen === 'futuro'),
             primero: p[1].v > spot && p[1].v < p[2].v && p[1].origen === 'interp', r };
  });
  check(hueco.parejo && hueco.contratos && hueco.sinHueco && hueco.primero && /futuro,interp,interp,futuro/.test(hueco.origenes),
        'un mes sin futuro va en línea recta entre sus vecinos, sin tocar los que tienen precio', JSON.stringify(hueco));

  // Un dollar linked paga al A3500 de 3 hábiles antes: el publicado si ya salió, y si no
  // el proyectado a ese día. Con el del día del pago, la TIR en pesos de los cortos daba
  // varios puntos de más.
  const dlkFija = await page.evaluate(() => {
    const out = { n: 0, mal: [], resumen: [], escalon: 0 };
    const liq = G_LIQ || addHabiles(TODAY, 1), ult = DLK_INDEX.length ? DLK_INDEX[DLK_INDEX.length - 1] : null, ov = dlkTCOverride;
    const atras = (f, n) => { const d = parseDate(f); while (n) { d.setDate(d.getDate() - 1); if (esHabil(d)) n--; } return fmtDate(d); };
    const tir = (P, monto, vcto) => (Math.pow(monto / P, 365 / diasAlPago(liq, parseDate(vcto))) - 1) * 100;
    for (const b of DLK_BONDS.filter(x => x.precio > 0 && x.vcto > fmtDate(liq))) {
      if (dlkBuildFF(b, liq).ff.length !== 1) continue;
      const f = atras(b.vcto, 3), pub = DLK_INDEX.find(x => x.fecha === f), tc = pub ? pub.valor : dlkTCProy(f), e = dlkEnrich(b);
      out.n++; if (tc !== dlkTCProy(b.vcto)) out.escalon++;
      if (Math.abs(e.tirPesos - tir(b.precio, 100 * tc, b.vcto)) > 1e-4) out.mal.push([b.ticker, e.tirPesos, tir(b.precio, 100 * tc, b.vcto)]);
      const r = beCPEnrich({ ticker: b.ticker, tipo: 'dlk' });
      if (!r || r.fixing !== f.split('-').reverse().join('/')) out.resumen.push([b.ticker, r && r.fixing, f]);
    }
    // Uno que ya fijó: paga el A3500 publicado aunque el dólar de hoy sea otro.
    if (ult) {
      const vcto = fmtDate(addHabiles(parseDate(ult.fecha), 3)), P = 100 * ult.valor * 0.99;
      try {
        dlkTCOverride = ult.valor * 1.05; proyInvalidar();
        const e = dlkEnrich({ ticker: 'ZZDLK', emision: '2026-01-02', vcto, cupon: 0, freqCuponMeses: 0, amortTipo: 'bullet', precio: P });
        out.fijo = vcto > fmtDate(liq) ? Math.abs(e.tirPesos - tir(P, 100 * ult.valor, vcto)) < 1e-4 : null;
      } finally { dlkTCOverride = ov; proyInvalidar(); }
    }
    // La rama dólar de un dual, en la solapa Dual y en Escenarios.
    const t = TAMAR_BONDS.find(x => dualTipo(x) === 'dlk' && x.vcto > fmtDate(liq));
    if (t) {
      const r = dualCalcular(t), f = atras(t.vcto, 3), tc = (DLK_INDEX.find(x => x.fecha === f) || {}).valor || dlkTCProy(f);
      out.dual = Math.abs(r.ramaA - 100 * tc) < 1e-6 && r.dlk.fecha === f && Math.abs(escDualA({ b: t }) - r.ramaA) < 1e-6;
    }
    return out;
  });
  if (!dlkFija.n) omitir('la TIR en pesos de los dollar linked', 'sin DLK con precio');
  else check(!dlkFija.mal.length && dlkFija.escalon > 0, `la TIR en pesos de los ${dlkFija.n} dollar linked usa el A3500 de 3 hábiles antes del pago`, JSON.stringify(dlkFija));
  if (dlkFija.n) check(!dlkFija.resumen.length, 'el Resumen muestra esa misma fecha de fixing, también en los que vencen a mitad de mes', JSON.stringify(dlkFija.resumen));
  if (dlkFija.fijo == null) omitir('un dollar linked que ya fijó', 'el A3500 publicado no alcanza para uno de prueba');
  else check(dlkFija.fijo, 'un dollar linked que ya fijó paga el A3500 publicado, no el dólar de hoy', JSON.stringify(dlkFija));
  if (dlkFija.dual != null) check(dlkFija.dual, 'la rama dólar de un dual usa el mismo A3500, en Dual y en Escenarios', JSON.stringify(dlkFija));

  // Las ONs y provincias dollar linked fijan con la regla de su suplemento (DL_FIJACION).
  // Cada caso es un pago real: la regla da el tipo de cambio que publicó el emisor en su
  // aviso, con los feriados del medio (el 12/10 y el 7 y 8 de diciembre de 2026). Los pagos
  // del 11/11/2026 no sirven: el 6, el 9 y el 10 de noviembre no hubo A3500 y el calendario
  // de acá los tiene como hábiles.
  const dlFij = await page.evaluate(() => {
    const casos = [
      ['PNJCO', '2026-08-07', 1495.4023],    // PAE 18: promedio de 3, hasta 2 hábiles antes
      ['VSCKO', '2026-12-03', 1609.5303],    // Vista XIX: ídem
      ['CP27O', '2026-12-09', 1615.100433],  // CGC 27: promedio de 3, hasta 3 hábiles antes
      ['PQCQO', '2026-10-16', 1520.0873],    // PCR Q: promedio de 3, hasta 6 hábiles antes
      ['MSSDO', '2026-11-16', 1547.9128],    // MSU XII: el de 3 hábiles antes
      ['PU2N0', '2026-11-18', 1547.9128],    // Chubut TIDECH 2025: el de 5 hábiles antes
    ];
    const ult = DLK_INDEX.length ? DLK_INDEX[DLK_INDEX.length - 1].fecha : '';
    return {
      ult, mal: casos.map(([t, f, v]) => [t, f, v, dlkTCFijacion(f, dlkFijacion(t))]).filter(x => !(Math.abs(x[3] - x[2]) < 6e-4)),
      reglas: Object.values(DL_FIJACION).every(r => r[0] >= 1 && r[0] <= 8 && [1, 3].includes(r[1]) && r[2]),
      fechas: dlkFechasFijacion('2026-12-09', [2, 3]).join(), sup: dlkFijacion('ZZZZO').join(),
    };
  });
  if (dlFij.ult < '2026-12-07') omitir('la regla de fijación de las ONs dollar linked', 'el A3500 publicado no llega a diciembre de 2026');
  else check(!dlFij.mal.length && dlFij.reglas && dlFij.fechas === '2026-12-03,2026-12-02,2026-12-01' && dlFij.sup === '3,3',
             'las ONs y provincias dollar linked fijan el dólar con la regla de su suplemento: da el tipo de cambio de seis avisos de pago', JSON.stringify(dlFij));

  // El DICP paga el 30/6 y el 31/12. Sumarle seis meses al 30/6 daba el 30/12.
  const finMes = await page.evaluate(() => {
    const f = (...a) => cerCouponDates(...a).map(fmtDate), dia = l => [...new Set(l.map(x => x.slice(5)))].sort().join();
    const r = CER_BONDS.find(b => b.ticker === 'DICP'), ds = cerCouponDates(r.emision, r.vcto, 6, r.primerCupon), am = cerBuildAmortTable(r, ds, 6);
    const liq = G_LIQ || addHabiles(TODAY, 1), fl = cerBuildFlujos(r, r.precio || 50000, 600).slice(1), quedan = ds.filter(d => d > liq);
    return {
      dicp: dia(ds.map(fmtDate)), n: ds.length, cuotas: am.length, calzan: am.every(a => ds.some(d => fmtDate(d) === a.fecha)),
      flujos: fl.length === quedan.length && fl.every((x, i) => fmtDate(x.fecha) === fmtDate(siguienteHabil(quedan[i])) && x.monto > 0), ult: fl.length ? fmtDate(fl[fl.length - 1].fecha) : null,
      medianoche: ds.every(d => d.getHours() === 0),
      par: dia(f('2003-12-31', '2038-12-31', 6, '2004-09-30')), tx: dia(f('2020-09-04', '2031-11-30', 6, '2021-05-30')), nueve: dia(f('2020-09-04', '2028-11-09', 6, '2021-05-09')),
      atras31: dia(f('2024-12-31', '2028-12-31', 6)), atras30: dia(f('2024-11-30', '2028-11-30', 6)), trim: f('2025-11-30', '2026-11-30', 3).join(),
    };
  });
  check(finMes.dicp === '06-30,12-31' && finMes.n === 60 && finMes.cuotas === 20 && finMes.calzan && finMes.flujos && finMes.medianoche,
        'el DICP paga el 30/6 y el 31/12, con cada cuota de capital en la fecha de su cupón', JSON.stringify(finMes));
  check(finMes.par === '03-31,09-30,12-31' && finMes.tx === '05-30,11-30' && finMes.nueve === '05-09,11-09' && finMes.atras31 === '06-30,12-31'
        && finMes.atras30 === '05-30,11-30' && finMes.trim === '2026-02-28,2026-05-30,2026-08-30,2026-11-30',
        'los demás cupones quedan en su día, y ninguno se pasa al mes siguiente', JSON.stringify(finMes));

  // Sin contratos —rueda cerrada— el dólar no puede quedar plano.
  const sinRueda = await page.evaluate(() => {
    const guardado = (typeof MAE_FUTUROS !== 'undefined' ? MAE_FUTUROS : []).slice();
    const prev = PROJ_FUENTE.tcn;
    MAE_FUTUROS = [];
    PROJ_FUENTE.tcn = 'futuros'; proyInvalidar();
    const l = dlkSendero().lista;
    const spot = dlkTCHoy();
    MAE_FUTUROS = guardado; PROJ_FUENTE.tcn = prev; proyInvalidar();
    return { origen: l[3].origen, sube: l[11].v > spot * 1.02 };
  });
  check(sinRueda.sube && sinRueda.origen === 'respaldo',
        'sin contratos del MAE el sendero cae al REM, no a un dólar plano',
        JSON.stringify(sinRueda));

  // El Resumen: la columna proyectada de DLK, que antes salía vacía.
  const resumenProy = await page.evaluate(() => {
    const db = DLK_BONDS.find(b => b.precio != null && b.vcto);
    const d = db ? beCPEnrich({ ticker: db.ticker, tipo: 'dlk' }) : null;
    const sels = [...document.querySelectorAll('[data-proy-sel="tamar"] select')];
    return {
      selectores: sels.length,
      sincronizados: sels.every(s => s.value === PROJ_FUENTE.tamar),
      dlkLlena: !!(d && d.tir != null && d.tna != null && d.tirReal != null),
      dlkPesosMayor: !!(d && d.tir > d.tirReal),
      modos: document.querySelectorAll('[data-dlk-modo] select').length,
    };
  });
  check(resumenProy.selectores >= 3, 'el selector de TAMAR está en los tres lugares',
        'encontrados: ' + resumenProy.selectores);
  check(resumenProy.sincronizados, 'los selectores de TAMAR están sincronizados');
  check(resumenProy.dlkLlena, 'en el Resumen los DLK ya no tienen la columna proyectada vacía');

  // La TNA de TAMAR capitaliza mensual (12 × TEM), como la de CER: la simple
  // en un bono de años da casi el doble de la TIR. El panel dice lo mismo.
  const tnaTamar = await page.evaluate(() => {
    const out = { n: 0, errores: [], largo: null, panel: null };
    for (const b of TAMAR_BONDS.filter(x => x.precio != null && x.vcto)) {
      const e = tamarEnrich(b);
      if (isNaN(e.tir) || !(e.dias > 0)) continue;
      out.n++;
      const esperada = 12 * (Math.pow(1 + e.tir / 100, 1 / 12) - 1) * 100;
      if (Math.abs(e.tna - esperada) > 1e-9 || Math.abs(e.tna - 12 * e.tem) > 1e-9)
        out.errores.push(`${b.ticker}: ${e.tna} vs ${esperada}`);
      if (e.dias > 365 && (!out.largo || e.dias > out.largo.dias))
        out.largo = { ticker: b.ticker, dias: e.dias, tna: e.tna, tir: e.tir, tnaVista: tamarVista(e).tna };
    }
    if (out.largo) {
      tamarOpenPanel(out.largo.ticker);
      const txt = (document.getElementById('tp-r-tna') || {}).textContent || '';
      const esperado = fmtPct(out.largo.tnaVista);
      out.panel = { txt, esperado };
      tamarClosePanel();
    }
    return out;
  });
  if (!tnaTamar.n) {
    omitir('la TNA de TAMAR es 12 × TEM', 'no hay bonos TAMAR con precio');
  } else {
    check(tnaTamar.errores.length === 0, 'la TNA de TAMAR es 12 × TEM, igual que en CER',
          tnaTamar.errores.slice(0, 3).join(' · '));
    if (tnaTamar.largo) {
      check(tnaTamar.largo.tna < tnaTamar.largo.tir,
            'arriba de un año la TNA de TAMAR queda debajo de la TIR',
            JSON.stringify(tnaTamar.largo));
      check(tnaTamar.panel && tnaTamar.panel.txt === tnaTamar.panel.esperado,
            'el panel de la calculadora TAMAR muestra la misma TNA que la tabla',
            JSON.stringify(tnaTamar.panel));
    }
  }

  // La fuente de inflación se elige también desde la solapa CER y el Resumen, y
  // cambiarla ahí mueve la TIR c/proy de la tabla.
  const inflaSel = await page.evaluate(async () => {
    const prev = PROJ_FUENTE.infla;
    const otro = prev === 'rem' ? 'manual' : 'rem';
    const mapa = f => { const g = PROJ_FUENTE.infla; PROJ_FUENTE.infla = f; const m = JSON.stringify([...inflaFuenteMapa()]); PROJ_FUENTE.infla = g; return m; };
    const iguales = mapa(prev) === mapa(otro);
    switchSection('pesos'); switchTab('cer');
    await new Promise(r => setTimeout(r, 300));
    const liq = G_LIQ || addHabiles(TODAY, 1);
    const b = CER_BONDS.find(x => x.precio != null && x.vcto && diasACT(liq, parseDate(x.vcto)) > 90);
    const tirDe = () => { const e = b && (CER_DATA || []).find(r => r.ticker === b.ticker); return e ? e.tirProy : null; };
    const antes = tirDe();
    const sel = document.querySelector('#cer-left-pane [data-proy-sel="infla"] select');
    if (sel) { sel.value = otro; sel.dispatchEvent(new Event('change')); }
    const despues = tirDe();
    const sincronizados = [...document.querySelectorAll('[data-proy-sel="infla"] select')].every(s => s.value === otro);
    proySetFuente('infla', prev);
    const vuelta = tirDe();
    return {
      selectores: document.querySelectorAll('[data-proy-sel="infla"] select').length,
      enCer: !!sel, enResumen: !!document.querySelector('#be-col2 [data-proy-sel="infla"] select'),
      ticker: b && b.ticker, antes, despues, vuelta, sincronizados, iguales,
    };
  });
  check(inflaSel.enCer && inflaSel.enResumen && inflaSel.selectores >= 3,
        'el selector de inflación está en Proyecciones, en la solapa CER y en el Resumen',
        JSON.stringify({ n: inflaSel.selectores, cer: inflaSel.enCer, resumen: inflaSel.enResumen }));
  check(inflaSel.sincronizados, 'los selectores de inflación están sincronizados');
  if (inflaSel.iguales || inflaSel.antes == null) {
    omitir('cambiar la inflación desde la solapa CER mueve la TIR c/proy',
           inflaSel.iguales ? 'el sendero manual es igual al REM' : 'no hay un CER con precio');
  } else {
    check(Math.abs(inflaSel.despues - inflaSel.antes) > 1e-6 && Math.abs(inflaSel.vuelta - inflaSel.antes) < 1e-9,
          'cambiar la inflación desde la solapa CER mueve la TIR c/proy, y volver la deja igual',
          `${inflaSel.ticker}: ${inflaSel.antes} → ${inflaSel.despues} → ${inflaSel.vuelta}`);
  }
  check(resumenProy.dlkPesosMayor, 'la tasa en pesos de un DLK supera a la de dólares');
  check(resumenProy.modos >= 1, 'la solapa DLK tiene el selector dólares/pesos');

  // Las sub-solapas de Proyecciones.
  const subs = await page.evaluate(async () => {
    switchSection('pesos'); switchTab('proyecciones');
    await new Promise(r => setTimeout(r, 600));
    const out = {};
    for (const s of ['tamar', 'tcn', 'infla']) {
      proySubtabGo(s);
      await new Promise(r => setTimeout(r, 500));
      const pane = document.getElementById('proy-pane-' + s);
      out[s] = {
        visible: pane && pane.style.display !== 'none',
        filas: s === 'infla' ? document.querySelectorAll('#proj-tbody tr').length
                             : document.querySelectorAll(`#proy-${s}-tbody tr`).length,
      };
    }
    return out;
  });
  for (const s of ['tamar', 'tcn', 'infla']) {
    check(subs[s].visible && subs[s].filas > 0,
          `la sub-solapa ${s} de Proyecciones se dibuja`, JSON.stringify(subs[s]));
  }

  // Meses ya cerrados: el valor tiene que ser el dato real, no una proyección.
  const cerrados = await page.evaluate(() => {
    const h = proyHistoriaLista('tamar');
    const hd = proyHistoriaLista('tcn');
    if (!h.length || !hd.length) return { vacio: true, tamar: h.length, tcn: hd.length };
    const u = h[h.length - 1];
    const ruedas = TAMAR_INDEX.filter(t => t.fecha.substring(0, 7) === u.mes);
    const prom = ruedas.reduce((s, t) => s + t.valor, 0) / ruedas.length;
    const ud = hd[hd.length - 1];
    const fixes = DLK_INDEX.filter(t => t.fecha.substring(0, 7) === ud.mes)
      .sort((a, b) => a.fecha.localeCompare(b.fecha));
    return {
      tamarEsPromedio: Math.abs(u.v - prom) < 1e-9, ruedas: ruedas.length, mes: u.mes,
      tcnEsUltimoFix: Math.abs(ud.v - fixes[fixes.length - 1].valor) < 1e-9,
      todosReales: h.every(p => p.origen === 'real') && hd.every(p => p.origen === 'real'),
      anteriores: h.every(p => p.mes < proyMesHoy()),
    };
  });
  check(!cerrados.vacio && cerrados.tamarEsPromedio,
        'un mes cerrado de TAMAR es el promedio de sus ruedas',
        JSON.stringify(cerrados));
  check(!cerrados.vacio && cerrados.tcnEsUltimoFix,
        'un mes cerrado del dólar es el último fix del mes');
  check(!cerrados.vacio && cerrados.todosReales && cerrados.anteriores,
        'el tramo realizado va marcado y queda antes del mes en curso');

  // Rango por defecto: 12 meses, 4 de datos y 8 de proyección.
  const rango = await page.evaluate(async () => {
    const out = {};
    for (const s of ['tamar', 'tcn']) {
      proySubtabGo(s);
      await new Promise(r => setTimeout(r, 500));
      proyRangoDefault(s);
      await new Promise(r => setTimeout(r, 400));
      const v = proyVentana(s);
      const ch = s === 'tamar' ? projTamarChart : projTcnChart;
      // Los dos van por fecha: se comparan los extremos del eje con los de la
      // ventana elegida.
      let dibuja = false;
      if (ch) {
        const x = ch.options.scales.x;
        dibuja = x.min === parseDate(v[0].mes + '-01').getTime() &&
                 x.max === parseDate(proyUltDiaMes(v[v.length - 1].mes)).getTime();
      }
      out[s] = {
        total: v.length,
        reales: v.filter(p => p.origen === 'real').length,
        dibuja,
        selectores: !!document.getElementById(`proy-${s}-desde`) &&
                    !!document.getElementById(`proy-${s}-hasta`),
      };
    }
    return out;
  });
  for (const s of ['tamar', 'tcn']) {
    check(rango[s].selectores, `${s}: hay selectores de mes inicial y final`);
    check(rango[s].total === 12 && rango[s].reales === 4,
          `${s}: por defecto 12 meses, 4 de datos y 8 de proyección`, JSON.stringify(rango[s]));
    check(rango[s].dibuja, `${s}: el gráfico dibuja la ventana elegida`,
          JSON.stringify(rango[s]));
  }

  // TAMAR real: ida y vuelta exacta, y entra al gráfico.
  const real = await page.evaluate(async () => {
    proySubtabGo('tamar');
    await new Promise(r => setTimeout(r, 500));
    const mes = proyMesHoy();
    // El deflactor es la inflación DE ESE MES anualizada, no la de los últimos
    // doce. Se compara contra el sendero crudo para que no haya dos fórmulas.
    const teaI = proyInflTEA(mes);
    const fila = projCalcAcum().find(r => r.mes === mes);
    const teaEsperada = fila ? (Math.pow(1 + fila.inflaEfectiva / 100, 12) - 1) * 100 : null;
    // Y si la TEA de la TAMAR iguala a la de la inflación del mes, la real es 0.
    const tnaNeutra = tamarRealAtna(mes, 0);
    const teaNeutra = tnaNeutra != null ? tamarTEAde(tnaNeutra) : null;
    const errores = [];
    for (const tna of [12, 24.01, 35, 55, 80]) {
      const r = tamarRealDe(mes, tna);
      if (r == null) { errores.push(`sin real para ${tna}`); continue; }
      const vuelta = tamarRealAtna(mes, r);
      if (vuelta == null || Math.abs(vuelta - tna) > 1e-6) errores.push(`${tna} → ${vuelta}`);
    }
    // Una TNA igual a la inflación de 12 meses en efectiva anual da real ≈ 0
    const antes = projTamarChart ? projTamarChart.data.datasets.length : 0;
    document.getElementById('proy-tamar-cb-real').checked = true;
    proyRenderChart('tamar');
    await new Promise(r => setTimeout(r, 400));
    const ds = projTamarChart.data.datasets;
    const linea = ds.find(d => /real/i.test(d.label));
    const esc = projTamarChart.options.scales;
    // Las dos tasas van sobre la misma regla, con el cero a la vista.
    const mismoEje = ds.every(d => d.yAxisID === 'y') && !esc.yReal;
    const conReal = { min: esc.y.min,
      valores: ds.flatMap(d => d.data).map(p => p && p.y).filter(v => v != null) };
    document.getElementById('proy-tamar-cb-real').checked = false;
    proyRenderChart('tamar');
    const soloTNA = projTamarChart.options.scales.y.min;
    return { teaI, teaEsperada, teaNeutra, errores, antes, despues: ds.length,
             tieneLinea: !!linea, mismoEje,
             minConReal: conReal.min, minValor: Math.min(...conReal.valores),
             minSoloTNA: soloTNA,
             conDatos: linea ? linea.data.filter(v => v != null).length : 0 };
  });
  check(real.teaI != null, 'hay inflación proyectada para el mes en curso', String(real.teaI));
  check(real.teaEsperada != null && Math.abs(real.teaI - real.teaEsperada) < 1e-9,
        'el deflactor es la inflación del mes anualizada',
        `${real.teaI} vs ${real.teaEsperada}`);
  check(real.teaNeutra != null && Math.abs(real.teaNeutra - real.teaI) < 1e-6,
        'TAMAR real cero es TEA de TAMAR igual a TEA de inflación',
        `${real.teaNeutra} vs ${real.teaI}`);
  check(real.errores.length === 0, 'la TAMAR real y la TNA son inversas exactas',
        real.errores.join(' | '));
  check(real.tieneLinea && real.despues === real.antes + 1 && real.conDatos > 0,
        'la TAMAR real se puede sumar al gráfico', JSON.stringify(real));
  check(real.mismoEje, 'nominal y real comparten la misma regla');
  check(real.minSoloTNA === 0,
        'el gráfico de TAMAR arranca en cero', `min: ${real.minSoloTNA}`);
  check(real.minConReal <= 0 && real.minConReal <= real.minValor,
        'con tasa real negativa el eje baja de cero sin recortar la serie',
        `min eje ${real.minConReal} · mínimo de la serie ${real.minValor}`);

  // Escribir la tasa real despeja la TNA y queda guardada como TNA.
  const inverso = await page.evaluate(async () => {
    const prev = JSON.parse(JSON.stringify(PROJ_TAMAR));
    const mes = proyMesAdd(proyMesHoy(), 3);
    proySetTamarReal(mes, '5');
    await new Promise(r => setTimeout(r, 400));
    const g = PROJ_TAMAR.find(o => o.mes === mes);
    const leido = g ? tamarRealDe(mes, g.v) : null;
    const p = tamarSendero().mapa.get(mes);
    PROJ_TAMAR = prev; proySaveLs(); proyInvalidar();
    return { guardadaTNA: g ? +g.v.toFixed(4) : null,
             vuelve: leido != null ? +leido.toFixed(4) : null,
             esManual: p ? p.origen === 'manual' : false };
  });
  check(inverso.guardadaTNA != null && Math.abs(inverso.vuelve - 5) < 1e-3,
        'escribir la tasa real despeja la TNA que la produce', JSON.stringify(inverso));
  check(inverso.esManual, 'la TNA despejada entra al sendero como override manual');

  // Las fuentes tienen que convivir. Antes el sendero manual se aplicaba pasara
  // lo que pasara, así que en cuanto tocabas una celda el selector dejaba de
  // tener efecto y no había forma de volver al REM sin borrar tu escenario.
  // Y en inflación el selector directamente no lo leía nadie.
  const fuentes = await page.evaluate(async () => {
    const espera = () => new Promise(r => setTimeout(r, 250));
    const bk = { infla: PROJ_FUENTE.infla, tamar: PROJ_FUENTE.tamar,
                 man: JSON.parse(JSON.stringify(PROJ_INFLA_MANUAL)),
                 tam: JSON.parse(JSON.stringify(PROJ_TAMAR)) };
    const mes = proyMesAdd(proyMesHoy(), 4), sig = proyMesAdd(mes, 1);
    const infla = m => (PROJ_INFLACION.find(r => r.mes === m) || {}).infla;
    try {
      proySubtabGo('infla');
      PROJ_FUENTE.infla = 'manual';
      inflaSetManual(mes, 9.99); projRecalc(); await espera();
      const manual1 = infla(mes);
      proySetFuente('infla', 'rem'); await espera();
      const rem = infla(mes), remSig = infla(sig);
      proySetFuente('infla', 'manual'); await espera();
      const manual2 = infla(mes);
      // Editar con el REM activo bifurca: copia el REM al almacén manual y el
      // cambio se aplica ahí, así que el resto de los meses sigue siendo el REM.
      proySetFuente('infla', 'rem'); await espera();
      projSetInfla(mes, '7.77'); await espera();
      const fork = { fuente: PROJ_FUENTE.infla, valor: infla(mes), sig: infla(sig) };
      proySetFuente('infla', 'rem'); await espera();
      const remIntacto = infla(mes);
      // TAMAR: el sendero manual no puede ganarle a la fuente elegida.
      PROJ_TAMAR = [{ mes, v: 44.4 }]; PROJ_FUENTE.tamar = 'manual';
      proySaveLs(); proyInvalidar(); await espera();
      const tManual = tamarSendero().mapa.get(mes).v;
      proySetFuente('tamar', '5dias'); await espera();
      const t5 = tamarSendero().mapa.get(mes).v;
      proySetFuente('tamar', 'manual'); await espera();
      return { manual1, rem, remSig, manual2, fork, remIntacto,
               tManual, t5, prom5: +tamarProm5().toFixed(4),
               tVuelve: tamarSendero().mapa.get(mes).v, mes };
    } finally {
      PROJ_INFLA_MANUAL = bk.man; PROJ_TAMAR = bk.tam;
      PROJ_FUENTE.infla = bk.infla; PROJ_FUENTE.tamar = bk.tamar;
      proySaveLs(); proyInvalidar(); projRecalc();
    }
  });
  check(fuentes.rem != null, 'la fuente REM llena el sendero de inflación', String(fuentes.rem));
  check(fuentes.manual1 === 9.99 && fuentes.manual2 === 9.99 && fuentes.rem !== 9.99,
        'el selector de inflación cambia el sendero y vuelve', JSON.stringify(fuentes));
  check(fuentes.fork.fuente === 'manual' && fuentes.fork.valor === 7.77
        && fuentes.fork.sig === fuentes.remSig,
        'editar con el REM activo bifurca y conserva el resto del REM',
        JSON.stringify(fuentes.fork));
  check(fuentes.remIntacto === fuentes.rem, 'el REM queda intacto después de editar',
        `${fuentes.remIntacto} vs ${fuentes.rem}`);
  check(fuentes.tManual === 44.4 && fuentes.t5 === fuentes.prom5 && fuentes.tVuelve === 44.4,
        'el sendero manual de TAMAR sólo se aplica con la fuente manual',
        JSON.stringify(fuentes));

  // Pasado y proyección tienen que distinguirse solos en el gráfico. El escalón
  // mensual es una sola serie que cruza el corte, así que el punteado se decide
  // por tramo: el de un mes cerrado va entero, el de un mes proyectado no.
  const corte = await page.evaluate(async () => {
    proySubtabGo('tamar');
    await new Promise(r => setTimeout(r, 500));
    const ch = projTamarChart;
    const prom = ch.data.datasets.find(d => /promedio/i.test(d.label));
    const iProy = prom ? prom.data.findIndex(p => p.proy) : -1;
    const seg = prom && prom.segment && typeof prom.segment.borderDash === 'function';
    return {
      plugin: (ch.config.plugins || []).some(p => p.id === 'proyFuturo'),
      hayEscalon: !!prom && prom.stepped === 'after',
      punteaFuturo: !!seg && !!prom.segment.borderDash({ p0DataIndex: iProy }),
      punteaPasado: !!seg && !!prom.segment.borderDash({ p0DataIndex: Math.max(0, iProy - 1) }),
      iProy,
    };
  });
  check(corte.plugin, 'el gráfico sombrea el tramo proyectado');
  check(corte.hayEscalon, 'el promedio mensual se dibuja como escalón por mes');
  check(corte.punteaFuturo && !corte.punteaPasado,
        'el escalón va punteado desde el primer mes proyectado', JSON.stringify(corte));

  // El detalle diario y el promedio del mes son dos cosas distintas y las dos
  // tienen que estar. El nivel del escalón de un mes cerrado es tamarPromMes de
  // ese mes: si se separan, el gráfico dejó de decir contra qué se compara.
  const dia = await page.evaluate(async () => {
    proySubtabGo('tamar');
    await new Promise(r => setTimeout(r, 400));
    const ch = projTamarChart;
    const diaria = ch.data.datasets.find(d => /diaria/i.test(d.label));
    const prom = ch.data.datasets.find(d => /promedio/i.test(d.label));
    const lista = proyVentana('tamar');
    const cerrado = lista.find(p => p.origen === 'real' && p.v != null);
    const punto = cerrado && prom ? prom.data.find(p => p.mes === cerrado.mes) : null;
    const hoyTs = parseDate(fmtDate(TODAY)).getTime();
    return {
      ruedas: diaria ? diaria.data.length : 0,
      meses: lista.length,
      noPasaHoy: diaria ? diaria.data.every(p => p.x <= hoyTs) : null,
      nivel: punto ? +punto.y.toFixed(4) : null,
      promedio: cerrado ? +tamarPromMes(cerrado.mes).toFixed(4) : null,
    };
  });
  if (!dia.ruedas) {
    omitir('detalle diario de la TAMAR', 'el índice TAMAR no cargó ahora');
  } else {
    check(dia.ruedas > dia.meses, 'el gráfico muestra la TAMAR rueda por rueda',
          `${dia.ruedas} ruedas en ${dia.meses} meses`);
    check(dia.noPasaHoy === true, 'la serie diaria no se mete en el futuro');
    check(dia.nivel != null && dia.nivel === dia.promedio,
          'el escalón de un mes cerrado es su promedio', `${dia.nivel} vs ${dia.promedio}`);
  }

  // Tablas: años enteros con corte anual.
  const anios = await page.evaluate(async () => {
    const out = {};
    for (const s of ['tamar', 'tcn']) {
      proySubtabGo(s);
      await new Promise(r => setTimeout(r, 500));
      const v = proyVentana(s), t = proyVentanaTabla(s);
      const filas = [...document.querySelectorAll(`#proy-${s}-tbody tr`)];
      const cortes = filas.filter(tr => tr.querySelectorAll('td').length === 1);
      out[s] = {
        anioIni: v[0].mes.substring(0, 4), anioFin: v[v.length - 1].mes.substring(0, 4),
        mesesTabla: t.length, arranca: t[0].mes, termina: t[t.length - 1].mes,
        cortes: cortes.length, conResumen: cortes.every(tr => /%|sin datos/.test(tr.textContent)),
      };
    }
    return out;
  });
  for (const s of ['tamar', 'tcn']) {
    const a = anios[s];
    const esperado = (+a.anioFin - +a.anioIni + 1) * 12;
    check(a.arranca === a.anioIni + '-01' && a.termina === a.anioFin + '-12' && a.mesesTabla === esperado,
          `${s}: la tabla muestra años enteros`, JSON.stringify(a));
    check(a.cortes === +a.anioFin - +a.anioIni + 1 && a.conResumen,
          `${s}: un corte por año, con su resumen`, JSON.stringify(a));
  }

  // El gráfico del dólar: diario en el pasado, mensual hacia adelante.
  const tcnChart = await page.evaluate(async () => {
    proySubtabGo('tcn');
    await new Promise(r => setTimeout(r, 700));
    const ch = projTcnChart;
    const diario = ch.data.datasets.find(d => /diario/.test(d.label));
    const proy = ch.data.datasets.find(d => /proyectado/.test(d.label));
    // parseDate y new Date('YYYY-MM-DD') no dan lo mismo: el segundo interpreta
    // UTC. Hay que comparar con el mismo parser que usa el gráfico.
    const hoy = parseDate(fmtDate(TODAY)).getTime();
    return {
      xTipo: ch.options.scales.x.type,
      diarios: diario ? diario.data.length : 0,
      proyectados: proy ? proy.data.length : 0,
      diarioTodoPasado: diario ? diario.data.every(p => p.x <= hoy) : false,
      proyTodoFuturo: proy ? proy.data.slice(1).every(p => p.x > hoy) : false,
      seEnganchan: !!(diario && proy) &&
        Math.abs(diario.data[diario.data.length - 1].y - proy.data[0].y) < 1e-6,
      tablaMensual: document.querySelectorAll('#proy-tcn-tbody tr').length,
    };
  });
  check(tcnChart.xTipo === 'linear',
        'el gráfico del dólar usa eje de fechas, no de meses', tcnChart.xTipo);
  check(tcnChart.diarios > 30 && tcnChart.diarioTodoPasado,
        'el pasado del dólar son los fixes diarios', JSON.stringify(tcnChart));
  check(tcnChart.proyectados > 1 && tcnChart.proyTodoFuturo,
        'hacia adelante va un punto por cierre de mes');
  check(tcnChart.seEnganchan, 'la proyección arranca pegada al último dato');

  // Bandas cambiarias: serie del BCRA y proyección con la regla del régimen.
  const bandas = await page.evaluate(async () => {
    const ok = await bandaFetchIndex(false);
    if (!ok || !BANDA_INDEX.length) return { falla: true };
    const u = BANDA_INDEX[BANDA_INDEX.length - 1];
    const p = bandaProyectar(proyUltDiaMes(proyMesAdd(proyMesHoy(), 8)));
    const m1 = proyMesAdd(u.fecha.substring(0, 7), 1);
    const delMes = p.filter(r => r.fecha.substring(0, 7) === m1);
    let ritmo = null;
    if (delMes.length > 20) {
      // La banda sube el ritmo del mes repartido en los días de ese mes: del 1
      // al último hay un día menos, así que se lleva al mes entero con sus días.
      // Con 30 fijos daba bien en noviembre y mal en diciembre.
      const a = delMes[0], b = delMes[delMes.length - 1];
      const dias = (new Date(b.fecha) - new Date(a.fecha)) / 86400000;
      const [y, m] = m1.split('-').map(Number);
      ritmo = ((b.sup / a.sup) ** (new Date(y, m, 0).getDate() / dias) - 1) * 100;
    }
    const infl = new Map(projCalcAcum().map(r => [r.mes, r.inflaEfectiva]));
    const esperada = infl.get(proyMesAdd(m1, -2));
    document.getElementById('proy-tcn-cb-bandas').checked = true;
    await proyBandasToggle();
    const lineas = projTcnChart.data.datasets.filter(d => /Banda/.test(d.label));
    document.getElementById('proy-tcn-cb-bandas').checked = false;
    proyRenderChart('tcn');
    return {
      puntos: BANDA_INDEX.length, hasta: u.fecha,
      pisoDebajo: u.inf < u.sup, spotDentro: dlkTCHoy() > u.inf && dlkTCHoy() < u.sup,
      ritmo, esperada, lineas: lineas.length,
      // el techo sube y el piso baja al mismo ritmo
      techoSube: p.length > 1 && p[p.length - 1].sup > p[0].sup,
      pisoBaja: p.length > 1 && p[p.length - 1].inf < p[0].inf,
    };
  });
  check(!bandas.falla && bandas.puntos > 300,
        'se baja la serie de bandas del BCRA', JSON.stringify(bandas));
  check(!bandas.falla && bandas.pisoDebajo && bandas.spotDentro,
        'el mayorista está dentro de la banda publicada');
  // La regla: el ritmo del mes M es la inflación de M−2. Verificada contra los
  // siete meses de 2026 ya cerrados antes de programarla.
  check(!bandas.falla && bandas.ritmo != null && bandas.esperada != null &&
        Math.abs(bandas.ritmo - bandas.esperada) < 0.02,
        'la banda proyectada se desliza a la inflación de dos meses antes',
        `ritmo ${bandas.ritmo} vs IPC ${bandas.esperada}`);
  check(!bandas.falla && bandas.techoSube && bandas.pisoBaja,
        'el techo sube y el piso baja');
  check(!bandas.falla && bandas.lineas === 2, 'las dos bandas entran al gráfico');

  // Dólar breakeven de las LECAPs: vender dólares hoy, comprar tasa fija y
  // recomprarlos al vencimiento. BE = spot × VF / precio.
  const lecaps = await page.evaluate(async () => {
    const desde = proyMesHoy() + '-01';
    const hasta = proyUltDiaMes(proyMesAdd(proyMesHoy(), 12));
    const pts = proyLecapPuntos(desde, hasta);
    const spot = dlkTCHoy();
    document.getElementById('proy-tcn-cb-lecaps').checked = true;
    proyRenderChart('tcn');
    await new Promise(r => setTimeout(r, 500));
    const ds = projTcnChart.data.datasets.find(d => /BE/.test(d.label));
    document.getElementById('proy-tcn-cb-lecaps').checked = false;
    proyRenderChart('tcn');
    // Recalcular el breakeven a mano, sin pasar por proyLecapPuntos
    const aMano = pts.map(p => {
      const b = LECAPS.find(x => x.ticker === p.ticker);
      const c = calcLecap(b);
      return { t: p.ticker, esperado: spot * c.vf / b.precio, obtenido: p.y,
               enFecha: parseDate(b.vcto).getTime() === p.x };
    });
    return {
      puntos: pts.length, spot,
      conPrecio: LECAPS.some(b => b.precio != null && b.vcto >= desde && b.vcto <= hasta),
      cierraLaCuenta: aMano.every(r => Math.abs(r.esperado - r.obtenido) < 0.01),
      enFechaDeVto: aMano.every(r => r.enFecha),
      // el BE tiene que estar por encima del spot: la tasa fija es positiva
      porEncimaDelSpot: pts.every(p => p.y > spot),
      creceConElPlazo: pts.every((p, i) => i === 0 || p.y >= pts[i - 1].y - 1e-9),
      conContexto: pts.every(p => p.dev != null && p.proy != null && p.vs != null),
      dataset: !!ds, tipo: ds ? ds.type : null, eje: ds ? ds.yAxisID : null,
      muestra: aMano.slice(0, 2),
    };
  });
  if (!lecaps.conPrecio) {
    // Sin precios no hay puntos que dibujar: la función filtra los bonos sin
    // precio a propósito. Verificar acá sólo diría que el mercado está cerrado.
    omitir('dólar breakeven de las LECAPs', 'ninguna LECAP tiene precio ahora');
  } else {
    check(lecaps.puntos > 0 && lecaps.dataset && lecaps.tipo === 'scatter',
          'el dólar breakeven de las LECAPs entra al gráfico', JSON.stringify(lecaps));
    check(lecaps.cierraLaCuenta,
          'el breakeven es el spot por VF sobre precio', JSON.stringify(lecaps.muestra));
    check(lecaps.enFechaDeVto, 'cada LECAP va en su fecha de vencimiento');
    check(lecaps.eje === 'y',
          'el breakeven va en el eje de pesos, junto al sendero y las bandas', lecaps.eje);
    check(lecaps.porEncimaDelSpot && lecaps.creceConElPlazo,
          'el breakeven supera al spot y crece con el plazo', JSON.stringify(lecaps));
    check(lecaps.conContexto,
          'cada punto trae la devaluación implícita y el sendero para comparar');
  }

  // La opción de barras de devaluación se sacó: no aportaba nada.
  const sinBarras = await page.evaluate(() => ({
    checkbox: !!document.getElementById('proy-tcn-cb-dev'),
    eje: !!(projTcnChart && projTcnChart.options.scales.yPct),
  }));
  check(!sinBarras.checkbox && !sinBarras.eje,
        'ya no está la opción de barras de devaluación', JSON.stringify(sinBarras));

  // El histórico de inflación llega hasta donde llega el CER del BCRA.
  const hist = await page.evaluate(() => {
    const ini = projHistStart();
    const primeroCer = CER_INDEX.length ? CER_INDEX[0].fecha : null;
    return {
      ini, primeroCer, cer: CER_INDEX.length,
      primerMes: PROJ_INFLACION.length ? PROJ_INFLACION[0].mes : null,
      meses: PROJ_INFLACION.length,
      publicados: PROJ_INFLACION.filter(r => r.tipo === 'publicado').length,
      // el mes de arranque tiene que ser derivable y el anterior no
      derivable: projInflaRealDeMes(ini),
      anteriorNoDerivable: projInflaRealDeMes(proyMesAdd(ini, -1)) == null,
    };
  });
  check(hist.cer > 0 && hist.ini < '2005-01',
        'el histórico de inflación arranca donde arranca el CER del BCRA',
        JSON.stringify({ ini: hist.ini, primeroCer: hist.primeroCer }));
  check(hist.primerMes === hist.ini,
        'el sendero se rellena desde ese mes', JSON.stringify(hist));
  check(hist.derivable != null && hist.anteriorNoDerivable,
        'el mes de arranque es el primero que el CER permite derivar', JSON.stringify(hist));
  check(hist.publicados > 200,
        'quedan cientos de meses publicados, no sólo los de 2025',
        String(hist.publicados));

  // Las ruedas pegadas al vencimiento no entran al histórico: anualizar un
  // plazo que tiende a cero convierte medio punto de precio en decenas de
  // puntos de tasa, y eso ensuciaba el eje de todas las curvas.
  const cortevto = await page.evaluate(() => {
    const liq = G_LIQ || addHabiles(TODAY, 1);
    const mas = fmtDate(addHabiles(liq, 30));
    // En días CORRIDOS, que es como mide curvasMuyCerca. Con addHabiles esto
    // fallaba solo los jueves y viernes: dos hábiles cruzando el fin de semana
    // son cuatro corridos, o sea justo el corte. Nada que ver con el bono.
    const enTres = fmtDate(new Date(liq.getTime() + 2 * 86400000));
    return {
      existe: typeof curvasMuyCerca === 'function' && typeof CURVAS_DIAS_MIN === 'number',
      cortevto: typeof CURVAS_DIAS_MIN === 'number' ? CURVAS_DIAS_MIN : null,
      cercaEsCerca: curvasMuyCerca(enTres, liq),
      lejosNoEsCerca: !curvasMuyCerca(mas, liq),
      sinVtoNoRompe: curvasMuyCerca(null, liq) === false,
      dias: curvasDiasHasta(mas, liq),
    };
  });
  check(cortevto.existe, 'existe la regla de corte por vencimiento');
  check(cortevto.cortevto === 4, 'el corte deja afuera los últimos 3 días', String(cortevto.cortevto));
  check(cortevto.cercaEsCerca && cortevto.lejosNoEsCerca,
        'la regla distingue un bono por vencer de uno lejano', JSON.stringify(cortevto));
  check(cortevto.sinVtoNoRompe, 'un bono sin vencimiento cargado no se descarta por esto');

  // ── Gráficos interactivos ─────────────────────────────────────────────────
  console.log('\nGráficos: zoom y desplazamiento');

  const zoomPlugin = await page.evaluate(() => ({
    zoom: !!(Chart.registry && Chart.registry.plugins.get('zoom')),
    chip: !!(Chart.registry && Chart.registry.plugins.get('zoomChipReset')),
  }));
  check(zoomPlugin.zoom, 'el plugin de zoom se carga desde el CDN');
  check(zoomPlugin.chip, 'está registrado el chip de restablecer');

  // Arrastra dentro del área de dibujo de un gráfico.
  const arrastrar = async (canvasId) => {
    const caja = await page.evaluate(id => {
      const ch = Chart.getChart(document.getElementById(id));
      if (!ch || !ch.chartArea) return null;
      const r = ch.canvas.getBoundingClientRect();
      const a = ch.chartArea;
      const esc = ch.canvas.width / (r.width * (window.devicePixelRatio || 1));
      return { rx: r.x, ry: r.y, l: a.left / esc, r2: a.right / esc,
               t: a.top / esc, b: a.bottom / esc };
    }, canvasId);
    if (!caja) return false;
    const x1 = caja.rx + caja.l + (caja.r2 - caja.l) * 0.30;
    const x2 = caja.rx + caja.l + (caja.r2 - caja.l) * 0.65;
    const y1 = caja.ry + caja.t + (caja.b - caja.t) * 0.25;
    const y2 = caja.ry + caja.t + (caja.b - caja.t) * 0.75;
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 6 });
    await page.mouse.move(x2, y2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(350);
    return true;
  };
  const ejes = id => page.evaluate(i => {
    const ch = Chart.getChart(document.getElementById(i));
    if (!ch) return null;
    return { x: ch.scales.x ? ch.scales.x.max - ch.scales.x.min : null,
             y: ch.scales.y ? ch.scales.y.max - ch.scales.y.min : null,
             zoom: typeof ch.isZoomedOrPanned === 'function' ? ch.isZoomedOrPanned() : null,
             chip: !!ch.$chipZoom };
  }, id);

  // Un gráfico de cada solapa que el usuario pidió: proyecciones, resumen,
  // curvas y series.
  const paneles = [
    ['proyecciones', () => { switchSection('pesos'); switchTab('proyecciones'); proySubtabGo('tcn'); }, 'proy-tcn-chart'],
    ['resumen', () => { switchSection('pesos'); switchTab('breakeven'); }, 'be-chart-tf'],
    ['curvas', () => { switchSection('pesos'); switchTab('curvas-ars'); }, 'curvas-ars-chart'],
    ['series', () => { switchSection('pesos'); switchTab('series-ars'); }, 'series-ars-chart'],
  ];
  for (const [nombre, ir, id] of paneles) {
    await page.evaluate(ir);
    let hay = true;
    try {
      await page.waitForFunction(
        i => { const c = Chart.getChart(document.getElementById(i)); return !!(c && c.chartArea); },
        id, { timeout: 25000 });
    } catch (e) { hay = false; }
    if (!hay) { omitir(`zoom en ${nombre}`, 'el gráfico no tiene datos ahora'); continue; }
    await page.waitForTimeout(400);

    const cfg = await page.evaluate(i => {
      const z = Chart.getChart(document.getElementById(i)).options.plugins.zoom;
      return { drag: !!(z && z.zoom.drag.enabled), rueda: !!(z && z.zoom.wheel.enabled),
               mod: z && z.zoom.wheel.modifierKey, pan: !!(z && z.pan.enabled) };
    }, id);
    check(cfg.drag && cfg.rueda && cfg.pan, `${nombre}: el gráfico acepta zoom y desplazamiento`,
          JSON.stringify(cfg));
    // La rueda pide Ctrl a propósito: si no, la página no se podría scrollear
    // con el puntero encima de un gráfico.
    check(cfg.mod === 'ctrl', `${nombre}: la rueda pide Ctrl`, String(cfg.mod));

    const antesZ = await ejes(id);
    await arrastrar(id);
    const despues = await ejes(id);
    const achico = antesZ && despues &&
      ((antesZ.x != null && despues.x != null && despues.x < antesZ.x - 1e-9) ||
       (antesZ.y != null && despues.y != null && despues.y < antesZ.y - 1e-9));
    check(achico && despues.zoom === true, `${nombre}: arrastrar recorta el rango`,
          JSON.stringify({ antes: antesZ, despues }));
    check(despues.chip === true, `${nombre}: aparece el chip de restablecer`);

    await page.dblclick(`#${id}`, { position: { x: 180, y: 80 } }).catch(() => {});
    await page.waitForTimeout(350);
    const reset = await ejes(id);
    check(reset && reset.zoom === false, `${nombre}: el doble clic restablece`,
          JSON.stringify(reset));
  }

  // El zoom sobrevive a un redibujo con los mismos datos y se suelta cuando la
  // forma cambia. Sin lo primero, el refresco de precios del Resumen lo borraba
  // cada cinco minutos.
  await page.evaluate(() => { switchSection('pesos'); switchTab('proyecciones'); proySubtabGo('tamar'); });
  await page.waitForTimeout(1200);
  await arrastrar('proy-tamar-chart');
  const persiste = await page.evaluate(async () => {
    const leer = () => { const c = Chart.getChart(document.getElementById('proy-tamar-chart'));
                         return [+c.scales.x.min.toFixed(4), +c.scales.x.max.toFixed(4)]; };
    const antes = leer();
    proyRenderChart('tamar');
    await new Promise(r => setTimeout(r, 400));
    const igual = leer();
    document.getElementById('proy-tamar-cb-real').checked = true;
    proyRenderChart('tamar');
    await new Promise(r => setTimeout(r, 400));
    const distinto = leer();
    document.getElementById('proy-tamar-cb-real').checked = false;
    proyRenderChart('tamar');
    return { antes, igual, distinto,
             sobrevive: igual[0] === antes[0] && igual[1] === antes[1],
             seSuelta: !(distinto[0] === antes[0] && distinto[1] === antes[1]) };
  });
  check(persiste.sobrevive, 'el zoom sobrevive a un redibujo con los mismos datos',
        JSON.stringify(persiste));
  check(persiste.seSuelta, 'el zoom se suelta cuando cambia la forma de los datos',
        JSON.stringify(persiste));

  const ayudaZoom = await page.evaluate(() =>
    (document.getElementById('proy-tamar-chart') || {}).title || '');
  check(/arrastr/i.test(ayudaZoom) && /ctrl/i.test(ayudaZoom),
        'el canvas explica los gestos al pasar el mouse', ayudaZoom.slice(0, 50));

  console.log('\nResto de pestañas (no deben lanzar)');
  const antes = errores.length;
  await page.evaluate(() => switchSection('usd'));
  for (const t of ['usd-resumen', 'usd-forwards', 'usd-equiv', 'usd-curvas']) {
    await page.evaluate(x => switchUsdTab(x), t);
    await page.waitForTimeout(700);
  }
  await page.evaluate(() => switchSection('pesos'));
  for (const t of ['breakeven', 'forwards', 'sintetico', 'calendario', 'proyecciones', 'curvas-ars']) {
    await page.evaluate(x => switchTab(x), t);
    await page.waitForTimeout(700);
  }
  check(errores.length === antes, 'ninguna pestaña lanzó errores',
        errores.slice(antes).slice(0, 3).join(' | '));

  // Los ajustes manuales tienen que sobrevivir a una recarga. Va último porque
  // recarga la página de verdad y resetea el estado de todo lo anterior.
  //
  // Dos cosas los perdían. Los senderos manuales eran claves compartidas, y
  // escribir en shared_data exige ser admin: para cualquier otra persona el
  // ajuste quedaba sólo en localStorage y la hidratación siguiente lo pisaba
  // con la copia compartida. Y aun cuando sobrevivía, nadie recalculaba después
  // de la hidratación: el valor estaba guardado y no se veía.
  console.log('\nBarra USD: la brecha contra el oficial');
  const br = await page.evaluate(() => {
    const leer = id => (document.getElementById(id) || {}).textContent || '';
    const num = t => parseFloat(String(t).replace('%', ''));
    const of = dlkTCHoy();
    const mepBid = parseFloat(leer('usd-mep-bid'));
    const antes = leer('usd-brecha-bid');
    // Editar el oficial a mano tiene que recalcularla: es el único camino que no
    // pasa por a3500Pintar, y sería el que dejara el valor viejo en pantalla.
    dlkOnA3500Change('1000');
    const conManual = leer('usd-brecha-bid');
    dlkResetA3500();
    return { of, mepBid, antes, conManual, vuelta: leer('usd-brecha-bid'),
      esperado: of > 0 && mepBid > 0 ? (mepBid / of - 1) * 100 : null,
      esperadoManual: mepBid > 0 ? (mepBid / 1000 - 1) * 100 : null,
      antesNum: num(antes), manualNum: num(conManual) };
  });
  if (!(br.esperado != null && br.mepBid > 0)) {
    omitir('la brecha se pinta en la barra', 'sin MEP en vivo');
  } else {
    check(Math.abs(br.antesNum - br.esperado) < 0.01,
          'la brecha es MEP / A3500 − 1', `${br.antes} vs ${br.esperado.toFixed(2)}%`);
    check(Math.abs(br.manualNum - br.esperadoManual) < 0.01,
          'editar el oficial a mano la recalcula', `${br.conManual} vs ${br.esperadoManual.toFixed(2)}%`);
    check(br.vuelta === br.antes, 'el ↺ la devuelve al automático',
          `${br.vuelta} vs ${br.antes}`);
  }

  console.log('\nFicha de mercado');
  // Las convenciones de tasa no dependen de la red ni del mercado: si esto se
  // rompe, el breakeven de la ficha miente y no falla nada.
  const tasas = await page.evaluate(() => ({
    cer:  fichaTirEfectiva('CER', 12.34, 400),
    glo:  fichaTirEfectiva('GLO', 11.2, null),
    tf:   [fichaTirEfectiva('TF', 30, 180), calcTIR(30, 180)],
    tamar: fichaTirEfectiva('TAMAR', 5, 400),
    // Ida y vuelta por la funcion de la app. dlkCalcTNA usa base semestral
    // arriba de 180 dias, asi que calcTIR NO es su inversa: estas dos
    // aserciones son las que atrapan a quien 'simplifique' fichaTirEfectiva.
    dlkLargo: fichaTirEfectiva('DLK', dlkCalcTNA(22.3, 1200), 1200),
    dlkCorto: fichaTirEfectiva('DLK', dlkCalcTNA(7.5, 90), 90),
    atajo:    calcTIR(dlkCalcTNA(22.3, 1200), 1200),
  }));
  check(tasas.cer === 12.34 && tasas.glo === 11.2, 'CER y los dolares pasan derecho');
  check(tasas.tf[0] === tasas.tf[1], 'tasa fija se invierte con calcTIR');
  check(tasas.tamar === null, 'el margen TAMAR no devuelve una TIR');
  check(Math.abs(tasas.dlkLargo - 22.3) < 1e-9,
        'DLK largo cierra ida y vuelta', String(tasas.dlkLargo));
  check(Math.abs(tasas.dlkCorto - 7.5) < 1e-9,
        'DLK corto cierra ida y vuelta', String(tasas.dlkCorto));
  check(Math.abs(tasas.atajo - 22.3) > 3,
        'el atajo con calcTIR erraria por cientos de bps',
        `calcTIR daba ${tasas.atajo.toFixed(2)}% donde van 22,30%`);

  const aj = await page.evaluate(() => {
    const pts = [5, 30, 90, 200, 400, 700].map(x => ({ x, y: 3 + 2 * Math.log(x) }));
    const a = fichaAjuste(pts);
    const ruido = fichaAjuste([{x:10,y:5},{x:20,y:40},{x:30,y:2},{x:40,y:38}]);
    return { a: a.reg.a, b: a.reg.b, r2: a.r2, xMin: a.xMin, xMax: a.xMax,
      nivel: fichaNivel(a, 100), esperado: 3 + 2 * Math.log(100),
      r2Ruido: ruido.r2, unPunto: fichaAjuste([{x:1,y:1}]) };
  });
  check(Math.abs(aj.a - 3) < 1e-9 && Math.abs(aj.b - 2) < 1e-9 && Math.abs(aj.r2 - 1) < 1e-9,
        'el ajuste recupera a, b y R2 con datos perfectos');
  check(Math.abs(aj.nivel - aj.esperado) < 1e-9, 'fichaNivel evalua el ajuste');
  check(aj.r2Ruido < 0.5 && aj.unPunto === null,
        'R2 bajo con ruido, y con un punto no hay ajuste', String(aj.r2Ruido));

  const dual = await page.evaluate(() => {
    const g = fichaAgruparMontos([
      { snapshot_date: '2026-09-15', ticker: 'TXMJ0', sector: 'CER',   monto: 100 },
      { snapshot_date: '2026-09-15', ticker: 'TXMJ0', sector: 'TAMAR', monto: 100 },
      { snapshot_date: '2026-09-15', ticker: 'TX26',  sector: 'CER',   monto: 50 },
    ], false, false);
    return { total: g.total,
      cer: g.porSectorFecha.get('CER').get('2026-09-15'),
      tamar: g.porSectorFecha.get('TAMAR').get('2026-09-15') };
  });
  check(dual.total === 150 && dual.cer === 150 && dual.tamar === 100,
        'los duales cuentan una vez en el total y entero por sector',
        JSON.stringify(dual));

  const ruedas = await page.evaluate(async () => {
    const out = {};
    for (const p of ['dia', 'mes', 'anio']) {
      const r = await fichaRuedas(p, { soloArchivado: true });
      out[p] = r ? { ini: r.ini, fin: r.fin, dias: r.dias,
        hIni: esHabil(parseDate(r.ini)), hFin: esHabil(parseDate(r.fin)) } : null;
    }
    return out;
  });
  if (!ruedas.dia) omitir('las dos ruedas del dia', 'sin historia archivada');
  else check(ruedas.dia.ini < ruedas.dia.fin && ruedas.dia.hIni && ruedas.dia.hFin,
             'el dia toma dos ruedas habiles y distintas',
             `${ruedas.dia.ini} -> ${ruedas.dia.fin}`);
  if (!ruedas.anio) omitir('el ano retrocede', 'sin un ano de historia');
  else check(ruedas.anio.dias > 300, 'el ano retrocede de verdad',
             `${ruedas.anio.dias} dias`);
  if (ruedas.dia && ruedas.mes)
    check(ruedas.mes.dias > ruedas.dia.dias, 'el mes es mas largo que el dia',
          `${ruedas.mes.dias} vs ${ruedas.dia.dias}`);

  const fd = await page.evaluate(async () => {
    const f = await fichaConstruir('dia', { soloArchivado: true });
    if (!f) return null;
    return {
      n: f.bloques.length,
      pares: f.bloques.map(b => ({ s: b.sector, tenor: b.tenor,
        nIni: b._aj.ini ? b._aj.ini.n : null, nFin: b._aj.fin ? b._aj.fin.n : null,
        xMin: b._aj.fin ? b._aj.fin.xMin : null, xMax: b._aj.fin ? b._aj.fin.xMax : null })),
      fx: Object.keys(f.fx || {}).length,
      texto: fichaTexto(f),
    };
  });
  if (!fd) omitir('la ficha del dia', 'sin historia archivada');
  else {
    check(fd.n > 3, 'la ficha cubre la curva', `${fd.n} sectores`);
    check(fd.pares.every(x => x.nIni === x.nFin),
          'los dos ajustes van sobre los mismos bonos',
          fd.pares.map(x => `${x.s} ${x.nIni}/${x.nFin}`).join(' '));
    check(fd.pares.every(x => x.tenor == null || (x.tenor >= x.xMin && x.tenor <= x.xMax)),
          'el tenor nunca extrapola el ajuste');
    // En el año los bonos envejecen entre una rueda y otra, y ahí es donde la
    // mediana se salía del tramo común: los Bopreales daban un nivel de 62%.
    const anio = await page.evaluate(async () => {
      const f = await fichaConstruir('anio', { soloArchivado: true, sinFX: true, sinExternos: true });
      if (!f) return null;
      return f.bloques.map(b => ({ s: b.sector, n: b.n, sin: b.sinComparacion,
        tenor: b.tenor, rango: b.rangoComun, nivel: b.nivelFin, tramos: b.tramos.length }));
    });
    if (!anio) omitir('el año lee el nivel dentro del tramo común', 'sin un año de historia');
    else {
      const conNivel = anio.filter(x => x.nivel != null);
      check(conNivel.every(x => x.rango && x.tenor >= x.rango[0] - 1e-9 && x.tenor <= x.rango[1] + 1e-9),
            'en el año el nivel se lee dentro del tramo que comparten las dos ruedas',
            JSON.stringify(conNivel.map(x => [x.s, x.tenor, x.rango])));
      check(anio.every(x => x.n >= 3 || (x.nivel == null && x.tramos === 0)),
            'con menos de tres bonos comunes no hay nivel ni tramos',
            JSON.stringify(anio.map(x => [x.s, x.n, x.nivel, x.tramos])));
    }
    // El movimiento se mide desde el cierre de la rueda inicial: lo que se operó
    // ese día no es del período. Con la rueda adentro, el volumen "del día"
    // sumaba dos ruedas, y así llegó a publicarse.
    const volDia = await page.evaluate(async () => {
      const f = await fichaConstruir('dia', { soloArchivado: true, sinFX: true, sinExternos: true });
      return f ? { ruedas: f.volumen.ruedas, habiles: f.habiles } : null;
    });
    if (!volDia) omitir('el volumen del día es de una rueda', 'sin historia');
    else check(volDia.ruedas <= 1 && volDia.habiles === 1,
               'el volumen del día es el de una sola rueda', JSON.stringify(volDia));
    if (fd.fx < 3) omitir('la ficha trae el movimiento del dolar', 'sin precios en vivo');
    else check(fd.fx >= 3, 'la ficha trae el movimiento del dolar', String(fd.fx));
    check(!/undefined|NaN/.test(fd.texto) && fd.texto.length > 400,
          'fichaTexto sale limpio', `${fd.texto.length} chars`);
  }

  const pag = await page.evaluate(async () => {
    if (!await curvasSoportaLibro()) return { omitir: 'la tabla no tiene monto' };
    const r = await fichaRuedas('anio', { soloArchivado: true });
    if (!r) return { omitir: 'sin un ano de historia' };
    const m = await fichaFetchMontos(r.ini, r.fin);
    return { ruedas: m.fechas.length, total: m.total };
  });
  if (pag.omitir) omitir('la paginacion del volumen', pag.omitir);
  else check(pag.ruedas > 0 && pag.ruedas !== 1000,
             'el volumen del ano no se corta en el tope de PostgREST',
             `${pag.ruedas} ruedas con dato`);

  // Las puntas del cierre: las dos y la tasa al medio; sin las dos, o
  // cruzadas, nada.
  const pun = await page.evaluate(() => ({
    ok: JSON.stringify(curvasPuntas(99, 101, m => m * 2)), uno: JSON.stringify(curvasPuntas(99, null, m => m)),
    cruzadas: JSON.stringify(curvasPuntas(101, 99, m => m)), roto: JSON.stringify(curvasPuntas(99, 101, () => { throw new Error('x'); })) }));
  check(pun.ok === '{"bid":99,"ask":101,"tir_medio":200}' && pun.uno === '{}' && pun.cruzadas === '{}' && pun.roto === '{"bid":99,"ask":101}',
        'la foto guarda las dos puntas y la tasa al medio; sin las dos, nada', JSON.stringify(pun));

  console.log('\nComentario: el panel');
  const com404 = await page.evaluate(async () => {
    try { await comFetch(true); return { ok: true }; }
    catch (e) { return { ok: false, err: e.message }; }
  });
  check(com404.ok, 'comFetch tolera que comentario.json no exista', com404.err || '');

  // La solapa muestra el Morning Brief; el panel del comentario de cierre se
  // arma a pedido con comInit, debajo.
  await page.evaluate(() => { switchSection('pesos'); switchTab('comentario'); comInit('ars'); });
  await page.waitForFunction(() => {
    const el = document.getElementById('com-ars-cuerpo');
    return el && !/Midiendo/.test(el.textContent);
  }, null, { timeout: 90000 }).catch(() => {});
  const pars = await page.evaluate(() => {
    const c = document.getElementById('com-ars-cuerpo');
    return { disp: document.getElementById('page-comentario').style.display,
      len: c ? c.innerHTML.length : 0,
      tiles: document.querySelectorAll('#com-ars-cuerpo [style*="minmax(285px"] > div').length,
      medido: c ? /Medido/.test(c.textContent) : false,
      pie: c ? /No es recomendación de inversión/.test(c.textContent) : false,
      rango: (document.getElementById('com-ars-rango') || {}).textContent || '' };
  });
  check(pars.disp === 'block' && pars.len > 1000, 'la entrada de pesos abre el panel',
        `${pars.len} chars`);
  check(pars.tiles >= 4, 'hay un tile por sector', `${pars.tiles}`);
  check(pars.medido && pars.pie, 'estan el bloque medido y el pie de responsabilidad');

  const antesRango = pars.rango;
  await page.evaluate(() => comSetPeriodo('ars', 'mes'));
  await page.waitForFunction(prev => {
    const r = document.getElementById('com-ars-rango');
    return r && r.textContent && r.textContent !== prev;
  }, antesRango, { timeout: 90000 }).catch(() => {});
  const trasPer = await page.evaluate(() => ({
    per: comEstado.ars.periodo,
    rango: (document.getElementById('com-ars-rango') || {}).textContent || '',
  }));
  check(trasPer.per === 'mes' && trasPer.rango !== antesRango,
        'el selector de periodo recarga la ficha', `${trasPer.rango.slice(0, 40)}`);

  await page.evaluate(() => { switchSection('usd'); switchUsdTab('usd-comentario'); comInit('usd'); });
  await page.waitForFunction(() => {
    const el = document.getElementById('com-usd-cuerpo');
    return el && !/Midiendo/.test(el.textContent);
  }, null, { timeout: 90000 }).catch(() => {});
  const usdp = await page.evaluate(() => {
    const c = document.getElementById('com-usd-cuerpo');
    return { disp: document.getElementById('page-usd-comentario').style.display,
      len: c ? c.innerHTML.length : 0,
      primero: (c && c.querySelector('[style*="minmax(285px"] > div span') || {}).textContent || '' };
  });
  check(usdp.disp === 'block' && usdp.len > 1000, 'la entrada de dolares abre el mismo panel',
        `${usdp.len} chars`);
  check(['Bopreales', 'Bonares', 'Globales'].includes(usdp.primero),
        'en la entrada de dolares los sectores USD van primero', usdp.primero);

  const copia = await page.evaluate(async () => {
    const f = await fichaCacheada('dia', false);
    if (!f) return null;
    const ficha = comTextoCompleto(f, COM_DATA, false);
    const prompt = comTextoCompleto(f, COM_DATA, true);
    return { medido: ficha.includes('MEDIDO'),
      pie: ficha.includes('No es recomendación de inversión'),
      preambulo: prompt.startsWith('Sos un operador'),
      sucio: /undefined|NaN/.test(ficha), largo: ficha.length };
  });
  if (!copia) omitir('el texto que se copia', 'sin ficha');
  else check(copia.medido && copia.pie && copia.preambulo && !copia.sucio && copia.largo > 1000,
             'el texto copiado lleva encabezados, pie y preambulo', JSON.stringify(copia));
  await page.evaluate(() => switchSection('pesos'));

  console.log('\nComentario: Treasuries, riesgo país, gráficos y Twitter');
  // Lo que no depende de la red: el parseo del Tesoro, la interpolación, la base
  // de tasa, la duration, el conteo de Twitter y el criterio de gráfico.
  const ext = await page.evaluate(() => {
    const csv = 'Date,"1 Mo","1.5 Month","2 Yr","5 Yr","10 Yr"\n09/15/2026,3.93,4.00,4.67,4.83,5.00\n09/14/2026,3.94,4.00,4.65,4.80,4.97';
    const m = ustParsearCSV(csv);
    const pts = m.get('2026-09-15');
    const plana = [{ plazo: 1 / 12, y: 5 }, { plazo: 30, y: 5 }];
    return {
      fechas: [...m.keys()].sort(),
      plazos: pts.map(p => +p.plazo.toFixed(4)),
      en2: ustEnPlazo(pts, 2), en7: ustEnPlazo(pts, 7.5), en40: ustEnPlazo(pts, 40),
      efe: ustEfectiva(5),
      // Un bono par a 5 años al 5% tiene esta duration; de vuelta tiene que dar 5.
      plazo5: ustPlazoPorMD(plana, (1 - Math.pow(1.025, -10)) / 0.05),
      rp: rpEn(new Map([['2026-09-11', 494], ['2026-09-14', 490], ['2026-09-15', 506]]), '2026-09-13'),
      tw: { ascii: twLargo('a'.repeat(280)), flecha: twLargo('→'),
            url: twLargo('ver https://example.com/una/ruta/muy/larga'), acento: twLargo('inflación') },
      graf: {
        dia15: fichaGraficoMotivo({ dNivelBps: 15, puntos: [1, 2, 3] }, 'dia'),
        dia5: fichaGraficoMotivo({ dNivelBps: 5, puntos: [1, 2, 3], r2ok: true, forma: 'sin cambio de forma' }, 'dia'),
        mes20: fichaGraficoMotivo({ dNivelBps: 20, puntos: [1, 2, 3], r2ok: false }, 'mes'),
        forma: fichaGraficoMotivo({ dNivelBps: 2, puntos: [1, 2, 3], r2ok: true, forma: 'empinó' }, 'dia'),
        sinR2: fichaGraficoMotivo({ dNivelBps: 2, puntos: [1, 2, 3], r2ok: false, forma: null }, 'dia'),
      },
    };
  });
  check(ext.fechas.join(',') === '2026-09-14,2026-09-15', 'el CSV del Tesoro se lee con sus fechas', ext.fechas.join(','));
  check(JSON.stringify(ext.plazos) === JSON.stringify([0.0833, 0.125, 2, 5, 10]),
        'los plazos salen de la cabecera, incluido el de 1,5 meses', JSON.stringify(ext.plazos));
  check(ext.en2 === 4.67 && Math.abs(ext.en7 - 4.915) < 1e-9 && ext.en40 === 5,
        'el Treasury se interpola por plazo y no extrapola', `${ext.en2} · ${ext.en7} · ${ext.en40}`);
  check(Math.abs(ext.efe - 5.0625) < 1e-9, 'la tasa par semestral se pasa a efectiva anual', String(ext.efe));
  check(Math.abs(ext.plazo5 - 5) < 1e-6, 'la duration de un par a 5 años devuelve 5 años', String(ext.plazo5));
  check(ext.rp && ext.rp.fecha === '2026-09-11' && ext.rp.valor === 494,
        'el riesgo país toma el último dato en o antes de la fecha', JSON.stringify(ext.rp));
  check(ext.tw.ascii === 280 && ext.tw.flecha === 2 && ext.tw.url === 27 && ext.tw.acento === 9,
        'los caracteres se cuentan como los cuenta Twitter', JSON.stringify(ext.tw));
  check(!!ext.graf.dia15 && !ext.graf.dia5 && !ext.graf.mes20 && !!ext.graf.forma && !ext.graf.sinR2,
        'el gráfico entra por nivel o por forma, con umbral por período', JSON.stringify(ext.graf));

  // Contra el Tesoro y ArgentinaDatos de verdad, sobre una rueda ya cerrada: la
  // última archivada puede ser una foto de media rueda sin Treasuries publicados.
  const dec = await page.evaluate(async () => {
    const r = await fichaRuedas('dia', { soloArchivado: true });
    if (!r) return { omitir: 'sin historia archivada' };
    const f = await fichaConstruir('dia', { soloArchivado: true, hasta: r.ini, sinFX: true });
    if (!f) return { omitir: 'sin ficha para la rueda anterior' };
    if (!f.ust) return { omitir: 'el Tesoro no respondió' };
    const usd = f.bloques.filter(b => b.ejeX === 'md' && b.ust);
    return {
      desfasado: f.ust.desfasado,
      suma: usd.map(b => ({ s: b.sector,
        ok: Math.round(b.dNivelBps) === b.ust.dBps + b.ust.dSpreadBps
            && b.ust.spreadFin - b.ust.spreadIni === b.ust.dSpreadBps })),
      plazos: usd.map(b => ({ s: b.sector, md: +b.tenor.toFixed(2), t: +b.ust.plazo.toFixed(2) })),
      rp: !!f.riesgoPais, texto: fichaTexto(f),
    };
  });
  if (dec.omitir) omitir('la descomposición contra Treasuries', dec.omitir);
  else {
    check(!dec.desfasado, 'una rueda cerrada tiene los Treasuries publicados');
    check(dec.suma.length > 0 && dec.suma.every(x => x.ok),
          'Treasuries más spread suman exactamente el movimiento del nivel', JSON.stringify(dec.suma));
    check(dec.plazos.every(x => x.t > x.md), 'el plazo equivalente es mayor que la duration', JSON.stringify(dec.plazos));
    check(/TREASURIES/.test(dec.texto) && /descomposición: de los/.test(dec.texto),
          'la ficha trae los Treasuries y la descomposición');
    if (dec.rp) check(/RIESGO PAÍS/.test(dec.texto), 'la ficha trae el riesgo país');
    else omitir('el riesgo país en la ficha', 'ArgentinaDatos no respondió');
  }

  // Con el cierre del Tesoro sin publicar, el Treasury no "se movió cero": no hay
  // dato. Ni la variación ni la descomposición pueden aparecer.
  const desf = await page.evaluate(async () => {
    const u = await ustCurvaEn(hoyAR());
    if (!u) return { omitir: 'el Tesoro no respondió' };
    const mas = n => { const d = parseDate(u.fecha); d.setDate(d.getDate() + n); return fmtDate(d); };
    const b = { ejeX: 'md', tenor: 4, dNivelBps: 12, nivelIni: 9, nivelFin: 9.12 };
    const out = await fichaDolares([b], mas(1), mas(2));
    return { desfasado: !!(out.ust && out.ust.desfasado), sinDescomposicion: !b.ust,
             refsNulas: !!(out.ust && out.ust.refs.every(r => r.dBps === null)),
             rpNulo: !out.riesgoPais || out.riesgoPais.dBps === null };
  });
  if (desf.omitir) omitir('los Treasuries desfasados', desf.omitir);
  else check(desf.desfasado && desf.sinDescomposicion && desf.refsNulas && desf.rpNulo,
             'sin cierre publicado no hay variación ni descomposición, en vez de un cero', JSON.stringify(desf));

  // El panel con la forma nueva, con un comentario armado a mano sobre la ficha real.
  const pan = await page.evaluate(async () => {
    const f = await fichaCacheada('dia', false);
    if (!f) return { omitir: 'sin ficha' };
    const guardado = COM_DATA;
    const graf = f.bloques.filter(b => b.grafico && b.puntos).map(b => b.sector);
    const p = { ini: f.ini, fin: f.fin, titular: 'Titular de prueba',
      pesos: { resumen: 'Resumen de pesos.', TF: 'Parrafo TF.', CER: 'Parrafo CER.', TAMAR: 'Parrafo TAMAR.', DLK: 'Parrafo DLK.' },
      dolares: { resumen: 'Parrafo de dolares.' }, contexto: 'Contexto.',
      twitter: [{ texto: '1/3 uno', graficos: graf.slice(0, 1) }, { texto: '2/3 dos' }, { texto: '3/3 tres' }],
      ficha: f };
    COM_DATA = { generado: new Date().toISOString(), ruedaFin: f.fin, fuentes: [], periodos: { dia: p } };
    comEstado.ars.periodo = 'dia'; comEstado.usd.periodo = 'dia';
    comRender('ars', f, COM_DATA);
    const c = document.getElementById('com-ars-cuerpo');
    const ta = c.textContent;
    const out = {
      pesosPrimero: ta.indexOf('Pesos') >= 0 && ta.indexOf('Pesos') < ta.indexOf('Dólares'),
      curvas: ['Parrafo TF.', 'Parrafo CER.', 'Parrafo TAMAR.', 'Parrafo DLK.'].every(t => ta.includes(t)),
      canvasLectura: c.querySelectorAll('canvas[data-graf-origen="lectura"]').length,
      canvasMedido: c.querySelectorAll('canvas[data-graf-origen="medido"]').length,
      charts: _comGraficos.ars.length, graf,
      twitter: ta.includes('1/3 uno') && /\/280/.test(ta),
      hilo: comHiloTexto(p),
    };
    const cu = document.getElementById('com-usd-cuerpo');
    if (cu) { comRender('usd', f, COM_DATA); const tu = cu.textContent; out.dolaresPrimero = tu.indexOf('Dólares') >= 0 && tu.indexOf('Dólares') < tu.indexOf('Pesos'); }
    const b = f.bloques.find(x => x.puntos && x.puntos.length >= 3);
    const png = b ? comGraficoPNG(b, f) : null;
    out.png = png ? { tipo: png.slice(0, 22), largo: png.length } : null;
    // Sin comentario, los gráficos van con lo medido.
    COM_DATA = null;
    comRender('ars', f, null);
    out.sinComentarioMedido = c.querySelectorAll('canvas[data-graf-origen="medido"]').length;
    // Un comentario de la forma vieja sigue mostrándose.
    COM_DATA = { generado: 'x', ruedaFin: f.fin, periodos: { dia: { ini: f.ini, fin: f.fin, titular: 'Viejo', movimiento: 'Texto viejo.', contexto: 'c' } } };
    comRender('ars', f, COM_DATA);
    out.viejo = c.textContent.includes('Texto viejo.');
    COM_DATA = guardado;
    comRender('ars', f, COM_DATA);
    return out;
  });
  if (pan.omitir) omitir('el panel con la forma nueva', pan.omitir);
  else {
    check(pan.pesosPrimero && pan.dolaresPrimero !== false, 'pesos y dólares van por separado, cada entrada con lo suyo primero',
          `ars pesos primero: ${pan.pesosPrimero} · usd dólares primero: ${pan.dolaresPrimero}`);
    check(pan.curvas, 'un párrafo por cada curva de pesos');
    check(pan.canvasLectura === pan.graf.length && pan.charts === pan.graf.length && pan.canvasMedido === 0,
          'un gráfico por curva que se movió, al lado de su párrafo y sin repetirse abajo',
          `${pan.canvasLectura} en lectura · ${pan.canvasMedido} en medido · ${pan.charts} dibujados · marcados ${pan.graf.join(',')}`);
    check(pan.sinComentarioMedido === pan.graf.length, 'sin comentario, los gráficos van con lo medido', String(pan.sinComentarioMedido));
    check(pan.twitter, 'el hilo se muestra con su conteo de caracteres');
    check(pan.hilo.includes('1/3 uno') && pan.hilo.includes('3/3 tres'), 'el hilo se copia entero');
    check(pan.png && pan.png.tipo === 'data:image/png;base64,' && pan.png.largo > 20000,
          'la imagen para compartir se genera', JSON.stringify(pan.png));
    check(pan.viejo, 'un comentario de la forma vieja se sigue mostrando');
  }

  // El comentario se publica en dos archivos por su cadencia: el diario con día y
  // semana, y el del mes con mes, trimestre y año. El panel tiene que pedir el
  // segundo sólo cuando hace falta y no tratar su fecha como si fuera vieja.
  console.log('\nComentario: la cadencia y sus dos archivos');
  const cad = await page.evaluate(() => {
    const out = { largos: [...COM_LARGOS] };
    const guardadoD = COM_DATA, guardadoL = COM_LARGOS_DATA, guardadoP = comEstado.ars.periodo;
    COM_DATA = { ruedaFin: '2026-09-17', archivoLargos: 'comentarios/2026-09.json', periodos: { dia: { titular: 'd' } } };
    COM_LARGOS_DATA = { ruta: 'comentarios/2026-09.json', data: { ruedaFin: '2026-09-30', periodos: { mes: { titular: 'm' } } } };
    comEstado.ars.periodo = 'dia';
    out.fuenteDia = comFuente('ars') === COM_DATA;
    comEstado.ars.periodo = 'mes';
    out.fuenteMes = comFuente('ars') === COM_LARGOS_DATA.data;
    out.periodoMes = (comPeriodoActual('ars') || {}).titular;
    comEstado.ars.periodo = guardadoP;
    // Sin comentario publicado, el mensaje depende del período.
    const vacio = p => comBloqueLectura('ars', null, false, null, { periodo: p, fin: '2026-09-17' }, null);
    out.vacioMes = /cierre del mes/i.test(vacio('mes'));
    out.vacioSemana = /los jueves/i.test(vacio('semana'));
    out.vacioDia = /Prompt/.test(vacio('dia'));
    // Con fecha anterior a la ficha: en el día es un aviso; en la semana y en los
    // largos es la cadencia, y se dice el tramo que cubre el comentario.
    const p = { titular: 't', pesos: { resumen: 'r' }, dolares: { resumen: 'd' },
                ini: '2026-08-31', fin: '2026-09-30' };
    const com = { ruedaFin: '2026-09-30', generado: '2026-09-30T20:00:00Z' };
    const f = { periodo: 'mes', fin: '2026-10-09', bloques: [] };
    out.avisoMes = comBloqueLectura('ars', p, true, com, f, f);
    out.avisoSemana = comBloqueLectura('ars', p, true, com, { ...f, periodo: 'semana' }, f);
    out.avisoDia = comBloqueLectura('ars', p, true, com, { ...f, periodo: 'dia' }, f);
    // Sin ruta no se pide nada.
    out.sinRuta = null;
    COM_DATA = guardadoD; COM_LARGOS_DATA = guardadoL;
    return out;
  });
  // La vista del cierre: para semana, mes, trimestre y año el panel muestra el
  // tramo del comentario que existe —a mitad de octubre, el de septiembre— y de
  // ahí salen también los tiles. El link cambia a la ventana móvil.
  const vista = await page.evaluate(() => {
    const out = {};
    const guardado = comEstado.ars.periodo;
    const f = { periodo: 'mes', ini: '2026-08-31', fin: '2026-09-30', dias: 30, enVivo: false,
                bloques: [], fx: {}, ust: null, riesgoPais: null,
                implicitasIni: [], implicitasFin: [], volumen: {} };
    const com = { ruedaFin: '2026-09-30', generado: '2026-09-30T20:00:00Z',
                  periodos: { mes: { ini: f.ini, fin: f.fin, titular: 'cierre de septiembre',
                                     pesos: { resumen: 'r' }, dolares: { resumen: 'd' } } } };
    comEstado.ars.periodo = 'mes';
    comRender('ars', f, com, { cierre: true, hayCierre: true });
    const rango = () => document.getElementById('com-ars-rango').innerHTML;
    const cuerpo = () => document.getElementById('com-ars-cuerpo').textContent.replace(/\s+/g, ' ');
    out.cierre = { rango: rango().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
                   guardado: /guardado con el comentario del cierre del 30\/09\/2026/.test(cuerpo()),
                   link: /medir el tramo actual/.test(rango()) };
    comRender('ars', f, com, { cierre: false, hayCierre: true });
    out.vivo = { tramoActual: /tramo actual/.test(rango()), link: /ver el cierre/.test(rango()),
                 calculado: /calculado en tu navegador/.test(cuerpo()) };
    // Los dos sentidos del cambio de vista quedan anotados por período.
    comEstado.ars.medirAhora.delete('mes');
    comEstado.ars.medirAhora.add('mes');
    out.trasMedir = comEstado.ars.medirAhora.has('mes');
    comEstado.ars.medirAhora.delete('mes');
    out.trasVolver = !comEstado.ars.medirAhora.has('mes');
    comEstado.ars.periodo = guardado;
    return out;
  });
  check(/31\/08\/2026 → 30\/09\/2026/.test(vista.cierre.rango) && /cierre del 30\/09\/2026/.test(vista.cierre.rango)
        && vista.cierre.guardado && vista.cierre.link,
        'el cierre manda: el título trae su tramo y los tiles son los guardados con el comentario',
        vista.cierre.rango);
  check(vista.vivo.tramoActual && vista.vivo.link && vista.vivo.calculado,
        'con el tramo actual el título lo dice y ofrece volver al cierre');
  check(vista.trasMedir && vista.trasVolver, 'el cambio de vista se recuerda por período');

  const sinRuta = await page.evaluate(async () => (await comFetchLargos(null, false)) === null);
  check(cad.largos.join(',') === 'mes,trimestre,anio' && cad.fuenteDia && cad.fuenteMes && cad.periodoMes === 'm',
        'cada período lee su archivo: el diario o el del mes',
        `largos: ${cad.largos.join(', ')}`);
  check(cad.vacioMes && cad.vacioSemana && cad.vacioDia,
        'sin comentario, cada período dice cuándo se publica y sólo el día ofrece el prompt');
  check(!/⚠/.test(cad.avisoMes) && !/⚠/.test(cad.avisoSemana) && /⚠/.test(cad.avisoDia),
        'una fecha anterior es aviso sólo en el día: en la semana y el mes es la cadencia');
  check(/tramo 31\/08\/2026 → 30\/09\/2026/.test(cad.avisoMes)
        && /cierre del 30\/09\/2026/.test(cad.avisoMes),
        'el comentario en cadencia muestra su cierre y el tramo que cubre');
  check(sinRuta, 'sin archivo de períodos largos no se pide nada y no se rompe');

  // El dato solo dice poco: la ficha trae contra qué compararlo. Volumen contra las
  // ruedas previas y las implícitas contra el REM, medidos y no buscados, para que
  // el comentario les dé contexto con números que el verificador puede chequear.
  console.log('\nComentario: referencias de volumen y REM');
  const ref = await page.evaluate(async () => {
    const out = {};
    // REM inventado: 2% mensual tres meses, dólar de 1000 a 1100 en tres meses y
    // un ancla en marzo. Los números cierran a mano.
    const rem = {
      relevamiento: '2026-08-31',
      ipc: [{ mes: '2026-09', v: 2 }, { mes: '2026-10', v: 2 }, { mes: '2026-11', v: 2 }],
      tcn: [{ mes: '2026-09', v: 1000 }, { mes: '2026-10', v: 1030 }, { mes: '2026-11', v: 1060 }, { mes: '2026-12', v: 1100 }],
      tamar: [{ mes: '2026-09', v: 24 }, { mes: '2026-10', v: 23.5 }, { mes: '2026-11', v: 23 }, { mes: '2026-12', v: 22 }],
      anclas: { tcn: { '2027-03': 1200 } },
    };
    const imp = [{ tenor: 90, inflaMensual: 1.8, deval: 30 }, { tenor: 180, inflaMensual: 1.7, deval: 40 }, { tenor: 270 }];
    const r = fichaRemCalc(rem, '2026-09-16', { fecha: '2026-09-15', v: 23.6 }, imp);
    out.sint = {
      infla90: r.tenores[0].infla && r.tenores[0].infla.mensual,
      difInfla90: r.tenores[0].difInflaMensualPp,
      deval90: r.tenores[0].deval && r.tenores[0].deval.anual,
      infla180: r.tenores[1].infla,
      deval180: r.tenores[1].deval && r.tenores[1].deval.anual,
      ancla180: r.tenores[1].deval && r.tenores[1].deval.conAncla,
      tamar: r.tamar.esperada.map(p => p.mes + '=' + p.v).join(' '),
    };
    const f = await fichaConstruir('dia', { soloArchivado: true, sinFX: true, sinExternos: true });
    if (!f) return { ...out, sinFicha: true };
    out.volRef = f.volumen.ref;
    out.vsRefOk = f.bloques.filter(b => b.volumen.vsRef != null)
      .every(b => Math.abs(b.volumen.vsRef - b.volumen.prom / b.volumen.ref) < 1e-9);
    out.conVsRef = f.bloques.filter(b => b.volumen.vsRef != null).length;
    // La app archiva fotos durante la rueda: en la primera hora, la última
    // rueda guardada es la de hoy y todavía no tiene monto.
    out.finHoy = f.fin === hoyAR();
    out.rem = !!(f.rem && f.rem.tenores[0].infla && isFinite(f.rem.tenores[0].infla.mensual));
    const t = fichaTexto(f);
    out.textoRem = t.includes('REFERENCIAS DEL REM');
    out.textoVol = t.includes('veces el promedio de las');
    out.limpio = !/undefined|NaN|null/.test(t);
    return out;
  });
  const s = ref.sint;
  check(Math.abs(s.infla90 - 2) < 1e-9 && Math.abs(s.difInfla90 + 0.2) < 1e-9,
        'REM: la inflación esperada es el promedio de los meses del plazo, y la diferencia contra la curva sale en pp',
        `${s.infla90} · dif ${s.difInfla90}`);
  check(Math.abs(s.deval90 - (Math.pow(1.1, 4) - 1) * 100) < 1e-9,
        'REM: la devaluación es el ritmo del propio REM, no contra el spot', String(s.deval90));
  check(s.infla180 === null && Math.abs(s.deval180 - 44) < 1e-9 && s.ancla180 === true,
        'REM: sin meses no se inventa, y con el ancla anual se completa y se marca',
        `infla180 ${s.infla180} · deval180 ${s.deval180} · ancla ${s.ancla180}`);
  check(s.tamar === '2026-09=24 2026-12=22', 'REM: el sendero de TAMAR corta donde el REM deja de cubrir', s.tamar);
  if (ref.sinFicha) omitir('referencias en la ficha real', 'no hay dos ruedas archivadas');
  else {
    if (!(ref.volRef > 0)) omitir('volumen contra las ruedas previas', 'no hay 20 ruedas previas con monto');
    else if (!ref.conVsRef && ref.finHoy) omitir('volumen contra las ruedas previas', 'la rueda de hoy recién empieza y todavía no tiene monto');
    else check(ref.vsRefOk && ref.conVsRef > 0 && ref.textoVol,
               'el volumen de cada curva se compara con su promedio de las ruedas previas', `${ref.conVsRef} curvas`);
    if (!ref.rem) omitir('implícitas contra el REM', 'rem.json no cargó');
    else check(ref.textoRem, 'la ficha trae las referencias del REM');
    check(ref.limpio, 'la ficha con referencias no tiene undefined, NaN ni null');
  }

  // TAMAR contra tasa fija. El núcleo, fijado con el TMF27 contra la T30A7 del
  // 01/10/2026; la LECAP par, interpolada entre las dos que rodean el vencimiento
  // o elegida a mano; la extrapolación, sólo cerca de la última LECAP; el precio
  // en dólares normalizado con el TC inicial, y los avisos.
  console.log('\nTAMAR contra tasa fija');
  const betf = await page.evaluate(() => {
    const out = {};
    const tirTF = (Math.pow(157.341 / 135.1, 365 / 210) - 1) * 100;
    const base = { precio: 123.9, tirTF, dias: 147, dias360: 373, transc: 161, proy: 88, temTransc: 0.026279, margen: 6.5 };
    const n = beTamarNucleo(base);
    out.fijo = { be: n.tamar_be_tna, vf: n.valor_final, vfViejo: 123.9 * Math.pow(157.341 / 135.1, 147 / 210) };
    // Más precio del TAMAR, más valor final: el breakeven sube.
    out.subeConPrecio = beTamarNucleo({ ...base, precio: 124 }).tamar_be_tna > n.tamar_be_tna;
    const guardado = JSON.parse(JSON.stringify(BETF_TF || {}));
    BETF_TF = {};
    TAMAR_DATA = TAMAR_BONDS.map(tamarEnrich);
    const liq = G_LIQ || addHabiles(TODAY, 1);
    const vivos = TAMAR_BONDS.filter(b => b.precio > 0 && b.vcto && diasACT(liq, parseDate(b.vcto)) > 0);
    const letras = beTamarLetras();
    const ultima = letras[letras.length - 1];
    const maxDias = ultima ? ultima.dias : 0;
    out.conPar = 0; out.interpolados = 0; out.errores = []; out.sensibles = 0;
    out.extrap = 0; out.extrapBien = true; out.lejos = 0; out.lejosBien = true;
    for (const b of vivos) {
      const res = beTamarCalcular(b.ticker);
      const dT = tamarEnrich(b).dias;
      if (dT > maxDias + BE_TAMAR_EXTRAP_MAX) { out.lejos++; if (!res.error) out.lejosBien = false; continue; }
      if (dT > maxDias) {
        out.extrap++;
        if (res.error || !res.extrapola || res.tfTicker !== ultima.ticker) out.extrapBien = false;
      }
      if (res.error) { out.errores.push(`${b.ticker}: ${res.error}`); continue; }
      out.conPar++;
      if (res.sensible) out.sensibles++;
      if (res.tfTickers.length === 2) {
        out.interpolados++;
        const [a, c] = res.tfTickers.map(t => letras.find(r => r.ticker === t));
        const lo = Math.min(a.tir, c.tir), hi = Math.max(a.tir, c.tir);
        if (!(a.dias < dT && dT <= c.dias)) out.errores.push(`${b.ticker}: ${a.ticker}/${c.ticker} no rodean ${dT} días`);
        if (!(res.tirTF >= lo - 1e-9 && res.tirTF <= hi + 1e-9)) out.errores.push(`${b.ticker}: TIR ${res.tirTF} fuera de [${lo}, ${hi}]`);
        // Elegir a mano el mismo par da lo mismo: la ponderación por cercanía es
        // la interpolación lineal.
        BETF_TF = { [b.ticker]: [...res.tfTickers] };
        const man = beTamarCalcular(b.ticker);
        BETF_TF = {};
        if (!(man.tfManual && Math.abs(man.tamar_be_tna - res.tamar_be_tna) < 1e-9))
          out.errores.push(`${b.ticker}: a mano con el mismo par da ${man.tamar_be_tna} contra ${res.tamar_be_tna}`);
      }
      // La sensibilidad es la del núcleo con un 0,1% más de precio.
      if (!(res.sens > 0) || res.sensible !== (Math.abs(res.sens) > BE_TAMAR_SENS_MAX))
        out.errores.push(`${b.ticker}: sensibilidad ${res.sens}`);
    }
    // A mano, un bono lejos se compara con cualquier LECAP, avisando la
    // extrapolación, y el detalle se abre desde la tabla.
    const lejano = vivos.map(b => ({ b, dT: tamarEnrich(b).dias }))
      .filter(x => x.dT > maxDias + BE_TAMAR_EXTRAP_MAX).pop();
    if (lejano && ultima) {
      BETF_TF = { [lejano.b.ticker]: [ultima.ticker] };
      const r = beTamarCalcular(lejano.b.ticker);
      out.aMano = { ticker: lejano.b.ticker,
        ok: !r.error && r.tfManual && r.extrapola && Math.abs(r.tirTF - ultima.tir) < 1e-9 };
      beTamarRecalc();
      betfAbrir(lejano.b.ticker);
      const det = document.getElementById('betf-m-detalle');
      out.modal = { detalle: !!(det && /valor final/.test(det.textContent) && /menos el margen/.test(det.textContent)),
        chips: document.querySelectorAll('#betf-m-chips button').length, letras: letras.length };
      betfCerrar();
      BETF_TF = {};
    }
    // El TC inicial: el mismo bono cotizado por lámina en dólares da lo mismo.
    const ref = vivos.find(b => (!b.tcInicial || b.tcInicial === 1) && !beTamarCalcular(b.ticker).error);
    if (ref) {
      const r0 = beTamarCalcular(ref.ticker);
      TAMAR_BONDS.push({ ...ref, ticker: 'ZZTC1', precio: ref.precio * 1500, tcInicial: 1500 });
      const r1 = beTamarCalcular('ZZTC1');
      TAMAR_BONDS = TAMAR_BONDS.filter(b => b.ticker !== 'ZZTC1');
      out.tc = { base: r0.tamar_be_tna, dolares: r1.tamar_be_tna };
    }
    // La tabla: un ⚠ por cada bono sensible, y un botón para elegir donde no hay número.
    beTamarRecalc();
    const tb = document.getElementById('be-tamar-tbody');
    const html = tb ? tb.innerHTML : '';
    out.avisos = (html.match(/⚠/g) || []).length;
    out.avisosBetr = (html.match(/despeje amplifica/g) || []).length;
    out.botonesElegir = (html.match(/elegir TF/g) || []).length;
    // Con número, las LECAP de abajo abren el selector, como los CER de la TAMAR
    // real: "auto" si las eligió la app.
    const conNumero = [...tb.querySelectorAll('tr')].filter(tr => tr.children[2] && /\d[.,]\d\d%/.test(tr.children[2].textContent));
    out.cambiar = { conNumero: conNumero.length, links: conNumero.filter(tr => [...tr.children[2].querySelectorAll('button')]
      .some(b => /betfAbrir/.test(b.getAttribute('onclick') || '') && !/%/.test(b.textContent) && /[A-Z]\d/.test(b.textContent))).length };
    // fmtP2 ya trae el %: sumarle otro en el texto lo duplicaba.
    out.textoLimpio = !/%%|% puntos/.test(html);
    out.sync = SUPA_USER_KEYS.includes(BETF_LS);
    BETF_TF = guardado; betfSaveLs(); beTamarRecalc();
    return out;
  });
  // cerca() se declara más abajo; acá todavía no existe.
  const cercaTF = (a, b, tol) => Math.abs(a - b) < (tol || 1e-6);
  check(cercaTF(betf.fijo.be, 24.62642179) && cercaTF(betf.fijo.vf, betf.fijo.vfViejo, 1e-9),
        'el núcleo contra tasa fija reproduce el TMF27 contra la T30A7, y una sola LECAP da lo mismo que antes',
        `${betf.fijo.be.toFixed(8)}%`);
  check(betf.subeConPrecio, 'con más precio del TAMAR el breakeven contra tasa fija sube');
  if (!betf.conPar) {
    omitir('la LECAP par se interpola entre las dos vecinas', 'ningún TAMAR tiene LECAP de su plazo');
  } else {
    check(betf.errores.length === 0,
          'la LECAP par se interpola entre las dos que rodean el vencimiento, a mano da lo mismo, y la sensibilidad es la del núcleo',
          `${betf.conPar} con par, ${betf.interpolados} interpolados · ` + betf.errores.slice(0, 3).join(' · '));
    check(betf.avisos - betf.avisosBetr === betf.sensibles,
          'la tabla avisa en cada bono muy sensible al precio',
          `${betf.avisos - betf.avisosBetr} avisos, ${betf.sensibles} sensibles`);
  }
  if (betf.cambiar && betf.cambiar.conNumero)
    check(betf.cambiar.links === betf.cambiar.conNumero,
          'con número, las LECAP de abajo abren el selector de tasa fija, como los CER de la TAMAR real', JSON.stringify(betf.cambiar));
  if (!betf.extrap) omitir('poco después de la última LECAP', 'ningún TAMAR vence en ese tramo');
  else check(betf.extrapBien, 'si vence poco después de la última LECAP, se usa esa plana y se avisa',
             `${betf.extrap} bono(s)`);
  if (!betf.lejos) omitir('lejos de la última LECAP', 'ningún TAMAR vence tan lejos');
  else check(betf.lejosBien && betf.botonesElegir >= betf.lejos,
             'más lejos no se extrapola solo: la tabla ofrece elegir la tasa fija',
             `${betf.lejos} lejos, ${betf.botonesElegir} botones`);
  if (!betf.aMano) omitir('la tasa fija elegida a mano', 'no hay un TAMAR lejos de la última LECAP');
  else {
    check(betf.aMano.ok, 'elegida a mano sirve cualquier LECAP, avisando la extrapolación', betf.aMano.ticker);
    check(betf.modal.detalle && betf.modal.chips === betf.modal.letras,
          'el detalle paso a paso se abre desde la tabla, con una opción por LECAP',
          JSON.stringify(betf.modal));
  }
  check(betf.sync, 'la elección de tasa fija viaja por usuario');
  check(betf.textoLimpio, 'los carteles de la tabla no repiten el %');
  if (!betf.tc) omitir('el TAMAR en dólares se normaliza con el TC inicial', 'no hay TAMAR con par de tasa fija');
  else check(cercaTF(betf.tc.base, betf.tc.dolares, 1e-9),
             'el TAMAR cotizado en dólares se normaliza con el TC inicial', JSON.stringify(betf.tc));

  // TAMAR real contra CER. Los dos casos están fijados con los números que se
  // verificaron a mano contra planilla, con los precios de esa rueda: si alguien
  // toca la fórmula, esto se cae.
  console.log('\nTAMAR real contra CER');
  const betr = await page.evaluate(() => {
    const out = {};
    // TTD26 contra TZXD6, 16/09/2026. Margen 0, así que la corrección por
    // inflación no cambia nada y la resta del margen es exacta por definición.
    const ttd = betrNucleo({
      cers: [{ ticker: 'TZXD6', vcto: '2026-12-15', vpv: 307.6960369012062, precio: 305.15, dias: 88, peso: 1 }],
      diasTamar: 88, precioTamar: 170.338, margen: 0,
      varCerTecnico: 1.5993417547087379, varCerTranscurrida: 1.6111796147340527,
      dias360Transc: 600, dias360Bono: 676, diasProy: 51, diasTransc: 402,
      temTranscurrida: 0.027420999203538576, inflaMensual: null,
    });
    out.ttd = { tem7: ttd.tem7 * 100, tna: ttd.tnaAprox * 100, tea: ttd.tea * 100, v5: ttd.valorSobreCer };
    // TML27 contra TZXM7 y TZXS7, mismos precios, con los pesos por cercanía de
    // vencimiento (34% y 66%) y 201 días a proyectar, ya con los feriados 2027.
    const base = {
      cers: [
        { ticker: 'TZXM7', vcto: '2027-03-31', vpv: 230.82257228520533, precio: 226.15, dias: 194, peso: 0.3387978142076503 },
        { ticker: 'TZXS7', vcto: '2027-09-30', vpv: 115.3434858477226, precio: 108.85, dias: 377, peso: 0.6612021857923497 },
      ],
      diasTamar: 315, precioTamar: 108.75, margen: 5.4,
      varCerTecnico: 1.0537124888307963, varCerTranscurrida: 1.0615117605705482,
      dias360Transc: 89, dias360Bono: 390, diasProy: 201, diasTransc: 63,
      temTranscurrida: 0.02391478917002976,
    };
    const iguales = betrNucleo({ ...base, cers: base.cers.map(c => ({ ...c, peso: 1 })), diasProy: 211, inflaMensual: null });
    out.tmlSimple = { tna: iguales.tnaAprox * 100 };
    const pond = betrNucleo({ ...base, diasProy: 211, inflaMensual: null });
    out.tmlPonderado = { tna: pond.tnaAprox * 100 };
    // Los feriados 2027 bajan los días a proyectar de 211 a 201.
    const con201 = betrNucleo({ ...base, cers: base.cers.map(c => ({ ...c, peso: 1 })), inflaMensual: null });
    out.tml201 = { tna: con201.tnaAprox * 100 };
    const conRem = betrNucleo({ ...base, inflaMensual: 0.017 });
    out.tmlRem = { tnaAprox: conRem.tnaAprox * 100, tnaReal: conRem.tnaReal * 100, exacta: conRem.exacta };
    // Pesos: con dos bonos, la inversa de la distancia es la interpolación lineal.
    const pesos = betrPesos([{ vcto: '2027-03-31' }, { vcto: '2027-09-30' }], '2027-07-30');
    const tot = pesos.reduce((s, c) => s + c.peso, 0);
    out.pesos = pesos.map(c => c.peso / tot);
    const exacto = betrPesos([{ vcto: '2027-07-30' }, { vcto: '2027-09-30' }], '2027-07-30');
    out.pesoExacto = exacto.map(c => c.peso);
    // Feriados 2027: sin ellos, cualquier cuenta de 2027 contaba días hábiles de más.
    out.feriados2027 = ['2027-01-01', '2027-02-08', '2027-03-25', '2027-06-21', '2027-07-09', '2027-10-11']
      .every(f => !esHabil(parseDate(f)));
    // Sin CER elegidos no hay número, y sin días a proyectar tampoco.
    out.sinCer = (betrNucleo({ ...base, cers: [] }) || {}).error;
    return out;
  });
  const cerca = (a, b, tol) => Math.abs(a - b) < (tol || 1e-6);
  check(cerca(betr.ttd.tem7, 0.28712983) && cerca(betr.ttd.tna, 3.44581521) && cerca(betr.ttd.tea, 3.50049485),
        'TTD26 contra TZXD6 reproduce los números verificados',
        `TEM ${betr.ttd.tem7.toFixed(8)}% · TNA ${betr.ttd.tna.toFixed(8)}% · TEA ${betr.ttd.tea.toFixed(8)}%`);
  check(cerca(betr.tmlSimple.tna, 2.04460118) && cerca(betr.tmlPonderado.tna, 2.34006046),
        'TML27: pesos iguales y pesos por plazo dan lo verificado',
        `iguales ${betr.tmlSimple.tna.toFixed(8)}% · ponderado ${betr.tmlPonderado.tna.toFixed(8)}%`);
  check(cerca(betr.tml201.tna, 2.08151923),
        'con los feriados de 2027 quedan 201 días a proyectar y TML27 da lo verificado',
        `${betr.tml201.tna.toFixed(8)}%`);
  check(betr.tmlRem.exacta && betr.tmlRem.tnaReal - betr.tmlRem.tnaAprox > 0.05
        && betr.tmlRem.tnaReal - betr.tmlRem.tnaAprox < 0.2,
        'la corrección por inflación saca el sesgo del margen, unos 0,1 puntos',
        `aprox ${betr.tmlRem.tnaAprox.toFixed(8)}% → exacta ${betr.tmlRem.tnaReal.toFixed(8)}%`);
  check(cerca(betr.pesos[0], 0.3387978142076503) && cerca(betr.pesos[1], 0.6612021857923497),
        'los pesos por cercanía son la interpolación lineal entre los dos CER',
        betr.pesos.map(p => p.toFixed(4)).join(' · '));
  check(betr.pesoExacto[0] === 1 && betr.pesoExacto[1] === 0,
        'con un CER del mismo vencimiento, ese se lleva todo');
  check(betr.feriados2027, 'el calendario tiene los feriados de 2027');
  check(/CER/.test(betr.sinCer || ''), 'sin bonos CER no se inventa un número', betr.sinCer);

  // Breakeven de inflación: la tasa fija al plazo del CER sale de interpolar las
  // dos LECAP que rodean su vencimiento, no de la primera que vence después.
  console.log('\nBreakeven de inflación: tasa fija interpolada');
  const beTF = await page.evaluate(() => {
    const out = {};
    const L = [{ ticker: 'A', dias: 50, tir: 25 }, { ticker: 'B', dias: 100, tir: 28 }, { ticker: 'C', dias: 200, tir: 30 }];
    const r = d => beTirTFAlPlazo(L, d);
    out.medio = r(75);        // a mitad entre A y B
    out.exacta = r(100);      // la misma B
    out.antes = r(20);        // antes de la primera: esa sola
    out.despues = r(250);     // después de la última: no hay par
    // Con una LECAP del mismo vencimiento, el núcleo da lo mismo que el método
    // anterior —estirar el rendimiento directo en forma lineal—, porque los días
    // coinciden. Números del TZXD6 contra la T15E7 del 08/10/2026.
    const dir = 161.1037734246615 / 151.04 - 1, dias = 98;
    const nuevo = beNucleo({ psCER: 310.35, tirTF: Math.pow(1 + dir, 365 / dias) - 1, diasCER: dias,
      cerIni: 271.04755550913, cerConocido: 854.45861540882, diasRestantes: 74 });
    const viejo = 310.35 * (1 + dir * dias / dias);
    out.mismoPar = nuevo ? Math.abs(nuevo.pfBE - viejo) : null;
    // En vivo: cada breakeven interpolado queda entre las dos LECAP vecinas.
    const letras = beTamarLetras();
    out.vivos = 0; out.interpolados = 0; out.errores = [];
    for (const c of beCandidatos()) {
      const res = beCalcular(c.ticker);
      if (!res || res.error) continue;
      out.vivos++;
      if (res.tfTickers.length === 2) {
        out.interpolados++;
        const [a, b] = res.tfTickers.map(t => letras.find(l => l.ticker === t));
        const lo = Math.min(a.tir, b.tir), hi = Math.max(a.tir, b.tir);
        if (!(a.dias < res.diasCER && res.diasCER <= b.dias)) out.errores.push(`${c.ticker}: ${a.ticker}/${b.ticker} no rodean ${res.diasCER}d`);
        if (!(res.tirTF >= lo - 1e-9 && res.tirTF <= hi + 1e-9)) out.errores.push(`${c.ticker}: TIR ${res.tirTF} fuera de [${lo}, ${hi}]`);
      }
    }
    return out;
  });
  check(Math.abs(beTF.medio.tir - 26.5) < 1e-9 && beTF.medio.tickers.join() === 'A,B',
        'la tasa fija al plazo del CER se interpola en días entre las dos LECAP vecinas', JSON.stringify(beTF.medio));
  check(beTF.exacta.tir === 28 && beTF.exacta.tickers.join() === 'B' && beTF.antes.tickers.join() === 'A' && beTF.despues === null,
        'con una LECAP del mismo plazo va esa; antes de la primera, la primera; después de la última, nada');
  check(beTF.mismoPar != null && beTF.mismoPar < 1e-9,
        'con una LECAP del mismo vencimiento el breakeven no cambia', String(beTF.mismoPar));
  if (!beTF.vivos) omitir('breakeven interpolado en vivo', 'ningún CER con LECAP de su plazo');
  else check(beTF.errores.length === 0, 'en vivo, cada breakeven interpolado queda entre sus dos LECAP',
             `${beTF.vivos} con par, ${beTF.interpolados} interpolados · ` + beTF.errores.slice(0, 3).join(' · '));

  // La referencia contra el REM se mide sobre la misma ventana que el breakeven:
  // los días de cada mes de IPC entre el último CER publicado y el fixing.
  console.log('\nBreakeven de inflación: la ventana contra el REM');
  const beVen = await page.evaluate(async () => {
    const out = {};
    // El TZXD6 del 08/10/2026: del 15/10 al 27/11 son 30 días de septiembre y 13
    // de octubre. El TZXA7, que fija el 16/04, tiene 2 días de marzo; el TZXY7,
    // que fija el 14/05, 30.
    const j = m => m.map(x => x.mes + ':' + x.dias).join(' ');
    out.d6 = j(beMesesVentana('2026-10-15', '2026-11-27'));
    out.a7 = beMesesVentana('2026-10-15', '2027-04-16').slice(-1)[0];
    out.y7 = beMesesVentana('2026-10-15', '2027-05-14').slice(-1)[0];
    // La columna IPC: el último mes que toma el fixing, con sus días sobre los
    // del mes en que ese IPC mueve el CER. Son los mismos que da la ventana
    // contada desde el 15/10, y no dependen del último CER publicado.
    const ult = h => beUltimoIpc({ ventana: { hasta: h } });
    out.ipc = { d6: ult('2026-11-27'), a7: ult('2027-04-16'), y7: ult('2027-05-14'), fin: ult('2026-12-14'), ini: ult('2026-11-15') };
    out.ipcVentana = ['2026-11-27', '2027-04-16', '2027-05-14'].every(h => {
      const v = beMesesVentana('2026-10-15', h).slice(-1)[0], u = ult(h);
      return v.mes === u.mes && v.dias === u.dias;
    });
    // Un sendero plano proyecta el mismo CER que la app: con el IPC de septiembre
    // en 2% y los 31 días de octubre, 30 días dan 1,02^(30/31).
    out.plano = beInflaVentana([{ mes: '2026-09', dias: 30 }], 30, () => 2);
    out.planoEsperado = (Math.pow(Math.pow(1.02, 30 / 31), 30.4 / 30) - 1) * 100;
    // En vivo: con el REM como fuente, el REM de la ventana es el CER proyectado
    // por la app hasta el fixing —la misma cuenta por dos caminos—.
    if (!REM_DATA || !REM_DATA.ipc || !CER_INDEX.length) return { ...out, sinRem: true };
    const prev = PROJ_FUENTE.infla;
    PROJ_FUENTE.infla = 'rem'; projRecalc();
    out.vivos = 0; out.errores = [];
    for (const c of beCandidatos()) {
      const r = beCalcular(c.ticker);
      if (!r || r.error || !r.rem) continue;
      out.vivos++;
      if (Math.abs(r.rem.mensual - r.promInfla) > 1e-9) out.errores.push(`${c.ticker}: REM ${r.rem.mensual} vs CER proyectado ${r.promInfla}`);
      if (r.ventana.meses.reduce((t, m) => t + m.dias, 0) !== r.diasRestantes) out.errores.push(`${c.ticker}: los días de la ventana no suman ${r.diasRestantes}`);
    }
    PROJ_FUENTE.infla = prev; projRecalc();
    // El detalle muestra la ventana.
    const r0 = beCandidatos().map(c => beCalcular(c.ticker)).find(r => r && !r.error);
    out.texto = r0 ? beVentanaTexto(r0) : '';
    // La tabla del Resumen: cada fila con su columna IPC, y es la del cálculo.
    // Bonos con breakeven: los más cortos ya tienen el fixing publicado. Y con
    // el Resumen a la vista, que si no la tabla no tiene ancho para medir.
    const guardado = [...(BE_BONOS || [])];
    BE_BONOS = beCandidatos().filter(c => { const r = beCalcular(c.ticker); return r && !r.error; }).slice(0, 3).map(c => c.ticker);
    switchSection('pesos'); switchTab('breakeven');
    await new Promise(r => setTimeout(r, 800));
    beRecalc();
    const ths = [...document.querySelectorAll('#be-tbody')].map(t => t.closest('table').querySelectorAll('thead th').length)[0];
    out.tabla = { ths, filas: [] };
    for (const tr of document.querySelectorAll('#be-tbody tr')) {
      const tds = tr.querySelectorAll('td');
      if (tds.length !== 6) continue;
      const tk = tds[0].querySelector('div') && tds[0].querySelector('div').textContent.trim();
      const u = beUltimoIpc(beCalcular(tk));
      out.tabla.filas.push({ tk, celda: tds[1].textContent.replace(/\s+/g, ' ').trim(), mes: u && u.mes, dias: u && u.dias, total: u && u.total });
    }
    // Con el ancho mínimo de la columna, la tabla entra entera: la columna corta
    // lo que se pasa, y sin esto el forward quedaba afuera.
    const col = document.getElementById('be-col1'), anchoPrevio = col.style.width;
    col.style.width = BE_COL1_MIN_UTIL + 'px';
    const tabla = document.querySelector('#be-tbody').closest('table');
    out.tabla.entra = tabla.scrollWidth <= col.clientWidth - 24 + 1;
    out.tabla.anchos = [tabla.scrollWidth, col.clientWidth];
    col.style.width = anchoPrevio;
    BE_BONOS = guardado; beRecalc();
    return out;
  });
  check(beVen.d6 === '2026-09:30 2026-10:13', 'la ventana cuenta los días de cada mes de IPC entre el último CER y el fixing', beVen.d6);
  check(beVen.a7.mes === '2027-03' && beVen.a7.dias === 2 && beVen.y7.mes === '2027-03' && beVen.y7.dias === 30,
        'un fixing del 16 tiene 2 días del último mes y uno del 14 tiene 30: ya no son el mismo "hasta marzo"',
        JSON.stringify({ a7: beVen.a7, y7: beVen.y7 }));
  check(beVen.ipc.d6.mes === '2026-10' && beVen.ipc.d6.dias === 13 && beVen.ipc.d6.total === 30 && !beVen.ipc.d6.completo
        && beVen.ipc.a7.mes === '2027-03' && beVen.ipc.a7.dias === 2 && beVen.ipc.y7.completo
        && beVen.ipc.fin.mes === '2026-10' && beVen.ipc.fin.completo && beVen.ipc.ini.mes === '2026-10' && beVen.ipc.ini.dias === 1
        && beVen.ipcVentana,
        'la columna IPC es el último mes de la ventana: el TZXD6 toma 13 de los 30 días de octubre y el TZXY7, marzo entero',
        JSON.stringify(beVen.ipc));
  check(Math.abs(beVen.plano - beVen.planoEsperado) < 1e-12, 'el REM de la ventana está en la misma unidad que el breakeven',
        `${beVen.plano} vs ${beVen.planoEsperado}`);
  if (beVen.sinRem) omitir('REM de la ventana en vivo', 'rem.json no cargó');
  else if (!beVen.vivos) omitir('REM de la ventana en vivo', 'ningún CER con breakeven');
  else {
    check(beVen.errores.length === 0, 'el REM de la ventana es el CER que proyecta la app con el REM, hasta el fixing',
          `${beVen.vivos} bonos · ` + beVen.errores.slice(0, 3).join(' · '));
    check(/→ .* días/.test(beVen.texto), 'el detalle muestra la ventana con los días de cada mes', beVen.texto);
    const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    const bien = f => f.mes && f.celda.startsWith(meses[+f.mes.slice(5, 7) - 1] + '-' + f.mes.slice(2, 4))
      && (f.dias >= f.total ? /completo/.test(f.celda) : f.celda.endsWith(`${f.dias}/${f.total} d`));
    check(beVen.tabla.ths === 6 && beVen.tabla.filas.length > 0 && beVen.tabla.filas.every(bien),
          'la tabla BE · Inflación muestra el último mes de IPC de cada bono',
          JSON.stringify(beVen.tabla).slice(0, 220));
    check(beVen.tabla.entra, 'con la columna IPC, la tabla entra en el ancho mínimo de la columna sin cortarse',
          beVen.tabla.anchos.join(' en '));
  }

  // El forward entre bonos: el cociente de los dos CER de breakeven entre sus
  // fixings, sin contar meses, con el REM del mismo tramo.
  console.log('\nBreakeven de inflación: forward entre fixings');
  const beFw = await page.evaluate(() => {
    const out = {};
    // Sintético: el anterior fija el 16/04 con CER de breakeven 1000 y éste el
    // 14/05 con 1015; son 28 días.
    const mk = (t, hasta, cer, rem, dR) => ({ ticker: t, res: { ventana: { hasta }, cerFinalBE: cer, ref: { mensual: rem, fuente: 'rem' }, diasRestantes: dR } });
    const a = mk('A', '2027-04-16', 1000, 1.6, 183), b = mk('B', '2027-05-14', 1015, 1.6, 211);
    const f = beForward(b, [a]);
    out.sint = f && { valor: f.valor, esperado: (Math.pow(1.015, 30.4 / 28) - 1) * 100, dias: f.dias,
      meses: f.meses.map(m => m.mes + ':' + m.dias).join(' '), rem: f.ref, corto: f.corto };
    // Mismo fixing: no hay forward; el primero tampoco.
    out.mismo = beForward(mk('C', '2027-04-16', 1001, 1.6, 183), [a]);
    out.primero = beForward(a, []);
    // En vivo, con todos los CER que tienen breakeven: la tabla trae la columna
    // y cada bono con un anterior de fixing distinto tiene forward.
    const guardado = BE_BONOS;
    BE_BONOS = beCandidatos().map(c => c.ticker);
    beRecalc();
    const res = BE_BONOS.map(t => ({ ticker: t, res: beCalcular(t) }))
      .sort((x, y) => String((CER_BONDS.find(b => b.ticker === x.ticker) || {}).vcto).localeCompare(String((CER_BONDS.find(b => b.ticker === y.ticker) || {}).vcto)));
    out.vivos = 0; out.faltan = [];
    res.forEach((it, i) => {
      if (!it.res || it.res.error) return;
      const hayPrev = res.slice(0, i).some(x => x.res && !x.res.error && x.res.ventana.hasta < it.res.ventana.hasta);
      if (!hayPrev) return;
      out.vivos++;
      if (!beForward(it, res.slice(0, i))) out.faltan.push(it.ticker);
    });
    const th = document.querySelector('#be-col1 table thead');
    out.columna = th ? /Fwd/.test(th.textContent) : false;
    out.celdas = [...document.querySelectorAll('#be-tbody tr')].filter(tr => tr.children.length === 6).length;
    BE_BONOS = guardado; beRecalc();
    return out;
  });
  check(beFw.sint && Math.abs(beFw.sint.valor - beFw.sint.esperado) < 1e-9 && beFw.sint.dias === 28
        && beFw.sint.meses === '2027-03:28',
        'el forward es el cociente de los dos CER de breakeven, mensualizado por los días entre fixings', JSON.stringify(beFw.sint));
  check(Math.abs(beFw.sint.rem - 1.6) < 1e-9 && !beFw.sint.corto,
        'con un REM parejo, el REM del tramo es ese mismo valor');
  check(beFw.mismo === null && beFw.primero === null, 'sin un fixing anterior distinto no hay forward');
  if (!beFw.vivos) omitir('forward en vivo', 'menos de dos CER con breakeven');
  else {
    check(beFw.faltan.length === 0, 'en vivo, cada bono con un fixing anterior tiene forward', beFw.faltan.join(', '));
    check(beFw.columna && beFw.celdas > 0, 'la tabla de breakeven muestra la columna del forward', `${beFw.celdas} filas`);
  }
  // El par con el BONTE al put: el TY30P cobra capital y cupón el 31/05/2027, el
  // día que vence el TZXY7. Su fila va debajo de la del TZXY7, que sigue con las
  // LECAP, con el mismo formato que las demás: el fixing y tu sendero, el IPC, el
  // breakeven con su tasa fija abajo, el REM, el forward y la ✕. Su breakeven usa
  // el pago único del BONTE sin interpolar; su forward sale del bono de arriba, y
  // el del bono siguiente, de la fila con LECAP.
  const bePar = await page.evaluate(async () => {
    const out = {};
    const tz = CER_BONDS.find(b => b.ticker === 'TZXY7'), ty = TF_CUPON.find(b => b.ticker === 'TY30P');
    const liq = G_LIQ || addHabiles(TODAY, 1);
    out.vigente = !!(tz && ty && fmtDate(liq) <= ty.put.aviso && tfcFlujos(ty, liq, true).length === 1);
    if (!out.vigente) return out;
    const p = beParesBonte('TZXY7');
    out.pares = p.map(x => x.ticker).join();
    out.otros = CER_BONDS.filter(b => b.ticker !== 'TZXY7' && b.vcto).filter(b => beParesBonte(b.ticker).length).map(b => b.ticker);
    out.precios = tz.precio > 0 && ty.precio > 0;
    if (!out.precios || !p.length) return out;
    const r = beCalcular('TZXY7', p[0]), r0 = beCalcular('TZXY7');
    out.exacto = !!(r && !r.error && r.tfTicker === 'TY30P put' && Math.abs(r.pfBE - bePrecioSucioCER(tz) * p[0].monto / ty.precio) < 1e-6);
    out.lecap = !!(r0 && !r0.error && r0.tfTicker !== 'TY30P put');
    const conBE = b => { const x = beCalcular(b.ticker); return b.precio > 0 && b.tipo !== 'cupon' && x && !x.error; };
    const ant = CER_BONDS.filter(b => b.vcto && b.vcto < tz.vcto && conBE(b)).sort((a, b) => a.vcto.localeCompare(b.vcto)).pop();
    const sig = CER_BONDS.filter(b => b.vcto > tz.vcto && conBE(b)).sort((a, b) => a.vcto.localeCompare(b.vcto))[0];
    const guardado = [...(BE_BONOS || [])];
    BE_BONOS = [ant, tz, sig].filter(Boolean).map(b => b.ticker);
    switchSection('pesos'); switchTab('breakeven'); beRecalc();
    const trs = [...document.querySelectorAll('#be-tbody tr')];
    const txt = el => el ? el.textContent.replace(/\s+/g, ' ').trim() : null;
    out.filas = trs.map(tr => (tr.classList.contains('be-par') ? 'par:' : '') + txt(tr.querySelector('td div')));
    const tp = trs.find(x => x.classList.contains('be-par')), tm = trs.find(x => !x.classList.contains('be-par') && txt(x.querySelector('td div')) === 'TZXY7');
    out.forma = tp && tm ? { celdas: tp.children.length, linea: txt(tp.children[0]) === txt(tm.children[0]), ipc: txt(tp.children[1]) === txt(tm.children[1]),
      be: txt(tp.children[2]), esperado: fmtP2(r.inflaBE) + ' TY30P put', cruz: !!tp.querySelector('button[onclick="beRemove(\'TZXY7\')"]') } : null;
    out.forma && (out.forma.ok = out.forma.celdas === 6 && out.forma.linea && out.forma.ipc && out.forma.be === out.forma.esperado && out.forma.cruz);
    const fwdDe = (tk, res, prev) => { const f = beForward({ ticker: tk, res }, prev ? [{ ticker: prev.ticker, res: beCalcular(prev.ticker) }] : []); return f ? fmtP2(f.valor) : null; };
    const celdaFwd = tr => tr ? txt(tr.children[4]) : null;
    out.fwd = { par: [celdaFwd(tp), ant ? fwdDe('TZXY7', r, ant) : null] };
    if (sig && out.lecap) {
      const ts = trs.find(x => txt(x.querySelector('td div')) === sig.ticker);
      out.fwd.sig = [celdaFwd(ts), fwdDe(sig.ticker, beCalcular(sig.ticker), { ticker: 'TZXY7' })];
    }
    const empieza = ([c, e]) => e == null ? true : !!(c && c.startsWith(e));
    out.fwd.ok = empieza(out.fwd.par) && (!out.fwd.sig || empieza(out.fwd.sig));
    BE_BONOS = guardado; beRecalc();
    return out;
  });
  if (!bePar.vigente) omitir('el par TZXY7 con el TY30P al put', 'pasó el aviso del put o al TY30P le queda más de un pago');
  else if (!bePar.precios) omitir('el par TZXY7 con el TY30P al put', 'sin precio del TZXY7 o del TY30P');
  else check(bePar.pares === 'TY30P put' && !bePar.otros.length && bePar.exacto && bePar.lecap
             && bePar.filas.indexOf('par:TZXY7') === bePar.filas.indexOf('TZXY7') + 1 && bePar.forma && bePar.forma.ok && bePar.fwd.ok,
             'BE · debajo del TZXY7, su breakeven contra el TY30P al put con el formato de las demás filas: el pago único del BONTE, y el forward del siguiente sigue con las LECAP',
             JSON.stringify(bePar));

  // Breakeven de devaluación de los dollar linked y el tablero del Resumen.
  console.log('\nBreakeven de devaluación y tablero del Resumen');
  const beDv = await page.evaluate(async () => {
    const out = {};
    // Si el precio es exactamente el A3500 de hoy descontado a la tasa fija, el
    // breakeven es cero; si la tasa fija sube, sube.
    const spot = 1500, d = 60, tir = 0.25;
    const precio = 100 * spot / Math.pow(1 + tir, d / 365);
    out.cero = beDevalNucleo({ precio, cf: 100, diasPago: d, tirTF: tir, spot, diasTC: d }).devalBE;
    out.sube = beDevalNucleo({ precio, cf: 100, diasPago: d, tirTF: 0.30, spot, diasTC: d }).devalBE > 0;
    // El REM interpola sus cierres de mes: en un cierre da ese nivel.
    if (REM_DATA && REM_DATA.tcn && REM_DATA.tcn.length > 1) {
      const p1 = REM_DATA.tcn[1];
      out.remCierre = { mes: p1.mes, nivel: p1.v, interp: remTCAl(proyUltDiaMes(p1.mes)) };
    }
    // En vivo: cada dollar linked con LECAP de su plazo tiene breakeven, y el
    // REM se compara con su propio ritmo, no desde el A3500 de hoy.
    out.filas = 0; out.conBE = 0; out.errores = [];
    for (const b of beDevalBonos()) {
      out.filas++;
      const r = beDevalCalcular(b);
      if (r.error) continue;
      out.conBE++;
      if (!isFinite(r.devalBE)) out.errores.push(`${b.ticker}: breakeven ${r.devalBE}`);
      if (r.rem != null) {
        const ritmo = (Math.pow(r.tcRem / r.tcRemHoy, 30.4 / r.diasTC) - 1) * 100;
        if (Math.abs(r.rem - ritmo) > 1e-9) out.errores.push(`${b.ticker}: REM ${r.rem} vs ritmo propio ${ritmo}`);
      }
    }
    out.duales = beDevalBonos().filter(b => TAMAR_BONDS.some(t => t.ticker === b.ticker)).length;
    switchSection('pesos'); switchTab('breakeven');
    await new Promise(r => setTimeout(r, 1500));
    beRefreshIfVisible();
    out.tablaDeval = (document.getElementById('be-deval-tbody') || {}).children ? document.getElementById('be-deval-tbody').children.length : 0;

    // FX breakeven: el oficial es el nivel del breakeven del dollar linked; MEP
    // y CCL, el de hoy llevado al pago con la tasa fija del plazo.
    out.fxNucleo = beFxNucleo(1000, 0.30, 365);
    out.fxErr = []; out.fxN = 0;
    for (const b of beDevalBonos()) {
      const r = beDevalCalcular(b);
      if (r.error) continue;
      const o = beFxDe(r, 'oficial');
      if (!o || Math.abs(o.nivel - r.tcBE) > 1e-9 || Math.abs(o.mensual - r.devalBE) > 1e-12) out.fxErr.push(`${b.ticker}: oficial ${o && o.nivel} vs ${r.tcBE}`);
      for (const ref of ['mep', 'ccl']) {
        const q = fxRef(fxCalc(fxLibro(1), null)[ref]), x = beFxDe(r, ref);
        if (!(q > 0)) continue;
        out.fxN++;
        const esp = q * Math.pow(1 + r.tirTF / 100, r.diasPago / 365);
        if (!x || x.error || Math.abs(x.nivel - esp) > 1e-9) out.fxErr.push(`${b.ticker} ${ref}: ${x && x.nivel} vs ${esp}`);
      }
    }
    const prevFx = BE_FX;
    beSetFx('mep');
    out.fxTh = document.getElementById('be-fx-th').textContent;
    out.fxSel = document.getElementById('be-fx-sel').value;
    out.fxCeldas = [...document.getElementById('be-deval-tbody').children].every(tr => tr.children.length === 4 || tr.children.length === 2);
    beSetFx(prevFx);
    out.fxSync = SUPA_USER_KEYS.includes(BE_FX_LS);
    return out;
  });
  check(Math.abs(beDv.cero) < 1e-9 && beDv.sube, 'el breakeven de devaluación es cero si el precio es el A3500 de hoy a la tasa fija, y sube con la tasa',
        String(beDv.cero));
  if (beDv.remCierre) check(Math.abs(beDv.remCierre.interp - beDv.remCierre.nivel) < 1e-9,
                            'el A3500 del REM en un cierre de mes es el nivel de ese mes', JSON.stringify(beDv.remCierre));
  if (!beDv.filas) omitir('breakeven de devaluación en vivo', 'sin dollar linked con precio');
  else {
    check(beDv.errores.length === 0 && beDv.duales === 0,
          'los dollar linked con LECAP de su plazo tienen breakeven, sin duales, y el REM va con su propio ritmo',
          `${beDv.conBE}/${beDv.filas} con breakeven · ` + beDv.errores.slice(0, 3).join(' · '));
    check(beDv.tablaDeval === beDv.filas, 'la tabla BE · Devaluación del Resumen tiene una fila por dollar linked', `${beDv.tablaDeval} filas`);
    check(beDv.fxErr.length === 0, 'FX breakeven: el oficial es el A3500 del breakeven del dollar linked, y MEP y CCL son el de hoy a la tasa fija del plazo',
          `${beDv.fxN} con MEP o CCL · ` + beDv.fxErr.slice(0, 3).join(' · '));
  }
  check(Math.abs(beDv.fxNucleo - 1300) < 1e-9 && beDv.fxTh === 'MEP' && beDv.fxSel === 'mep' && beDv.fxCeldas && beDv.fxSync,
        'el FX breakeven se elige entre oficial, MEP y CCL, la columna lo dice y la elección viaja por usuario',
        JSON.stringify({ n: beDv.fxNucleo, th: beDv.fxTh, sel: beDv.fxSel, celdas: beDv.fxCeldas, sync: beDv.fxSync }));

  // El tablero del Resumen: caución, inflación, TAMAR real y devaluación, cada
  // una con su ventana. Lo realizado sale de las series y lo proyectado, del
  // sendero de Proyecciones; las ventanas de inflación cortan en el último IPC
  // publicado y no dejan un mes afuera.
  console.log('\nTablero del Resumen');
  const tab = await page.evaluate(async () => {
    const out = { errores: [] };
    const err = m => out.errores.push(m);
    const cerca = (a, b, tol = 1e-9) => a != null && b != null && Math.abs(a - b) < tol;
    switchSection('pesos'); switchTab('breakeven');
    await new Promise(r => setTimeout(r, 800));
    beRefreshIfVisible();
    for (let i = 0; i < 40 && !TAB_CAU && !TAB_CAU_FALLO; i++) await new Promise(r => setTimeout(r, 500));
    const tb = document.getElementById('be-tablero');
    out.tarjetas = tb ? tb.children.length : 0;
    out.opciones = ['cau', 'infla', 'treal', 'deval'].map(k => { const s = document.getElementById('tab-n-' + k); return s ? s.options.length : 0; });

    if (tabMasMeses('2026-03-31', -1) !== '2026-02-28') err('un mes antes del 31/03 es el 28/02: ' + tabMasMeses('2026-03-31', -1));
    if (tabMasMeses('2026-10-12', 12) !== '2027-10-12') err('doce meses después del 12/10/26: ' + tabMasMeses('2026-10-12', 12));

    const filas = projCalcAcum();
    const k = filas.map(r => r.tipo).lastIndexOf('publicado');
    out.publicados = k + 1;
    const geo = xs => (Math.pow(xs.reduce((a, x) => a * (1 + x / 100), 1), 1 / xs.length) - 1) * 100;
    for (const n of [1, 3, 12]) {
      const i = tabInfla(n), r = tabTReal(n), d = tabDeval(n);
      if (k + 1 >= n) {
        const ult = filas.slice(k - n + 1, k + 1), proy = filas.slice(k + 1, k + 1 + n);
        if (!i.ult || !cerca(i.ult.v, geo(ult.map(x => x.inflaEfectiva)))) err(`inflación ${n}m realizada: ${i.ult && i.ult.v}`);
        if (!i.ult || i.ult.hasta !== filas[k].mes) err(`inflación ${n}m no corta en el último publicado`);
        if (!i.proy || !cerca(i.proy.v, geo(proy.map(x => x.inflaEfectiva)))) err(`inflación ${n}m proyectada: ${i.proy && i.proy.v}`);
        if (i.ult && i.proy && i.proy.desde !== proyMesAdd(i.ult.hasta, 1)) err(`inflación ${n}m deja un mes afuera: ${i.ult.hasta} → ${i.proy.desde}`);
        const porMes = new Map(PROJ_INFLACION.map(x => [x.mes, x]));
        if (i.proy && proy.some(x => porMes.get(x.mes) && porMes.get(x.mes).infla == null) && !/plano/.test(i.proy.fuente))
          err(`inflación ${n}m: un mes sin fuente tiene que decir plano (${i.proy.fuente})`);
        for (const [lado, x] of [['realizada', r.ult], ['proyectada', r.proy]]) {
          if (!x) { err(`TAMAR real ${n}m ${lado} vacía`); continue; }
          const ref = lado === 'realizada' ? i.ult : i.proy;
          if (x.desde !== ref.desde || x.hasta !== ref.hasta) err(`TAMAR real ${n}m ${lado}: otra ventana que la inflación`);
          const a = x.det.reduce((p, m) => p * (1 + tamarTEM(m.tna) / 100) / (1 + m.infla / 100), 1);
          if (!cerca(x.v, (Math.pow(a, 12 / n) - 1) * 100)) err(`TAMAR real ${n}m ${lado}: ${x.v}`);
          for (const m of x.det) if (m.mes < proyMesHoy() && !cerca(m.tna, tamarPromMes(m.mes))) err(`TAMAR real: ${m.mes} no usa la TAMAR publicada`);
        }
      }
      if (d.spot) {
        const hoy = fmtDate(TODAY);
        if (!d.ult || d.ult.f0 > tabMasMeses(hoy, -n)) err(`devaluación ${n}m: arranca después de la fecha pedida`);
        else if (!cerca(d.ult.v, (Math.pow(d.spot / d.ult.tc0, 30.4 / diasACT(parseDate(d.ult.f0), TODAY)) - 1) * 100)) err(`devaluación ${n}m realizada: ${d.ult.v}`);
        const f1 = tabMasMeses(hoy, n);
        if (!d.proy || d.proy.f1 !== f1 || !cerca(d.proy.tc1, dlkTCProy(f1)) ||
            !cerca(d.proy.v, (Math.pow(dlkTCProy(f1) / d.spot, 30.4 / diasACT(TODAY, parseDate(f1))) - 1) * 100))
          err(`devaluación ${n}m proyectada: ${d.proy && d.proy.v}`);
      }
    }
    out.spot = dlkTCHoy();

    out.cauFallo = !TAB_CAU;
    if (TAB_CAU) {
      for (const n of ['1s', '1m', '12m']) {
        const c = tabCaucion(n);
        const vals = [...TAB_CAU].filter(([f, v]) => f > c.desde && f <= fmtDate(TODAY) && v > 0).map(x => x[1]);
        if (!vals.length) { if (n !== '1s') err(`caución ${n}: sin ruedas`); continue; }
        if (!cerca(c.prom, vals.reduce((a, x) => a + x, 0) / vals.length)) err(`caución ${n}: ${c.prom}`);
        if (c.primera <= c.desde) err(`caución ${n}: entra una rueda de antes de la ventana`);
      }
      const a = tabCaucion('1m'), b = tabCaucion('12m');
      if (!(b.obs > a.obs)) err('caución: doce meses tienen más ruedas que uno');
    }

    // El desplegable cambia la ventana, queda guardado y no se rearma la tarjeta.
    const antes = localStorage.getItem(TAB_LS);
    const sel = document.getElementById('tab-n-infla');
    const subAntes = document.getElementById('tab-infla-s').textContent;
    sel.value = sel.value === '12' ? '1' : '12'; sel.dispatchEvent(new Event('change'));
    const elegido = sel.value;
    await new Promise(r => setTimeout(r, 100));
    out.subDespues = document.getElementById('tab-infla-s').textContent;
    out.cambia = out.subDespues !== subAntes;
    out.guardado = (JSON.parse(localStorage.getItem(TAB_LS) || '{}')).infla === elegido;
    out.mismoSelect = document.getElementById('tab-n-infla') === sel;
    beTableroRender();
    out.siguePuesto = document.getElementById('tab-n-infla').value === elegido;
    if (antes == null) localStorage.removeItem(TAB_LS); else localStorage.setItem(TAB_LS, antes);
    beTableroRender();
    out.texto = tb.innerText.replace(/\n/g, ' | ');
    out.sinBasura = !/undefined|NaN|null|Infinity/.test(out.texto);
    return out;
  });
  check(tab.tarjetas === 4 && tab.opciones.join() === '5,4,4,4',
        'el tablero tiene caución, inflación, TAMAR real y devaluación, cada una con su ventana',
        JSON.stringify({ tarjetas: tab.tarjetas, opciones: tab.opciones }));
  check(tab.errores.length === 0,
        'cada tarjeta es la cuenta de sus series: promedio geométrico, la TAMAR publicada y el sendero de Proyecciones',
        tab.errores.slice(0, 4).join(' · ') || `${tab.publicados} IPC publicados · A3500 ${tab.spot}`);
  if (tab.cauFallo) omitir('promedio de la caución', 'el BCRA no devolvió la serie de pases ahora');
  check(tab.cambia && tab.guardado && tab.mismoSelect && tab.siguePuesto,
        'el desplegable cambia la ventana, se guarda y sobrevive al repintado',
        JSON.stringify({ cambia: tab.cambia, guardado: tab.guardado, mismo: tab.mismoSelect, sigue: tab.siguePuesto }));
  check(tab.sinBasura, 'el tablero no muestra undefined, NaN ni null', tab.texto.slice(0, 160));

  // Los grises de texto se tienen que leer: 4,5:1 contra el fondo y las dos
  // superficies en los tres temas, que es el mínimo para texto chico. El gris
  // tenue de antes daba 2,2:1 en el tema oscuro. Los ejes de los gráficos usan
  // el mismo gris del tema.
  const contraste = await page.evaluate(() => {
    const lum = hex => {
      const h = hex.replace('#', '');
      return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
        .map(c => c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
        .reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0);
    };
    const cr = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const previo = localStorage.getItem('bonosAR_theme') || 'dark';
    const out = { peor: {}, ejes: {} };
    for (const t of ['dark', 'mid', 'light']) {
      setTheme(t);
      const cs = getComputedStyle(document.body), v = k => cs.getPropertyValue(k).trim();
      let peor = Infinity;
      for (const txt of ['--text2', '--text3']) for (const f of ['--bg', '--surface', '--surface2']) peor = Math.min(peor, cr(v(txt), v(f)));
      out.peor[t] = +peor.toFixed(2);
      out.ejes[t] = colGris() === v('--text3') && Chart.defaults.color === v('--text3');
    }
    setTheme(previo);
    return out;
  });
  check(Object.values(contraste.peor).every(x => x >= 4.5) && Object.values(contraste.ejes).every(Boolean),
        'los grises de texto se leen en los tres temas, y los ejes de los gráficos usan el del tema',
        JSON.stringify(contraste));

  // En el tema claro la sección elegida (AR · USD · Crédito USD · Crédito $) va en una pastilla
  // con el acento: antes era un verde oscuro casi igual al de las otras.
  // El color pasa con transición: se lee después de que termina.
  const logoPrevio = await page.evaluate(() => { const p = localStorage.getItem('bonosAR_theme') || 'dark'; setTheme('light'); return p; });
  await page.waitForTimeout(400);
  const logo = await page.evaluate(previo => {
    const a = document.querySelector('.logo-seg.active'), o = document.querySelector('.logo-seg:not(.active)');
    const r = a && o ? { fondoActivo: getComputedStyle(a).backgroundColor, fondoOtro: getComputedStyle(o).backgroundColor,
      colorActivo: getComputedStyle(a).color, colorOtro: getComputedStyle(o).color } : null;
    setTheme(previo);
    return r;
  }, logoPrevio);
  check(logo && logo.fondoActivo !== 'rgba(0, 0, 0, 0)' && logo.fondoOtro === 'rgba(0, 0, 0, 0)' && logo.colorActivo !== logo.colorOtro,
        'tema claro: la sección elegida del encabezado va en una pastilla y se distingue de las otras', JSON.stringify(logo));

  // El tamaño de letra: A+ escala la letra chica de la página y la de los ejes
  // de un gráfico abierto, y volver a A los deja como estaban.
  const letra = await page.evaluate(() => {
    const px = () => { const d = document.createElement('span'); d.style.fontSize = 'var(--fs10)'; document.body.appendChild(d); const v = parseFloat(getComputedStyle(d).fontSize); d.remove(); return v; };
    const g = Object.values(Chart.instances || {}).find(c => c.options && c.options.scales && c.options.scales.x);
    const eje = () => g ? g.options.scales.x.ticks.font.size : null;
    const antes = { px: px(), eje: eje() };
    setLetra('grande');
    const grande = { px: px(), eje: eje(), activo: document.getElementById('letra-btn-grande').classList.contains('active') };
    setLetra('normal');
    const vuelta = { px: px(), eje: eje() };
    return { antes, grande, vuelta, guardado: localStorage.getItem('bonosAR_letra') };
  });
  check(Math.abs(letra.antes.px - 12) < 0.01 && Math.abs(letra.grande.px - 13.8) < 0.01 && letra.grande.activo
        && (letra.antes.eje == null || Math.abs(letra.grande.eje - letra.antes.eje * 1.15) < 0.11) && letra.vuelta.px === letra.antes.px
        && letra.vuelta.eje === letra.antes.eje && letra.guardado === 'normal',
        'el tamaño de letra escala la página y los gráficos, y vuelve', JSON.stringify(letra));

  // El BCRA a veces no contesta. Cada página se reintenta con más espera, una
  // página que falta en el medio no deja una serie a medias, y sin respuesta
  // queda la serie guardada con un aviso arriba que se va cuando contesta. Se
  // simula con un fetch falso para el CER; todo lo demás va a la red de verdad.
  console.log('\nSeries del BCRA sin respuesta');
  const bcra = await page.evaluate(async () => {
    const out = {};
    const copia = CER_INDEX.slice();
    if (copia.length < 100) return { sinCer: true };
    const fetchReal = window.fetch, esperas = BCRA_ESPERAS;
    const cacheReal = localStorage.getItem(CER_CACHE_KEY);
    BCRA_ESPERAS = [200, 200, 200];
    const respuesta = (filas, total) => new Response(JSON.stringify({
      status: 200, metadata: { resultset: { count: total } }, results: [{ idVariable: 30, detalle: filas }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    // La app pide primero directo a la API del BCRA y, si no contesta, por el
    // Worker: el simulacro corta los dos caminos.
    const esDirecto = u => /api\.bcra\.gob\.ar\/estadisticas\/v4\.0\/Monetarias\/30\?/.test(String(u));
    const esWorker = u => /workers\.dev\/cer\?id=30&/.test(String(u));
    const esCer = u => esDirecto(u) || esWorker(u);
    const url = `${WORKER_URL}?id=30&desde=2002-01-01&limit=3000&offset=0`;
    try {
      // Directo no contesta, y por el Worker dos fallas y a la tercera contesta;
      // con todo caído, un intento directo y tres por el Worker, y lanza.
      let n = 0, nd = 0;
      window.fetch = (u, o) => esDirecto(u) ? (nd++, Promise.reject(new TypeError('red')))
        : esWorker(u) ? (++n < 3 ? Promise.reject(new TypeError('red')) : Promise.resolve(respuesta(copia, copia.length))) : fetchReal(u, o);
      const p = await bcraPedirPagina(url);
      out.reintenta = nd === 1 && n === 3 && p.results.length === copia.length;
      n = 0; nd = 0;
      window.fetch = (u, o) => esDirecto(u) ? (nd++, Promise.reject(new TypeError('red'))) : esWorker(u) ? (n++, Promise.reject(new TypeError('red'))) : fetchReal(u, o);
      try { await bcraPedirPagina(url); out.lanza = false; } catch (e) { out.lanza = nd === 1 && n === 3 && /no respondió/.test(e.message); }
      // Si el directo contesta, el Worker ni se pide.
      n = 0; nd = 0;
      window.fetch = (u, o) => esDirecto(u) ? (nd++, Promise.resolve(respuesta(copia, copia.length))) : esWorker(u) ? (n++, Promise.reject(new TypeError('red'))) : fetchReal(u, o);
      const pd = await bcraPedirPagina(url);
      out.directo = nd === 1 && n === 0 && pd.results.length === copia.length;

      // La primera página llega y la segunda no: ni serie a medias ni guardada.
      window.fetch = (u, o) => esCer(u)
        ? (/offset=0(&|$)/.test(String(u)) ? Promise.resolve(respuesta(copia.slice(0, 3000), copia.length)) : Promise.reject(new TypeError('red')))
        : fetchReal(u, o);
      await cerFetchIndex(true);
      out.sinMedias = CER_INDEX.length === copia.length && localStorage.getItem(CER_CACHE_KEY) === cacheReal;

      // Abre con la guardada vencida y el BCRA no contesta: se pinta la guardada
      // antes de pedir, queda con el aviso de qué día es y se reintenta sola.
      const viejo = Date.now() - 3 * 24 * 3600 * 1000;
      localStorage.setItem(CER_CACHE_KEY, JSON.stringify({ ts: viejo, data: copia }));
      CER_INDEX = [];
      window.fetch = (u, o) => esCer(u) ? Promise.reject(new TypeError('red')) : fetchReal(u, o);
      const pendiente = cerFetchIndex();
      out.alAbrir = CER_INDEX.length === copia.length;
      await pendiente;
      const av = document.getElementById('bcra-aviso');
      out.aviso = av && av.style.display !== 'none' ? av.textContent : null;
      out.avisoFecha = !!out.aviso && out.aviso.includes('CER del ' + bcraFechaHora(viejo).slice(0, 5));
      out.reintento = !!BCRA_TIMERS.cer;
      out.siguen = CER_INDEX.length === copia.length;

      // Contesta: el aviso se va y deja de reintentar.
      window.fetch = (u, o) => esCer(u) ? Promise.resolve(respuesta(copia, copia.length)) : fetchReal(u, o);
      await cerFetchIndex(true);
      out.vuelve = !BCRA_ESTADO.cer && !BCRA_TIMERS.cer && av.style.display === 'none' && CER_INDEX.length === copia.length;
    } finally {
      window.fetch = fetchReal; BCRA_ESPERAS = esperas;
      clearTimeout(BCRA_TIMERS.cer); delete BCRA_TIMERS.cer; delete BCRA_ESTADO.cer; bcraAvisoPintar();
      CER_INDEX = copia;
      if (cacheReal != null) localStorage.setItem(CER_CACHE_KEY, cacheReal);
    }
    return out;
  });
  if (bcra.sinCer) omitir('series del BCRA sin respuesta', 'no hay CER cargado para simularlo');
  else {
    check(bcra.reintenta && bcra.lanza, 'cada página del BCRA se pide hasta tres veces, y si no contesta falla en vez de cortar la serie',
          JSON.stringify({ reintenta: bcra.reintenta, lanza: bcra.lanza }));
    check(bcra.directo, 'la página se pide directo a la API del BCRA, y el Worker sólo si eso no contesta');
    check(bcra.sinMedias, 'una página que falta en el medio no deja la serie a medias ni la guarda');
    check(bcra.alAbrir && bcra.siguen && bcra.avisoFecha && bcra.reintento,
          'sin respuesta del BCRA queda la serie guardada aunque esté vencida, con el aviso de qué día es, y se reintenta sola',
          bcra.aviso || JSON.stringify(bcra));
    check(bcra.vuelve, 'cuando el BCRA contesta, el aviso se va');
  }

  // Un 0 en la TAMAR, el CER o el A3500 nunca es dato: no entra ni desde el
  // BCRA ni desde la copia guardada, que si no lo mostraba como último dato.
  const ceros = await page.evaluate(async () => {
    const out = {};
    const l = bcraLimpiar([{ fecha: 'a', valor: 0 }, { fecha: 'b', valor: 24.6 }, { fecha: 'c', valor: -1 }, { fecha: 'd', valor: NaN }, null]);
    out.limpia = l.length === 1 && l[0].fecha === 'b';
    const copia = TAMAR_INDEX.slice();
    if (copia.length < 20) return { ...out, sinTamar: true };
    const ultima = copia[copia.length - 1];
    const conCero = copia.concat([{ fecha: fmtDate(new Date(parseDate(ultima.fecha).getTime() + 3 * 86400000)), valor: 0 }]);
    const cacheReal = localStorage.getItem(TAMAR_CACHE_KEY), fetchReal = window.fetch;
    try {
      // Desde el BCRA: llega la serie con un 0 al final.
      window.fetch = (u, o) => /workers\.dev\/cer\?id=44&|api\.bcra\.gob\.ar\/estadisticas\/v4\.0\/Monetarias\/44\?/.test(String(u))
        ? Promise.resolve(new Response(JSON.stringify({ status: 200, metadata: { resultset: { count: conCero.length } },
            results: [{ idVariable: 44, detalle: conCero.slice().reverse() }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        : fetchReal(u, o);
      await tamarFetchIndex(true);
      const s1 = [...TAMAR_INDEX].sort((a, b) => a.fecha.localeCompare(b.fecha));
      out.desdeBcra = s1.every(x => x.valor > 0) && s1[s1.length - 1].fecha === ultima.fecha;
      // Desde la copia guardada: una que ya tenía el 0.
      window.fetch = fetchReal;
      localStorage.setItem(TAMAR_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: conCero }));
      TAMAR_INDEX = [];
      await tamarFetchIndex();
      out.desdeCopia = TAMAR_INDEX.length === copia.length && TAMAR_INDEX.every(x => x.valor > 0);
    } finally {
      window.fetch = fetchReal; TAMAR_INDEX = copia;
      if (cacheReal != null) localStorage.setItem(TAMAR_CACHE_KEY, cacheReal);
      try { tamarRenderIndexStrip(); proyInvalidar(); } catch (e) {}
    }
    return out;
  });
  check(ceros.limpia, 'un cero o un negativo no es dato en las series del BCRA');
  if (ceros.sinTamar) omitir('TAMAR en cero', 'la serie de TAMAR no cargó');
  else check(ceros.desdeBcra && ceros.desdeCopia, 'una TAMAR en 0 no queda como último dato, ni desde el BCRA ni desde la copia guardada',
             JSON.stringify(ceros));

  // El IPC nuevo no espera a que venza la caché: del 10 en adelante, si el CER
  // guardado no llega al 15 del mes siguiente, se vuelve a pedir.
  const ipc = await page.evaluate(async () => {
    const f = (ult, y, m, d) => cerEsperaIpc([{ fecha: ult, valor: 1 }], new Date(y, m - 1, d));
    const out = {
      antesDel10: f('2026-10-15', 2026, 10, 9) === false,
      faltaElNuevo: f('2026-10-15', 2026, 10, 14) === true,
      yaLlego: f('2026-11-15', 2026, 10, 14) === false,
      principioDeMes: f('2026-11-15', 2026, 11, 5) === false,
      diciembre: f('2026-12-15', 2026, 12, 20) === true && f('2027-01-15', 2026, 12, 20) === false,
    };
    // Con la caché recién guardada pero corta, cerFetchIndex va a la red.
    const copia = CER_INDEX.slice();
    if (copia.length < 100 || !cerEsperaIpc(copia.slice(0, -40)) ) return { ...out, sinRed: true };
    const cacheReal = localStorage.getItem(CER_CACHE_KEY), fetchReal = window.fetch;
    let pidio = false;
    try {
      localStorage.setItem(CER_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: copia.slice(0, -40) }));
      CER_INDEX = [];
      window.fetch = (u, o) => {
        if (/workers\.dev\/cer\?id=30&|api\.bcra\.gob\.ar\/estadisticas\/v4\.0\/Monetarias\/30\?/.test(String(u))) {
          pidio = true;
          return Promise.resolve(new Response(JSON.stringify({ status: 200, metadata: { resultset: { count: copia.length } },
            results: [{ idVariable: 30, detalle: copia }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return fetchReal(u, o);
      };
      await cerFetchIndex();
      out.vaALaRed = pidio && CER_INDEX.length === copia.length;
    } finally {
      window.fetch = fetchReal; CER_INDEX = copia;
      if (cacheReal != null) localStorage.setItem(CER_CACHE_KEY, cacheReal);
    }
    return out;
  });
  check(ipc.antesDel10 && ipc.faltaElNuevo && ipc.yaLlego && ipc.principioDeMes && ipc.diciembre,
        'del 10 en adelante, un CER guardado que no llega al 15 del mes siguiente se da por viejo', JSON.stringify(ipc));
  if (ipc.sinRed) omitir('el CER guardado corto va a la red', 'antes del 10 del mes la regla no aplica');
  else check(ipc.vaALaRed, 'con el CER guardado corto, la app lo vuelve a pedir aunque tenga menos de 23 horas');

  // Modelos de curva: cada uno recupera su propia forma, el mejor ajuste elige
  // el verdadero, la banda es de ±1σ y el selector repinta los gráficos.
  console.log('\nModelos de curva');
  const cur = await page.evaluate(async () => {
    const out = {};
    const xs = [10, 25, 50, 90, 140, 200, 280, 400];
    const de = f => xs.map(x => ({ x, y: f(x) }));
    const lo = 10, hi = 400, tau = lo * Math.pow(hi / lo, 20 / 40);
    const g1 = x => (1 - Math.exp(-x / tau)) / (x / tau), g2 = x => g1(x) - Math.exp(-x / tau);
    const formas = {
      log: x => 3 + 2 * Math.log(x),
      raiz: x => 1 + 0.5 * Math.sqrt(x),
      lineal: x => 2 + 0.01 * x,
      cuad: x => 1 + 0.5 * Math.log(x) + 0.1 * Math.log(x) ** 2,
      ns: x => 5 - 2 * g1(x) + g2(x),
    };
    out.recupera = {}; out.auto = {};
    for (const [m, f] of Object.entries(formas)) {
      const aj = curvaAjustar(de(f), m);
      out.recupera[m] = aj ? aj.sse < 1e-9 && Math.abs(aj.f(120) - f(120)) < 1e-6 : false;
      const au = curvaAjustar(de(f), 'auto');
      out.auto[m] = au ? au.modelo : null;
    }
    // La banda: ±σ de los residuos, sólo si se pide.
    const ruido = xs.map((x, i) => ({ x, y: formas.log(x) + (i % 2 ? 0.1 : -0.1) }));
    const aj = curvaAjustar(ruido, 'log');
    const prev = { ...CURVA_PREF };
    CURVA_PREF.banda = true;
    const con = curvaDatasets(aj, xs, { color: '#fff' });
    CURVA_PREF.banda = false;
    const sin = curvaDatasets(aj, xs, { color: '#fff' });
    CURVA_PREF.banda = prev.banda;
    out.banda = { con: con.lista.length, sin: sin.lista.length, relleno: con.banda[1] && con.banda[1].fill,
      ancho: con.banda.length ? con.banda[0].data[5].y - con.lista[0].data[5].y : null, sigma: aj.sigma };
    out.vacia = curvaDatasets(null, xs, {}).lista.length === 1;
    // El selector: repetido en cada gráfico, sincronizado, y repinta.
    switchSection('pesos'); switchTab('lecap');
    await new Promise(r => setTimeout(r, 1500));
    curvaSetModelo('lineal');
    const sels = [...document.querySelectorAll('[data-curva-sel] select')];
    out.selectores = sels.length;
    out.sincronizados = sels.every(x => x.value === 'lineal');
    const tr = typeof curveChart !== 'undefined' && curveChart ? curveChart.data.datasets.find(d => d.curvaInfo) : null;
    if (tr && tr.data.length > 3) {
      const d = tr.data;
      const pend = (d[2].y - d[1].y) / (d[2].x - d[1].x), pend2 = (d[d.length - 1].y - d[d.length - 2].y) / (d[d.length - 1].x - d[d.length - 2].x);
      out.recta = Math.abs(pend - pend2) < 1e-3 * Math.max(1, Math.abs(pend));
      out.info = (document.querySelector('[data-curva-sel="tf"] .curva-info') || {}).textContent || '';
    }
    curvaSetModelo(prev.modelo || 'log');
    out.sync = SUPA_USER_KEYS.includes(CURVA_LS);
    return out;
  });
  check(Object.values(cur.recupera).every(Boolean), 'cada modelo de curva recupera su propia forma', JSON.stringify(cur.recupera));
  check(Object.entries(cur.auto).every(([m, a]) => a === m), 'el mejor ajuste elige el modelo que generó los puntos', JSON.stringify(cur.auto));
  check(cur.banda.con === 3 && cur.banda.sin === 1 && cur.banda.relleno === '-1' && Math.abs(cur.banda.ancho - cur.banda.sigma) < 1e-3 && cur.vacia,
        'la banda es de ±1σ de los residuos y se puede sacar', JSON.stringify(cur.banda));
  check(cur.selectores >= 8 && cur.sincronizados, 'el selector de curva está en cada gráfico y sincronizado', `${cur.selectores} selectores`);
  if (cur.recta == null) omitir('el selector repinta la curva de tasa fija', 'sin LECAP con precio');
  else check(cur.recta && /Lineal/.test(cur.info), 'el selector repinta la curva de tasa fija con el modelo elegido', cur.info);
  check(cur.sync, 'la preferencia de curva viaja por usuario');

  // Desde el 23/12/2026 los gráficos de pesos van por duration modificada, como
  // los de dólares: cada punto en la MD de su bono, a la tasa que se grafica.
  console.log('\nGráficos de pesos por duration modificada');
  const gmd = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const titulo = ch => ch ? ch.options.scales.x.title.text : null;
    const cerca = (a, b) => isFinite(a) && isFinite(b) && Math.abs(a - b) < 1e-9;
    const out = {};
    switchSection('pesos'); switchTab('lecap'); await espera(1200); renderChart();
    const letras = curveChart ? curveChart.data.datasets[0].data : [];
    const conMd = DATA.filter(r => r.modDuration > 0 && r.precio != null && r.dias > 0);
    out.tf = { titulo: titulo(curveChart), n: letras.length,
      ok: conMd.length > 0 && conMd.every(r => letras.some(p => cerca(p.x, r.modDuration))) };
    switchTab('cer'); await espera(1500); cerRenderTabChart();
    const pc = cerTabChart ? cerTabChart.data.datasets[1].data : [];
    const mdCer = p => { const b = CER_BONDS.find(x => x.ticker === p.ticker), e = b && cerEnrich(b); return e ? e.modDuration : null; };
    const malCer = pc.filter(p => !(cerca(p.x, mdCer(p)) && p.dias > 0));
    out.cer = { titulo: titulo(cerTabChart), n: pc.length, ok: pc.length > 0 && !malCer.length,
      mal: malCer.slice(0, 3).map(p => ({ t: p.ticker, x: p.x, md: mdCer(p), dias: p.dias })) };
    switchTab('tamar'); await espera(1500); tamarRenderTabChart();
    const pt = tamarTabChart ? tamarTabChart.data.datasets[1].data : [];
    out.tamar = { titulo: titulo(tamarTabChart), n: pt.length,
      ok: pt.length > 0 && pt.every(p => { const r = TAMAR_DATA.find(x => x.ticker === p.ticker); return !!r && cerca(p.x, r.modDuration); }) };
    switchTab('dlk'); await espera(1500); dlkRenderTabChart();
    const pd = dlkTabChart ? dlkTabChart.data.datasets[1].data : [];
    out.dlk = { titulo: titulo(dlkTabChart), n: pd.length,
      ok: pd.length > 0 && pd.every(p => { const r = DLK_DATA.find(x => x.ticker === p.ticker); return !!r && r.durMac > 0 && cerca(p.x, r.durMac / (1 + r.tir / 100)); }) };
    // La matriz de forwards, en pesos y en dólares: ordenada y con su columna por
    // MD; el forward sigue con los años (o la Macaulay), que van en el globo.
    const colMd = sel => { const t = document.querySelector(sel + ' table'), cs = t ? [...t.querySelectorAll('tbody tr')].map(tr => tr.children[2]) : [];
      return { th: t ? t.querySelectorAll('thead th')[2].textContent : null, n: cs.length, cs,
        orden: cs.map(c => parseFloat(c.textContent.replace(',', '.'))).every((v, i, a) => i === 0 || v >= a[i - 1]) }; };
    switchTab('lecap'); await espera(800);
    const vT = calcEstado('lecap').vista;
    calcPanelVista('lecap', 'fwd'); await espera(400);
    const fT = colMd('#calc-fwd-lecap');
    out.fwd = { th: fT.th, n: fT.n, orden: fT.orden, anios: fT.cs.every(c => /con los que se calcula el forward/.test(c.title)) };
    calcPanelVista('lecap', vT);
    switchSection('usd'); switchUsdTab('usd-bonares'); await espera(1500);
    const vU = calcEstado('usd-bonares').vista;
    calcPanelVista('usd-bonares', 'fwd'); await espera(400);
    const fU = colMd('#calc-fwd-usd-bonares');
    out.fwdUsd = { th: fU.th, n: fU.n, orden: fU.orden, mac: fU.cs.every(c => /Macaulay/.test(c.title)) };
    calcPanelVista('usd-bonares', vU);
    switchSection('pesos');
    // Resumen: con el CER en tasa nominal, su MD sale de la TIR proyectada, así
    // cae junto a la LECAP del mismo plazo.
    switchTab('breakeven'); await espera(2000);
    const tipos = new Set(beChartTFSelectedTipos);
    beChartTFSelectedTipos = new Set(['tf', 'cer']); beRenderChartTF();
    const dsT = beChartTF ? beChartTF.data.datasets : [];
    const de = l => (dsT.find(d => d.label === l) || { data: [] }).data;
    const lec = de('tf').filter(p => LECAPS.some(b => b.ticker === p.ticker)), cerN = de('cer');
    out.resumen = { titulo: titulo(beChartTF), cerTitulo: titulo(beChartCER), lec: lec.length, cer: cerN.length,
      lecOk: lec.every(p => { const c = calcLecap(LECAPS.find(b => b.ticker === p.ticker)); return !!c && cerca(p.x, c.dias / 365 / (1 + c.tir / 100)); }),
      cerOk: cerN.every(p => { const e = cerEnrich(CER_BONDS.find(b => b.ticker === p.ticker)); return !!e && cerca(p.x, e.duration / (1 + e.tirProy / 100)); }) };
    beChartTFSelectedTipos = tipos; beRenderChartTF();
    // Curvas: la MD que guarda el archivo.
    switchTab('curvas-ars'); await espera(3500);
    const c2 = curvasArsChart ? curvasArsChart.data.datasets.filter(d => !d.label.startsWith('_') && d.data.length) : [];
    const filas = [..._curvasArsCache.snap1, ..._curvasArsCache.snap2];
    out.curvas = { titulo: titulo(curvasArsChart), n: c2.reduce((s, d) => s + d.data.length, 0),
      ok: c2.length > 0 && c2.every(d => d.data.every(p => filas.some(r => cerca(+r.md, p.x) && r.dias === p.dias))) };
    switchTab('dual'); await espera(2500);
    out.dual = titulo(dualChart);
    switchTab('breakeven');
    return out;
  });
  const MDX = 'Duration modificada (años)';
  check(['tf', 'cer', 'tamar', 'dlk'].every(k => gmd[k].titulo === MDX && gmd[k].n > 0 && gmd[k].ok),
        'tasa fija, CER, TAMAR y dollar linked: el eje X es la duration modificada de cada bono',
        JSON.stringify({ tf: gmd.tf, cer: gmd.cer, tamar: gmd.tamar, dlk: gmd.dlk }));
  check(gmd.resumen.titulo === MDX && gmd.resumen.cerTitulo === MDX && gmd.resumen.lec > 0 && gmd.resumen.lecOk && gmd.resumen.cerOk,
        'Resumen: la MD a la tasa que se grafica; el CER en nominal, con su TIR proyectada', JSON.stringify(gmd.resumen));
  check(gmd.curvas.titulo === MDX && gmd.curvas.n > 0 && gmd.curvas.ok, 'Curvas en pesos: cada bono en la MD que guarda el archivo', JSON.stringify(gmd.curvas));
  check(gmd.fwd.th === 'MD' && gmd.fwd.n > 1 && gmd.fwd.orden && gmd.fwd.anios && gmd.fwdUsd.th === 'MD' && gmd.fwdUsd.n > 1 && gmd.fwdUsd.orden && gmd.fwdUsd.mac,
        'la matriz de forwards se ordena y se lee por MD, en pesos y en dólares; el forward sigue con los años', JSON.stringify({ fwd: gmd.fwd, usd: gmd.fwdUsd }));
  if (gmd.dual == null) omitir('Duales por duration modificada', 'sin gráfico de duales');
  else check(gmd.dual === MDX, 'Duales: el eje X es la duration modificada', gmd.dual);

  // La solapa DUAL: cada pata al vencimiento con los senderos elegidos, quién
  // gana, y la indiferencia, que tiene que devolver exactamente la otra pata.
  console.log('\nDuales');
  const dua = await page.evaluate(async () => {
    const out = {};
    // La rama fija del TTD26 sale de la resolución del canje: 2,14% TEM, 30/360.
    out.tipoTTD26 = dualTipo({ ticker: 'TTD26' });
    out.fijaTTD26 = calcVF(dualTemFija({ ticker: 'TTD26' }), parseDate('2025-01-29'), parseDate('2026-12-15'));
    out.tipos = { conTem: dualTipo({ ticker: 'XXX99', temFija: 2 }), sinNada: dualTipo({ ticker: 'XXX99' }) };
    // La TNA de TAMAR que devuelve una tasa mensual es la inversa de la de tamarEnrich.
    const mensualDe = (tna, mg) => Math.pow(Math.pow(1 + (tna + mg) / 100 * 32 / 365, 365 / 32), 1 / 12) - 1;
    out.inversa = dualTnaDeMensual(mensualDe(30, 3), 3);

    switchSection('pesos'); switchTab('dual');
    await new Promise(r => setTimeout(r, 1500));
    out.filas = DUAL_DATA.length;
    out.dom = document.querySelectorAll('#dual-tbody tr').length;
    out.cols = document.querySelectorAll('#dual-thead th').length;
    out.boton = !!document.getElementById('nav-dual');
    out.selectores = ['infla', 'tamar', 'tcn'].every(k => document.querySelector(`#page-dual [data-proy-sel="${k}"] select`));
    out.curvaSel = !!document.querySelector('#page-dual [data-curva-sel="dual"] select');
    // Todos los TAMAR cargados también en CER o DLK, sin vencer, están.
    const liq = G_LIQ || addHabiles(TODAY, 1);
    const esperados = TAMAR_BONDS.filter(t => t.vcto && t.emision && diasACT(liq, parseDate(t.vcto)) > 0
      && (CER_BONDS.some(b => b.ticker === t.ticker) || DLK_BONDS.some(b => b.ticker === t.ticker) || dualTemFija(t)));
    out.completos = esperados.length === DUAL_DATA.length;

    out.errores = []; out.vivos = 0; out.indifs = 0;
    const rel = (a, b) => Math.abs(a - b) / Math.max(1, Math.abs(b));
    for (const r of DUAL_DATA) {
      if (r.error) continue;
      const t = r.bono;
      const vpv = tamarEnrich({ ...t, precio: t.precio > 0 ? t.precio : 100 * (t.tcInicial || 1) }).vpvProy * (t.tcInicial || 1);
      if (rel(r.ramaB, vpv) > 1e-12) out.errores.push(`${r.ticker}: rama B ${r.ramaB} vs tamarEnrich ${vpv}`);
      if (!(r.ramaA > 0)) continue;
      out.vivos++;
      if (r.precio > 0 && r.dias > 0) {
        const tea = (Math.pow(Math.max(r.ramaA, r.ramaB) / r.precio, 365 / r.dias) - 1) * 100;
        if (Math.abs(r.tea - tea) > 1e-9) out.errores.push(`${r.ticker}: TEA ${r.tea} vs ${tea}`);
      }
      const i = r.indif;
      if (!i || i.fijado || i.ganada || !isFinite(i.valor)) continue;
      out.indifs++;
      // Con la indiferencia, la rama A paga exactamente lo de la B.
      let conIndif;
      if (r.tipo === 'cer') {
        const ult = projGetLastCerReal();
        conIndif = 100 * ult.valor * Math.pow(1 + i.valor / 100, i.ventana.dias / 30.4) / r.cer.em;
      } else if (r.tipo === 'dlk') {
        conIndif = r.dlk.cf * r.dlk.spot * Math.pow(1 + i.valor / 100, i.dias / 30.4);
      } else {
        const ta = r.tamar;
        const nmc = (ta.transc * ta.temTransc + ta.proy * mensualDe(i.valor, r.margen)) / (ta.transc + ta.proy);
        conIndif = 100 * Math.pow(1 + nmc, ta.d360 / 360 * 12) * r.tcInicial;
      }
      const otra = r.tipo === 'tf' ? r.ramaA : r.ramaB;
      if (rel(conIndif, otra) > 1e-9) out.errores.push(`${r.ticker}: con la indiferencia ${conIndif} vs ${otra}`);
      // El escenario arriba de la indiferencia es el que hace ganar a la rama A
      // (a la TAMAR, en la tasa fija).
      if (i.esc != null && Math.abs(i.esc - i.valor) > 1e-6) {
        const ganaA = r.tipo === 'tf' ? i.esc < i.valor : i.esc > i.valor;
        if (ganaA !== (r.gana === 'A')) out.errores.push(`${r.ticker}: escenario ${i.esc} vs indiferencia ${i.valor} y gana ${r.gana}`);
      }
    }
    // El gráfico: un punto por dual con margen, y la métrica y el plazo lo cambian.
    const puntos = () => dualChart ? dualChart.data.datasets.filter(d => d.esPunto).reduce((a, d) => a + d.data.length, 0) : 0;
    const prev = { ...DUAL_PREF };
    out.puntos = puntos();
    out.conMargen = DUAL_DATA.filter(r => !r.error && r.dias > 0 && r.margenTNA != null && isFinite(r.margenTNA)).length;
    dualSetPref('metrica', 'tea');
    out.tituloTea = document.getElementById('dual-chart-titulo').textContent;
    dualSetPref('metrica', 'margen');
    dualSetPref('plazoMax', 365);
    out.puntosAnio = puntos();
    out.conMargenAnio = DUAL_DATA.filter(r => !r.error && r.dias > 0 && r.dias <= 365 && r.margenTNA != null && isFinite(r.margenTNA)).length;
    DUAL_PREF = prev; dualSaveLs(); dualRender();
    // Cambiar el sendero de TAMAR repinta la solapa sola.
    const fuente = PROJ_FUENTE.tamar;
    const otra = fuente === '5dias' ? 'rem' : '5dias';
    proySetFuente('tamar', otra);
    out.repinta = DUAL_DATA.length ? DUAL_DATA.every(r => r.error || r.fuenteTamar === otra) : null;
    proySetFuente('tamar', fuente);
    out.sync = SUPA_USER_KEYS.includes(DUAL_LS);
    out.modal = !!document.getElementById('tamar-m-temfija');

    // La prima: el puro interpolado en días y sin extrapolar, la menor de las
    // dos patas medida en precio, y la historia con las mismas cuentas.
    const pts = [{ ticker: 'A', dias: 100, y: 5 }, { ticker: 'B', dias: 200, y: 7 }];
    out.interp = { medio: dualInterpPuro(pts, 150), igual: dualInterpPuro(pts, 200), afuera: dualInterpPuro(pts, 250) };
    out.primaDe = { dos: dualPrimaDe({ pb: 487, md: 1.49 }, { pb: 163, md: 1.14 }), una: dualPrimaDe({ pb: 388, md: 1.9 }, null),
      nada: dualPrimaDe(null, null) };
    const H = dualPrimaHistCalc([
      { snapshot_date: '2026-11-27', ticker: 'ZZC1', sector: 'CER', tir: 11, dias: 500, md: 500 / 365 / 1.11 },
      { snapshot_date: '2026-11-27', ticker: 'ZZC2', sector: 'CER', tir: 13, dias: 500, md: 2.1 },
      { snapshot_date: '2026-11-27', ticker: 'ZZD', sector: 'CER', tir: 6, dias: 500, md: 1.3 },
      { snapshot_date: '2026-11-27', ticker: 'ZZT1', sector: 'TAMAR', tir: 10, dias: 400, md: 1 },
      { snapshot_date: '2026-11-27', ticker: 'ZZT2', sector: 'TAMAR', tir: 12, dias: 600, md: 1.2 },
      { snapshot_date: '2026-11-27', ticker: 'ZZD', sector: 'TAMAR', tir: 9.5, dias: 500, md: 1.1 },
    ], new Set(['ZZD']));
    out.hist = H.get('ZZD') || null;
    // En vivo: cada prima es la menor de sus dos patas medida en precio.
    out.conPrima = 0; out.primaMal = [];
    for (const r of DUAL_DATA) {
      if (!r.prima || r.prima.pb == null) continue;
      out.conPrima++;
      const a = r.puroA, b = r.puroB, c = x => x.md ? x.pb * x.md : x.pb;
      const esp = (a.md && b.md ? c(a) <= c(b) : a.pb <= b.pb) ? a.pb : b.pb;
      if (Math.abs(r.prima.pb - esp) > 1e-9) out.primaMal.push(`${r.ticker}: ${r.prima.pb} vs ${esp}`);
    }
    const prevM = DUAL_PREF.metrica;
    dualSetPref('metrica', 'prima');
    out.tituloPrima = document.getElementById('dual-chart-titulo').textContent;
    out.plazoOff = document.getElementById('dual-plazo').disabled;
    dualSetPref('metrica', prevM);
    return out;
  });
  check(dua.tipoTTD26 === 'tf' && Math.abs(dua.fijaTTD26 - 100 * Math.pow(1.0214, 676 / 30)) < 1e-9 && Math.abs(dua.fijaTTD26 - 161.14) < 0.01,
        'la rama fija del TTD26 es 2,14% TEM capitalizable 30/360 desde la emisión', String(dua.fijaTTD26));
  check(dua.tipos.conTem === 'tf' && dua.tipos.sinNada === null, 'un bono TAMAR es dual tasa fija sólo si tiene TEM fija', JSON.stringify(dua.tipos));
  check(Math.abs(dua.inversa - 30) < 1e-9, 'la TNA de TAMAR que devuelve una tasa mensual es la inversa de la de tamarEnrich', String(dua.inversa));
  check(dua.boton && dua.selectores && dua.curvaSel && dua.cols === 15 && dua.sync && dua.modal,
        'la solapa DUAL tiene su botón, los tres senderos, el selector de curva y quince columnas',
        JSON.stringify({ boton: dua.boton, selectores: dua.selectores, curva: dua.curvaSel, cols: dua.cols, sync: dua.sync, modal: dua.modal }));
  if (!dua.filas) omitir('duales en vivo', 'sin duales sin vencer');
  else {
    check(dua.completos && dua.dom === dua.filas, 'la tabla tiene una fila por cada dual sin vencer', `${dua.dom} filas, ${dua.filas} duales`);
    check(dua.errores.length === 0 && dua.vivos > 0,
          'las dos ramas, la TEA y la indiferencia cierran: con la indiferencia, las dos patas pagan lo mismo',
          `${dua.vivos} con las dos ramas, ${dua.indifs} con indiferencia · ` + dua.errores.slice(0, 3).join(' · '));
    check(dua.puntos === dua.conMargen && dua.tituloTea === 'TEA en el escenario' && dua.puntosAnio === dua.conMargenAnio,
          'el gráfico tiene un punto por dual, y la métrica y el plazo máximo lo cambian',
          JSON.stringify({ puntos: dua.puntos, conMargen: dua.conMargen, anio: dua.puntosAnio, esperadosAnio: dua.conMargenAnio, titulo: dua.tituloTea }));
    check(dua.repinta === true, 'cambiar el sendero de TAMAR repinta la solapa DUAL sola');
    if (!dua.conPrima) omitir('prima en vivo', 'ningún dual tiene puros del plazo en las dos patas');
    else check(dua.primaMal.length === 0, 'la prima de cada dual es la menor de sus dos patas medida en precio',
               `${dua.conPrima} con prima · ` + dua.primaMal.slice(0, 3).join(' · '));
  }
  {
    const i = dua.interp, p = dua.primaDe, h = dua.hist;
    check(i.medio && Math.abs(i.medio.y - 6) < 1e-12 && i.medio.refs.join() === 'A,B' && !i.medio.exacto
          && i.igual && i.igual.y === 7 && i.igual.exacto && i.afuera === null,
          'el puro del plazo se interpola entre el que vence antes y el que vence después, y afuera no se extrapola', JSON.stringify(i));
    check(p.dos && p.dos.pb === 163 && p.dos.base === 'B' && Math.abs(p.dos.pctPrecio - 1.8582) < 1e-9
          && p.una && p.una.techo === 388 && p.una.pata === 'A' && p.nada === null,
          'la prima es la pata más barata en precio; con una sola pata medida, un techo', JSON.stringify(p));
    // ZZC2 tiene cupón (la duración no es la de un cero) y no entra: el CER
    // puro es el ZZC1, 11%. El TAMAR puro, 11% interpolado: 150 pb.
    check(h && h.length === 1 && Math.abs(h[0].a - 500) < 1e-9 && Math.abs(h[0].b - 150) < 1e-9
          && h[0].prima.pb === h[0].b && h[0].prima.base === 'B' && Math.abs(h[0].prima.pctPrecio - 1.65) < 1e-9,
          'la historia de la prima sale de las fotos con las mismas cuentas, sin los CER con cupón', JSON.stringify(h));
    check(dua.tituloPrima.startsWith('Prima: historia') && dua.plazoOff === true,
          'el gráfico de duales muestra la historia de la prima, sin plazo máximo', JSON.stringify({ t: dua.tituloPrima, off: dua.plazoOff }));
  }

  // El color de la tabla del Resumen: sólo la TIR, por percentil, con la escala
  // de toda la app (rojo, amarillo en la mediana, verde). La lista de la tabla
  // es por usuario, así que se arma una.
  console.log('\nColores de la tabla del Resumen');
  const cpc = await page.evaluate(async () => {
    const out = {};
    const p = beCPPercentiles([5, 1, 3, 2, 4]);
    const e = beCPPercentiles([1, 1, 3]);
    out.percentiles = p.get(1) === 0 && p.get(3) === 0.5 && p.get(5) === 1 && e.get(1) === 0.25 && e.get(3) === 1;
    out.escala = /255,235,132/.test(beCPHeat(0.5)) && /99,190,123/.test(beCPHeat(1)) && /248,105,107/.test(beCPHeat(0)) && beCPHeat(null) === '';
    const prev = CP_BONDS;
    const liq = G_LIQ || addHabiles(TODAY, 1);
    CP_BONDS = LECAPS.filter(b => b.precio > 0 && b.vcto && diasACT(liq, parseDate(b.vcto)) > 0).slice(0, 8).map(b => ({ ticker: b.ticker, tipo: 'tf' }));
    switchSection('pesos'); switchTab('breakeven');
    await new Promise(r => setTimeout(r, 800));
    beCPRecalc();
    const filas = [...document.querySelectorAll('#be-cp-tbody tr')].filter(tr => tr.children.length >= 7);
    out.filas = filas.length;
    const tir = tr => parseFloat(tr.children[5].textContent);
    const bg = td => td.style.background || td.style.backgroundColor || '';
    out.sinColorTnaTem = filas.every(tr => !bg(tr.children[4]) && !bg(tr.children[6]));
    if (filas.length >= 2) {
      const ord = [...filas].sort((a, b) => tir(a) - tir(b));
      out.extremos = /99, 190, 123|99,190,123/.test(bg(ord[ord.length - 1].children[5])) && /248, 105, 107|248,105,107/.test(bg(ord[0].children[5]));
    }
    CP_BONDS = prev;
    beCPRecalc();
    return out;
  });
  check(cpc.percentiles && cpc.escala, 'el percentil reparte los empates y la mediana va en amarillo', JSON.stringify(cpc));
  if (cpc.filas < 2) omitir('colores de la tabla del Resumen en vivo', 'menos de dos LECAP con precio');
  else check(cpc.sinColorTnaTem && cpc.extremos, 'en la tabla del Resumen sólo la TIR lleva color: la más alta verde, la más baja roja',
             JSON.stringify(cpc));

  // Cada fetcher de pesos repinta el Resumen al terminar. La tabla BE ·
  // Devaluación quedaba vacía al abrir la app porque dlkFetchPrices no lo hacía.
  console.log('\nLos precios de cada sector repintan el Resumen');
  const rep = await page.evaluate(async () => {
    try { await fetchData912('arg_bonds'); } catch (e) { return { sinRed: e.message }; }
    switchSection('pesos'); switchTab('breakeven');
    await new Promise(r => setTimeout(r, 800));
    const out = {};
    for (const [nombre, fn] of [['tasa fija', fetchPrices], ['CER', cerFetchPrices], ['TAMAR', tamarFetchPrices], ['DLK', dlkFetchPrices]]) {
      const tb = document.getElementById('be-deval-tbody');
      tb.innerHTML = '<tr><td>CENTINELA</td></tr>';
      await fn();
      out[nombre] = !tb.textContent.includes('CENTINELA');
    }
    return out;
  });
  if (rep.sinRed) omitir('los precios repintan el Resumen', 'data912 no responde: ' + rep.sinRed);
  else check(Object.values(rep).every(Boolean), 'traer los precios de tasa fija, CER, TAMAR y DLK repinta el Resumen', JSON.stringify(rep));

  // Retornos: TIR de salida, escenarios y camino de precio, en dólares y en
  // pesos (tasa fija y CER real). Un solo motor, así que se prueba igual.
  console.log('\nRetornos');
  const ret = await page.evaluate(async () => {
    const out = {};
    // Sintético: un bono que vence antes del corte paga lo mismo salga a la TIR
    // que salga.
    const fl = [{ fecha: '2027-01-04', cupon: 5, amortAmt: 100, flujo: 105 }];
    const v = retNucleo({ precio: 100, flujos: fl, liq: '2026-10-09', corte: '2027-06-01', tasa: 4, reinvertir: false });
    out.vence = v.vence && Math.abs(v.retorno(5) - 0.05) < 1e-12 && Math.abs(v.retorno(25) - 0.05) < 1e-12 && v.be0 === null;
    const probar = async (sec, abrir, fam) => {
      const o = { errores: [] };
      if (fam) { const P = retPref(sec); P.familias = [fam]; }
      abrir();
      await new Promise(r => setTimeout(r, 2500));
      const E = RET_ESTADO[sec], liq = retLiq(), corte = retCorte(sec);
      const ok = E.data.filter(r => !r.error);
      o.filas = ok.length;
      o.dom = document.querySelectorAll(`#${RET_SEC[sec].p}-tbody tr`).length;
      // Ordenados por duration modificada.
      const mds = E.data.map(r => r.md != null && isFinite(r.md) ? r.md : Infinity);
      if (mds.some((m, i) => i && m < mds[i - 1])) o.errores.push('no está ordenada por duration: ' + mds.join(' '));
      for (const r of ok) {
        // Reinvirtiendo a la TIR de hoy y saliendo a esa misma TIR, el retorno
        // es el valor futuro de los mismos flujos.
        const n = retNucleo({ precio: r.precio, flujos: r.flujos, liq, corte, tasa: r.tir, reinvertir: true });
        const fv = Math.pow(1 + r.tir / 100, n.dias / 365) - 1;
        if (Math.abs(n.retorno(r.tir) - fv) > 1e-4) o.errores.push(`${r.ticker}: TIR constante ${n.retorno(r.tir)} vs ${fv}`);
        if (r.be0 != null && Math.abs(r.n.retorno(r.be0)) > 1e-8) o.errores.push(`${r.ticker}: BE 0`);
        if (r.beReinv != null && Math.abs(r.n.retorno(r.beReinv) - r.n.objetivo) > 1e-8) o.errores.push(`${r.ticker}: BE reinv`);
        for (let i = 1; i < r.grilla.length; i++) if (r.grilla[i] > r.grilla[i - 1] + 1e-12) o.errores.push(`${r.ticker}: sube con la TIR de salida`);
        if (r.resto < RET_RESTO_MIN && r.be0 != null) o.errores.push(`${r.ticker}: vence ${r.resto} días después del corte y muestra breakeven`);
        // El precio de hoy es el valor presente de sus flujos a su TIR.
        const pv = retLimpio(r, liq, r.tir) + (r.fam.corrido ? r.fam.corrido(r, liq) : 0);
        if (Math.abs(pv / r.precio - 1) > 1e-4) o.errores.push(`${r.ticker}: valor presente ${pv} vs precio ${r.precio}`);
        // Sin picos: entre la fecha nominal de un cupón y su pago, lo corrido no
        // se pone en cero mientras el cupón sigue en el precio.
        if (r.fam.corrido) for (const f of r.flujos) {
          if (!f.fechaNominal || f.fechaNominal >= f.fecha || f.fecha <= liq || f.amortAmt > 0) continue;
          const ant = fmtDate(new Date(parseDate(f.fechaNominal).getTime() - 86400000));
          const salto = retLimpio(r, f.fechaNominal, r.tir) - retLimpio(r, ant, r.tir);
          if (Math.abs(salto) > 0.2) o.errores.push(`${r.ticker}: salto de ${salto.toFixed(3)} el ${f.fechaNominal}`);
        }
      }
      const sh = retShocks(E.data, liq);
      if (sh.length > 1) {
        const ord = [...sh].sort((a, b) => a.r.md - b.r.md);
        o.puntas = Math.abs(ord[0].dSteep + RET_PENDIENTE) < 1e-9 && Math.abs(ord[ord.length - 1].dSteep - RET_PENDIENTE) < 1e-9;
        o.paralelos = sh.every(f => f.paralelos[0] > f.paralelos[2] && f.paralelos[2] > 0 && f.paralelos[3] < 0 && f.paralelos[3] > f.paralelos[5]);
      }
      o.esc = document.querySelectorAll(`#${RET_SEC[sec].p}-esc-tbody tr`).length;
      // El camino de precio se dibuja cuando llega la historia.
      for (let i = 0; i < 20 && !E.chart; i++) await new Promise(r => setTimeout(r, 300));
      o.chart = E.chart ? E.chart.data.datasets.length : 0;
      o.salidas = retSalidas(sec).vals.length;
      o.sync = SUPA_USER_KEYS.includes(RET_SEC[sec].ls);
      return o;
    };
    out.usd = await probar('usd', () => { switchSection('usd'); switchUsdTab('usd-retornos'); });
    out.tf = await probar('ars', () => { switchSection('pesos'); switchTab('retornos'); }, 'tf');
    out.cer = await probar('ars', () => { retRender('ars'); }, 'cer');
    out.botones = !!document.getElementById('nav-usd-retornos') && !!document.getElementById('nav-retornos');
    // La grilla de TIR de salida: la elegida, la de por defecto si no sirve, y
    // un tope de columnas.
    switchSection('usd'); switchUsdTab('usd-retornos');
    await new Promise(r => setTimeout(r, 1200));
    const cols = () => [...document.querySelectorAll('#ret-thead th')].map(t => t.textContent).filter(t => /^-?[\d.]+%$/.test(t));
    const nota = () => document.getElementById('ret-g-nota').textContent;
    const prev = JSON.parse(JSON.stringify(retPref('usd').grilla || {}));
    retSetGrilla('usd', null);
    const def = cols();
    retSetGrilla('usd', 'min', 4); retSetGrilla('usd', 'max', 10); retSetGrilla('usd', 'paso', 2);
    const propia = cols();
    retSetGrilla('usd', 'paso', 0);
    const invalida = { cols: cols().length, nota: nota() };
    retSetGrilla('usd', 'min', 0); retSetGrilla('usd', 'max', 100); retSetGrilla('usd', 'paso', 1);
    const larga = { cols: cols().length, nota: nota() };
    retSetGrilla('usd', null);
    const vuelta = cols();
    const P = retPref('usd'); P.grilla = prev; retSetPref('usd', 'grilla', prev);
    out.grilla = { def: def.length, propia, invalida, larga, vuelta: vuelta.length };
    return out;
  });
  check(ret.vence, 'un bono que vence antes del corte rinde lo mismo con cualquier TIR de salida y no tiene breakeven');
  { const g = ret.grilla;
    check(g.def === 9 && g.propia.join(' ') === '4% 6% 8% 10%' && g.invalida.cols === 9 && /paso/.test(g.invalida.nota)
          && g.larga.cols === 25 && /25 de 101/.test(g.larga.nota) && g.vuelta === 9,
          'la grilla de TIR de salida se elige con desde, hasta y paso, vuelve a la de defecto si no sirve y corta en 25 columnas', JSON.stringify(g)); }
  check(ret.botones && ret.usd.sync && ret.tf.sync, 'Retornos está en pesos y en dólares, con preferencias por usuario');
  for (const [k, nombre] of [['usd', 'dólares'], ['tf', 'tasa fija'], ['cer', 'CER real']]) {
    const o = ret[k];
    if (!o.filas) { omitir(`retornos en ${nombre}`, 'sin bonos con precio'); continue; }
    check(o.errores.length === 0 && o.dom === o.filas,
          `retornos en ${nombre}: TIR constante = valor futuro, breakevens que empatan, retorno que baja con la TIR de salida y precio = valor presente`,
          `${o.filas} bonos · ` + o.errores.slice(0, 3).join(' · '));
    if (o.filas > 1) check(o.puntas && o.paralelos && o.esc === o.filas,
          `escenarios en ${nombre}: shocks paralelos ordenados y ±75 pb en las puntas del steepener`, JSON.stringify({ puntas: o.puntas, paralelos: o.paralelos, esc: o.esc }));
    check(o.chart === 3 + o.salidas, `camino de precio en ${nombre}: TIR simulada, cotización, TIR de mercado y abanico`, String(o.chart));
  }

  // El spread de legislación en TIR, contra su historia.
  console.log('\nSpread de legislación con historia');
  const sl = await page.evaluate(async () => {
    const out = {};
    const st = slegStats([1, 2, 3, 4, 5], 5);
    out.stats = Math.abs(st.media - 3) < 1e-12 && Math.abs(st.sd - Math.sqrt(2.5)) < 1e-12 && Math.abs(st.z - 2 / Math.sqrt(2.5)) < 1e-12 && st.pct === 100;
    switchSection('usd'); switchUsdTab('usd-spreadleg');
    for (let i = 0; i < 30 && !document.querySelector('#sleg-c-tbody tr'); i++) await new Promise(r => setTimeout(r, 300));
    await new Promise(r => setTimeout(r, 500));
    const pares = slegParesVivos();
    out.pares = pares.length;
    out.vivos = pares.filter(p => p.spread != null).length;
    out.cards = document.querySelectorAll('#sleg-cards > div').length;
    out.filas = document.querySelectorAll('#sleg-c-tbody tr').length;
    out.errores = [];
    const liq = bopFmtDate(G_LIQ || addHabiles(TODAY, 1));
    for (const p of pares.filter(x => x.spread != null)) {
      const b = BON_BONDS.find(x => x.ticker === p.bon), g = GLO_BONDS.find(x => x.ticker === p.glo);
      const sp = (bopTIR(b, liq, b.lastPrecio) - bopTIR(g, liq, g.lastPrecio)) * 100;
      if (Math.abs(sp - p.spread) > 1e-6) out.errores.push(`${p.label}: ${p.spread} vs ${sp}`);
    }
    // La historia del rango por defecto tiene ruedas para cada par.
    const { desde, hasta } = slegRango();
    try {
      const h = await slegTraerHistoria(desde, hasta);
      out.historia = [...h.values()].map(m => m.size);
    } catch (e) { out.historia = 'error: ' + e.message; }
    return out;
  });
  check(sl.stats, 'media, desvío, z y percentil del spread son los de la muestra');
  if (!sl.vivos) omitir('spread de legislación en vivo', 'sin precios de Bonares y Globales');
  else {
    check(sl.errores.length === 0 && sl.cards === sl.pares && sl.filas === sl.pares,
          'el spread de hoy es TIR del Bonar menos TIR del Global, con una tarjeta y una fila de canje por par',
          `${sl.vivos}/${sl.pares} pares · ` + sl.errores.slice(0, 2).join(' · '));
    check(Array.isArray(sl.historia) && sl.historia.every(n => n >= 20), 'cada par tiene historia en el rango por defecto', JSON.stringify(sl.historia));
  }

  // Gráficos: los filtros son desplegables. Tipo admite varios a la vez, Bonos va
  // al lado y lista sólo los de los tipos elegidos, cada uno en su unidad.
  console.log('\nGráficos: filtros en desplegables y varios tipos a la vez');
  const gr = await page.evaluate(async () => {
    const out = {};
    const tag = id => (document.getElementById(id) || {}).tagName || null;
    const espera = ms => new Promise(r => setTimeout(r, ms));
    switchSection('pesos'); switchTab('series-ars');
    await espera(2500);
    if (seriesEstado.ars.modo !== 'tasas') { seriesSetModo('ars', 'tasas'); await espera(2500); }
    if (seriesEstado.ars.tipos.join() !== 'TF') { seriesSetSector('ars', 'TF'); await espera(2500); }
    out.seriesSel = ['series-ars-vista', 'series-ars-mon'].map(tag);
    out.tipoMsel = !!document.querySelector('#series-ars-tipo .msel-btn');
    const tipoCaja = document.getElementById('series-ars-sectores');
    out.alLado = !!tipoCaja && !!tipoCaja.nextElementSibling && tipoCaja.nextElementSibling.id === 'series-ars-bonos';
    out.sinChips = !document.querySelector('[id^="series-ars-chip-"]') && !document.getElementById('series-ars-chips');
    const st = seriesEstado.ars, caja = document.getElementById('series-ars-bonos');
    const lineas = () => st.chart ? st.chart.data.datasets.filter(d => d.type !== 'bar').length : 0;
    caja.querySelector('.msel-btn').click();
    out.abre = caja.classList.contains('abierto');
    const antes = lineas();
    caja.querySelector('.msel-panel input[type=checkbox]').click();
    await espera(200);
    out.casilla = antes > 0 && lineas() === antes - 1 && caja.classList.contains('abierto');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    out.cierra = !caja.classList.contains('abierto');
    seriesTodos('ars', true);
    // CER y Globales desde el desplegable de Tipo, con una LECAP destildada:
    // sumar tipos no la vuelve a prender.
    const tildar = (p, v) => document.querySelector(`#${p}-tipo .msel-item[data-v="${v}"] input`).click();
    const tfK = [...st.cache.porBono.keys()][0];
    if (tfK) seriesToggle('ars', tfK);
    tildar('series-ars', 'CER'); await espera(4000);
    tildar('series-ars', 'GLO'); await espera(4000);
    const ds = st.chart ? st.chart.data.datasets.filter(d => d.type !== 'bar') : [];
    const tipos = [...(st.cache.tipoDe || new Map()).values()];
    const g = JSON.parse(localStorage.getItem(SERIES_FWD_LS) || '{}');
    out.mezcla = { tipos: st.tipos.join(),
      cer: tipos.filter(t => t === 'CER').length, glo: tipos.filter(t => t === 'GLO').length,
      cerOk: ds.some(d => / · TIR real$/.test(d.label) && d.data.some(v => v != null)),
      gloOk: ds.some(d => / · TIR USD$/.test(d.label) && d.data.some(v => v != null)),
      tfOk: ds.some(d => / · TNA$/.test(d.label)),
      tfApagado: !!tfK && !!st.filtro && !st.filtro.has(tfK),
      ejeY: st.chart ? st.chart.options.scales.y.title.text : '',
      grupos: [...caja.querySelectorAll('.msel-grupo')].map(e => e.textContent),
      casillas: caja.querySelectorAll('.msel-item').length, bonos: st.cache.porBono.size,
      boton: document.querySelector('#series-ars-tipo .msel-btn').textContent,
      guardado: g.tipos && g.tipos.ars ? g.tipos.ars.join() : '' };
    // Una serie que no es un bono va sola, y el último tipo no se puede destildar.
    tildar('series-ars', 'DINERO'); await espera(3500);
    out.dinero = st.tipos.join() === 'DINERO' && !st.cache.tipoDe;
    tildar('series-ars', 'DINERO'); await espera(300);
    out.ultimo = st.tipos.join() === 'DINERO';
    seriesSetSector('ars', 'TF'); await espera(2500);
    out.vuelve = st.tipos.join() === 'TF' && !!st.chart && st.chart.data.datasets.every(d => !/ · /.test(d.label));
    // Curvas: lo mismo, con los tipos de la sección.
    switchTab('curvas-ars'); await espera(3000);
    out.curvasSel = [tag(desvCfg('ars').p + '-modo')];
    out.curvasTipo = !!document.querySelector('#curvas-ars-tipo .msel-btn');
    const ct = document.getElementById('curvas-ars-tipo');
    out.curvasAlLado = !!ct && !!ct.nextElementSibling && ct.nextElementSibling.id === 'curvas-ars-bonds';
    out.sinChipsCurvas = !document.querySelector('[id^="curvas-ars-chip-"]');
    tildar('curvas-ars', 'CER'); await espera(4000);
    const cds = curvasArsChart ? curvasArsChart.data.datasets.filter(d => !d.label.startsWith('_')).map(d => d.label) : [];
    out.curvas = { tipos: curvasArsTipos.join(), tf: cds.filter(l => /^Tasa Fija /.test(l)).length,
      cer: cds.filter(l => /^CER /.test(l)).length,
      grupos: [...document.querySelectorAll('#curvas-ars-bonds .msel-grupo')].map(e => e.textContent),
      ejeY: curvasArsChart ? curvasArsChart.options.scales.y.title.text : '' };
    curvasArsSetSector('TF'); await espera(2500);
    out.curvasVuelve = curvasArsTipos.join() === 'TF' && curvasArsSector === 'TF';
    return out;
  });
  check(gr.seriesSel.every(t => t === 'SELECT') && gr.tipoMsel && gr.alLado && gr.sinChips
        && gr.curvasSel.every(t => t === 'SELECT') && gr.curvasTipo && gr.curvasAlLado && gr.sinChipsCurvas,
        'los filtros son desplegables, y Bonos va al lado de Tipo en Series y en Curvas',
        JSON.stringify({ s: gr.seriesSel, t: gr.tipoMsel, l: gr.alLado, c: gr.curvasSel, ct: gr.curvasTipo, cl: gr.curvasAlLado }));
  check(gr.abre && gr.casilla && gr.cierra, 'la lista de bonos se abre, una casilla saca su línea sin cerrarla, y Escape la cierra',
        JSON.stringify({ abre: gr.abre, casilla: gr.casilla, cierra: gr.cierra }));
  const mz = gr.mezcla;
  check(mz.tipos === 'TF,CER,GLO' && mz.cer > 0 && mz.glo > 0 && mz.cerOk && mz.gloOk && mz.tfOk
        && /cada bono/.test(mz.ejeY) && mz.grupos.length === 3 && mz.casillas === mz.bonos && mz.guardado === 'TF,CER,GLO',
        'Tipo suma CER y Globales a la tasa fija: Bonos los lista por tipo y cada línea va en su unidad', JSON.stringify(mz));
  check(mz.tfApagado, 'sumar tipos no vuelve a prender un bono destildado');
  check(gr.dinero && gr.ultimo, 'una serie que no es bono va sola, y siempre queda un tipo elegido',
        JSON.stringify({ dinero: gr.dinero, ultimo: gr.ultimo }));
  check(gr.vuelve, 'volver a un solo tipo deja el gráfico de un tipo');
  check(gr.curvas.tipos === 'TF,CER' && gr.curvas.tf > 0 && gr.curvas.cer > 0 && gr.curvas.grupos.length === 2
        && /cada tipo/.test(gr.curvas.ejeY) && gr.curvasVuelve,
        'en Curvas, CER sobre la tasa fija: una curva por tipo y los bonos agrupados', JSON.stringify(gr.curvas));

  // Licitaciones del Tesoro: licitaciones.json, la tasa de corte con los motores
  // del secundario y el premio contra el mismo bono o la curva.
  console.log('\nLicitaciones del Tesoro');
  const lic = await page.evaluate(async () => {
    const out = {};
    const espera = ms => new Promise(r => setTimeout(r, ms));
    switchSection('pesos'); switchTab('licitaciones');
    for (let k = 0; k < 40 && !LIC_DATA && !LIC_ERROR; k++) await espera(250);
    const D = LIC_DATA;
    out.error = LIC_ERROR;
    if (!D) return out;
    out.n = D.licitaciones.length;
    out.crono = (D.cronograma || []).length;
    out.forma = D.licitaciones.every(l => /^\d{4}-\d{2}-\d{2}$/.test(l.fecha) && (l.instrumentos || []).length
      && l.instrumentos.every(i => LIC_CLASES[i.clase] && (i.desierto || i.vnoAdjudicado > 0)));
    out.ordenadas = D.licitaciones.every((l, k) => !k || D.licitaciones[k - 1].fecha < l.fecha);
    out.conTotales = D.licitaciones.filter(l => l.fuente === 'Finanzas' && !(l.adjudicadoVE > 0 || l.adjudicadoVEUsd > 0)).map(l => l.fecha);
    // El motor y la unidad del precio: un precio "por cada VNO 1.000" que es el
    // de pantalla por diez tiene que dar la misma tasa que la calculadora.
    const liq = G_LIQ || addHabiles(TODAY, 1);
    const cerca = (a, b) => a != null && b != null && Math.abs(a - b) < 1e-6;
    const tf = LECAPS.find(b => b.precio > 0 && diasAlPago(liq, parseDate(b.vcto)) > 30);
    if (tf) {
      const e = enrich(tf), c = licCorte({ clase: 'fija', ticker: tf.ticker, precio: tf.precio * 10, moneda: 'ARS' }, 'TF', liq, null, e.dias, null);
      out.tf = { t: tf.ticker, ok: cerca(c && c.v, e.tna) };
    }
    const cer = CER_BONDS.find(b => b.precio > 0 && !TAMAR_BONDS.some(x => x.ticker === b.ticker));
    if (cer) {
      const e = cerEnrich(cer), c = licCorte({ clase: 'cer', ticker: cer.ticker, precio: cer.precio * 10, moneda: 'ARS' }, 'CER', liq, null, e.dias, null);
      out.cer = { t: cer.ticker, ok: cerca(c && c.v, e.tir) };
    }
    const ta = TAMAR_BONDS.find(b => b.precio > 0 && !CER_BONDS.some(x => x.ticker === b.ticker) && !DLK_BONDS.some(x => x.ticker === b.ticker));
    if (ta) {
      const e = tamarEnrich(ta), c = licCorte({ clase: 'tamar', ticker: ta.ticker, precio: ta.precio * 10, moneda: 'ARS' }, 'TAMAR', liq, null, e.dias, null);
      out.tamar = { t: ta.ticker, ok: cerca(c && c.v, e.margenTNA) };
    }
    // Dollar linked: el precio del comunicado está en dólares; pasado a pesos
    // con el mismo tipo de cambio, la tasa es la de la calculadora.
    const tc = dlkTCHoy();
    const dl = DLK_BONDS.find(b => b.precio > 0 && !TAMAR_BONDS.some(x => x.ticker === b.ticker));
    if (dl && tc) {
      const e = dlkEnrich(dl), c = licCorte({ clase: 'dl', ticker: dl.ticker, precio: dl.precio / tc * 10, moneda: 'USD' }, 'DLK', liq, tc, e.dias, null);
      out.dl = { t: dl.ticker, ok: c && e.tna != null && Math.abs(c.v - e.tna) < 1e-4 };
    }
    // La página: esperar el secundario de la licitación elegida.
    for (let k = 0; k < 120 && !LIC_SNAP.size; k++) await espera(250);
    await espera(1500);
    const sel = licSeleccion('ars');
    out.sel = sel && sel.fecha;
    const r = sel && licCalcular(sel);
    const vis = r ? r.ins.filter(i => licEnVista(i, 'pesos')) : [];
    out.filas = document.querySelectorAll('#lic-res-c tbody tr').length;
    out.esperadas = vis.length;
    out.tiles = document.querySelectorAll('#lic-res-c > div:nth-of-type(2) > div').length;
    // El premio es corte menos mercado, en pb, y con el signo a la vista.
    out.premio = vis.filter(i => i.vs === 'bono').every(i => Math.abs(i.premio - (i.corte.v - i.mercado) * 100) < 1e-6);
    out.conPremio = vis.filter(i => i.premio != null).length;
    out.premioMax = Math.max(0, ...vis.filter(i => i.premio != null).map(i => Math.abs(i.premio)));
    out.secciones = ['prox', 'res', 'col', 'plz', 'pre', 'cro'].filter(k => (document.getElementById('lic-' + k + '-c') || {}).innerHTML).length;
    out.meses = document.querySelectorAll('#lic-cro-c > div:last-child > div').length;
    out.graficos = Object.keys(LIC_CHARTS.ars).length;
    // Entre la última licitación del año y el cronograma nuevo (Finanzas publica el de
    // 2027 después de la del 11/12/2026) la tarjeta dice que no hay más, y está bien.
    out.proxima = licProxima() ? document.getElementById('lic-prox-c').textContent.includes('Licitación')
      : /No hay más licitaciones en el cronograma publicado/.test(document.getElementById('lic-prox-c').textContent);
    // Las explicaciones van detrás de botones "i": al pasar el mouse, el globo.
    const bi = document.querySelector('#page-licitaciones .ayuda');
    if (bi) bi.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const globo = document.querySelector('.ayuda-globo');
    out.ayuda = { botones: document.querySelectorAll('#page-licitaciones .ayuda').length,
      globo: !!globo && globo.style.display === 'block' && globo.textContent.length > 20 };
    if (bi) bi.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    out.ayuda.seVa = !globo || globo.style.display === 'none';
    // Cada módulo se pliega desde su título, queda plegado al volver a armar
    // la página y, al desplegarlo, se repinta con su gráfico.
    {
      const c = document.getElementById('lic-col-c'), sc = document.getElementById('lic-col');
      licPlegar('ars', 'col');
      const plegado = c.hidden && sc.classList.contains('plegada') && licPlegadas('ars').has('col')
        && licPaginaHTML('ars').includes('id="lic-col-c" hidden');
      licPlegar('ars', 'col');
      await espera(400);
      const cv = c.querySelector('canvas');
      out.plegar = { plegado, vuelve: !c.hidden && !licPlegadas('ars').has('col'), grafico: !!cv && cv.width > 0 };
      try { localStorage.removeItem(LIC_PLEG_LS); } catch (e) {}
    }
    // El precio estimado de corte, con un llamado armado con los instrumentos de
    // la última licitación: una fila por instrumento, la tasa de la curva vuelve
    // a salir del motor con el precio en curva, y el premio baja el precio. El
    // llamado de prueba es para la licitación que muestra la página: el día de
    // una licitación todavía sin resultado, es la de hoy.
    const P0 = licProxima();
    const prox = P0 && [P0.llamado, P0.fecha, P0.liquidacion || fmtDate(addHabiles(parseDate(P0.fecha), 2))];
    if (prox) {
      for (let k = 0; k < 120 && D.licitaciones.some(l => !LIC_SNAP.has(l.fecha)); k++) await espera(250);
      const llOrig = D.llamado, ult = D.licitaciones[D.licitaciones.length - 1];
      D.llamado = { fecha: prox[1], liquidacion: prox[2], instrumentos: ult.instrumentos.filter(i => i.ronda !== 2 && !i.desierto)
        .map(i => ({ ticker: i.ticker, nombre: i.nombre, clase: i.clase, dual: i.dual, estado: 'reapertura', vencimiento: i.vencimiento })) };
      try {
        await licRenderProximo('ars');
        const filasHoy = await curvasFetchSnapshot(hoyAR(), 'ALL');
        const liqP = parseDate(prox[2]), tcP = licA3500En(hoyAR());
        const hist = !D.licitaciones.some(l => l.fecha < prox[1] && !LIC_SNAP.has(l.fecha));
        const E = D.llamado.instrumentos.filter(i => licEnVista(i, 'pesos'))
          .map(i => licEstimar(i, { fecha: hoyAR(), filas: filasHoy, vivo: true }, liqP, prox[1], hist, tcP));
        const vuelve = E.filter(o => o.pCurva && o.pCurva.precio > 0).map(o => {
          const bono = licBono(o.sec, o.i.ticker);
          const p = o.sec === 'DLK' ? o.pCurva.precio / 10 * tcP : o.pCurva.precio / 10;
          const r = bono && licTasaMotor(o.sec, bono, p, liqP, tcP);
          return !!r && Math.abs(r.v - o.curva) < 1e-4;
        });
        const baja = E.filter(o => o.pe && o.pPremio && o.pPremio.precio > 0 && o.pMercado && o.pMercado.precio > 0 && Math.abs(o.pe.med) >= 1)
          .map(o => (o.pe.med > 0) === (o.pPremio.precio < o.pMercado.precio));
        // El secundario se lleva a la liquidación con la caución: el precio de
        // pantalla por el factor. El que se licita en dólares (el dual TAMAR /
        // dólar) va antes a dólares con el A3500 de la emisión. Y un instrumento
        // sin cotización se ubica en la curva al mismo vencimiento, con los días
        // desde T+1.
        const Lp = licLleva(liqP), Tp = licTC(tcP);
        const lleva = Lp.factor ? E.filter(o => o.sec !== 'DLK' && o.sec !== 'BON' && o.yo && +o.yo.price > 0 && o.pMercado && o.pMercado.precio > 0)
          .map(o => { const p1 = licEnUsd(o.i, o.sec) ? o.yo.price * 10 / Tp.em : o.yo.price * 10;
            return Math.abs(o.pMercado.precio - p1 * Lp.factor) < 1e-6; }) : null;
        const mismoVto = E.filter(o => !o.yo && o.x > 0 && o.cu && o.cu.eje === 'dias').every(o => o.x === diasAlPago(Lp.t1, parseDate(o.i.vencimiento)));
        out.estimado = { filas: document.querySelectorAll('#lic-prox-est > div:first-child tbody tr').length, esperadas: E.length, hist,
          conPremio: E.filter(o => o.pe).length, vuelve: vuelve.length, vuelveOk: vuelve.every(Boolean), baja: baja.length, bajaOk: baja.every(Boolean),
          caucion: Lp.cau, lleva: lleva && lleva.length, llevaOk: lleva ? lleva.every(Boolean) : null, mismoVto };
        // Las órdenes. Un gráfico por curva. El precio del secundario, escrito
        // como lo escribe un operador, da premio cero contra el bono; una segunda
        // orden del mismo bono, 50 pb arriba de la curva y con VN, da +50 pb
        // contra la curva y su monto, y las dos van al gráfico. Ampliado, el
        // gráfico queda solo y arrastrar escribe el precio de esa tasa. El CSV
        // lleva Ticker, Oferta, VN y Monto, sólo de las órdenes completas.
        const PX = LIC_ESTADO.ars.prox, PE = PX.E;
        const fams = new Set(PE.filter(o => o.cu).map(o => o.i.clase)).size, lienzos = document.querySelectorAll('#lic-prox-graf canvas').length;
        const k = PE.findIndex(o => o.sec !== 'DLK' && o.mercado != null && o.pMercado && o.pMercado.precio > 0 && o.curva != null && o.x > 0);
        if (k >= 0) {
          const o = PE[k], id1 = licOrdLista(o)[0].id;
          licOrdCambio('ars', k, id1, 'm', 'precio');
          licOrdCambio('ars', k, id1, 'v', licN(o.pMercado.precio, 4));
          const r1 = licOrdCalc(o, licOrdLista(o).find(x => x.id === id1), PX);
          const id2 = licOrdNueva('ars', k, false);
          licOrdCambio('ars', k, id2, 'm', 'tasa');
          licOrdCambio('ars', k, id2, 'v', String(o.curva + 0.5).replace('.', ','));
          licOrdCambio('ars', k, id2, 'vn', '1.000.000');
          const r2 = licOrdCalc(o, licOrdLista(o).find(x => x.id === id2), PX);
          const g = LIC_CHARTS.ars['lic-prox-g-' + o.i.clase];
          const cruces = g && g.data.datasets.find(d => d._rol === 'orden' && d._k === k);
          const celda = (document.getElementById('lic-o-' + id2 + '-c') || {}).textContent;
          const montoTxt = (document.getElementById('lic-o-' + id2 + '-d') || {}).textContent;
          licFoco('ars', o.i.clase);
          const solos = document.querySelectorAll('#lic-prox-graf canvas').length;
          licOrdArrastrar('ars', k, id1, o.curva + 1);
          const ord1 = licOrdLista(o).find(x => x.id === id1), r3 = licOrdCalc(o, ord1, PX);
          const F = licOrdFilas('ars');
          // Ampliada, el panel muestra todas las órdenes: las de esa curva,
          // destacadas. Pararse en una orden de otra curva la amplía.
          const panel = [...document.querySelectorAll('#lic-prox-ord tbody tr[data-clase]')];
          const dest = panel.filter(tr => tr.classList.contains('destacada'));
          const resalta = dest.length > 0 && dest.every(tr => tr.dataset.clase === o.i.clase)
            && panel.some(tr => tr.dataset.clase !== o.i.clase && tr.classList.contains('atenuada'));
          const otra = PE.findIndex(x => x.i.clase !== o.i.clase && x.cu);
          let auto = null;
          if (otra >= 0) {
            const inp = document.getElementById('lic-o-' + licOrdLista(PE[otra])[0].id + '-v');
            inp.focus(); auto = LIC_ESTADO.ars.foco === PE[otra].i.clase && document.activeElement === inp; inp.blur();
          }
          // La cantidad, con separadores de miles mientras se escribe.
          const q = document.createElement('input');
          const miles = ['2000000', '1234567,5', '1.000.00'].map(v => { q.value = v; licMiles(q); return q.value; });
          licFoco('ars', null);
          out.sim = { fams, lienzos, b0: r1.vsBono, c50: r2.vsCurva, monto: r2.monto, precio: r2.oferta && r2.oferta.precio, montoTxt, celda,
            cruces: cruces ? cruces.data.length : 0, solos, arrastre: r3.vsCurva, modo: licOrdModo(o, ord1),
            csv: F.filas.length, fila: F.filas[0], ticker: o.i.ticker, resalta, auto, miles };
        }
        // El globo de cada punto: tasa, precio y días, uno por renglón.
        {
          const id = Object.keys(LIC_CHARTS.ars).find(x => x.startsWith('lic-prox-g-')), g = id && LIC_CHARTS.ars[id];
          const dm = g && g.data.datasets.find(d => d._rol === 'mercado');
          const it = dm && { raw: dm.data[0], dataset: dm, parsed: { x: dm.data[0].x, y: dm.data[0].y } };
          const L = it ? g.options.plugins.tooltip.callbacks.label(it) : null;
          out.globo = { lineas: L, tasa: !!L && L.some(x => /^Tasa: [\d.,−-]+% /.test(x)), precio: !!L && L.some(x => /^Precio: (US)?\$ [\d.,]+/.test(x)),
            dias: !!L && L.some(x => /^Días: \d+$/.test(x)), clic: !!g && typeof g.options.onClick === 'function' };
        }
        // El precio desde la solapa: el de la calculadora, que mueve el punto.
        {
          const c = (PX.E.find(o => o.cu && o.sec !== 'BON') || {}).i;
          if (c) {
            licPxAbrir('ars', c.clase);
            const inp = [...document.querySelectorAll(`#lic-px-${c.clase} input.lic-px-in:not([disabled])`)].find(x => x.value);
            if (inp) {
              const tk = inp.dataset.tk, b0 = licBonoApp(tk), listas = [LECAPS, CER_BONDS, TAMAR_BONDS, DLK_BONDS];
              const antes = listas.map(L => { const i = L.findIndex(x => x.ticker === tk); return i >= 0 ? [L, i, L[i]] : null; }).filter(Boolean);
              const nuevo = +(licPxDe(inp.dataset.sector, b0) * 1.02).toFixed(2);
              inp.value = String(nuevo).replace('.', ',');
              inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
              await espera(1200);
              const b1 = licBonoApp(tk), g = LIC_CHARTS.ars['lic-prox-g-' + c.clase];
              const q = g && (g.data.datasets.find(d => d._rol === 'mercado') || { data: [] }).data.find(x => x.t === tk);
              out.pxSolapa = { tk, nuevo, lista: b1.precio, mano: b1.manualOverride === true, punto: q && q.px, esperado: `$ ${licN(nuevo)} c/100 VN`, filas: document.querySelectorAll(`#lic-px-${c.clase} tbody tr`).length };
              antes.forEach(([L, i, b]) => { L[i] = b; });
              // Un refresco mientras se escribe no guarda lo escrito ni lo borra.
              const inp2 = document.getElementById(inp.id), p2 = licBonoApp(tk).precio;
              if (inp2) {
                inp2.focus(); inp2.value = '1,5';
                await licRenderProximo('ars');
                const inp3 = document.getElementById(inp.id);
                out.pxSolapa.tipeo = !!inp3 && inp3.value === '1,5' && document.activeElement === inp3 && licBonoApp(tk).precio === p2;
                inp3.value = inp3.dataset.ini; inp3.blur();
              }
              savePortfolio(); tamarSaveBonds(); dlkSaveBonds();
              DATA = LECAPS.map(enrich); CER_DATA = CER_BONDS.map(cerEnrich); TAMAR_DATA = TAMAR_BONDS.map(tamarEnrich); DLK_DATA = DLK_BONDS.map(dlkEnrich);
            }
            LIC_ESTADO.ars.px = {};
          }
        }
      } finally {
        LIC_ESTADO.ars.foco = null;
        LIC_ORD = null;
        try { localStorage.removeItem(LIC_ORD_LS); } catch (e) {}
        D.llamado = llOrig;
        await licRenderProximo('ars');
      }
    }
    // Dollar linked: el bono a emitir se integra con el A3500 del día hábil
    // anterior —el que informa el comunicado— y el secundario cotiza con el de
    // ese día. El precio en dólares se pasa a pesos con el primero y a dólares
    // del mercado con el segundo.
    {
      const con = D.licitaciones.filter(l => l.a3500 > 0).slice(-3);
      const emOk = con.map(l => { const e = licTCEmision(l.fecha); return !e.est && Math.abs(e.v - l.a3500) < 0.01; });
      const l = con[con.length - 1], T = l && licTCDe(l);
      const liq = addHabiles(TODAY, 2), let1 = { nombre: 'LETRA DEL TESORO NACIONAL VINCULADA AL DÓLAR ESTADOUNIDENSE CERO CUPÓN', clase: 'dl' };
      const tasa2 = licTasaDe(let1, 'DLK', 980, liq, { mer: 1600, em: 1608 }, 100), tasa1 = licTasaDe(let1, 'DLK', 980, liq, 1600, 100);
      const esperada = dlkCalcTNA((Math.pow(1000 / (980 * 1608 / 1600), 365 / 100) - 1) * 100, 100);
      const bono = DLK_BONDS.find(b => b.precio > 0 && b.vcto > hoyAR());
      const mot = bono && licTasaMotor('DLK', bono, 99 * 1608, liq, 1600);
      const conBono = bono && licTasaDe({ ticker: bono.ticker, clase: 'dl' }, 'DLK', 990, liq, { mer: 1600, em: 1608 }, 100);
      out.tcDl = { emOk, de: T && { em: T.em === l.a3500, mer: T.mer === (licA3500En(l.fecha) || l.a3500) },
        // Integrado a un A3500 más alto, cada dólar ofrecido cuesta más pesos: menos tasa.
        letra: Math.abs(tasa2 - esperada) < 1e-9 && tasa2 < tasa1, bono: !bono || (!!mot && Math.abs(conBono - mot.v) < 1e-9),
        enUsd: licEnUsd({ clase: 'dual', dual: 'dl' }, 'TAMAR') && licEnUsd({ clase: 'dl' }, 'DLK') && !licEnUsd({ clase: 'usd' }, 'BON') && !licEnUsd({ clase: 'dual', dual: 'cer' }, 'TAMAR') };
    }
    // Tus órdenes contra el resultado: con órdenes cargadas para la última
    // licitación, la que ofrece más que el corte entra, la que ofrece justo el
    // corte entra al corte y la que ofrece menos queda afuera; lo adjudicado se
    // paga al precio de corte. Con el llamado siguiente pasan al historial y se
    // siguen viendo.
    {
      const ult = D.licitaciones[D.licitaciones.length - 1];
      const iP = licCalcular(ult).ins.find(i => i.ronda !== 2 && !i.desierto && i.precio > 0 && i.sec !== 'DLK' && i.sec !== 'BON' && licEnVista(i, 'pesos'));
      if (iP) {
        const c = licClave(iP);
        const ords = [['si', iP.precio + 1], ['corte', iP.precio], ['no', iP.precio - 1]]
          .map(([e, p], k) => ({ e, ord: { id: 'smk' + k, modo: 'precio', valor: licN(p), vn: '1.000.000', monto: '', base: 'vn' } }));
        LIC_ORD = { fecha: ult.fecha, ordenes: { [c]: ords.map(x => x.ord) } };
        LIC_ESTADO.ars.sel = ult.fecha;
        try {
          licRenderResultado('ars');
          const T = licOrdContra(ult, 'pesos'), F = T ? T.filas : [];
          const caja = document.querySelector('#lic-res-c .lic-tus');
          const conPago = F.filter(x => x.pagas > 0);
          out.tus = { ticker: iP.ticker, filas: caja ? caja.querySelectorAll('tbody tr').length : 0,
            estados: F.map(x => x.estado).join(), esperados: ords.map(x => x.e).join(), nPaga: conPago.length,
            paga: conPago.every(x => Math.abs(x.pagas - 1e6 * iP.precio / 1000) < 1e-6) };
          // Hasta dos hábiles después, arriba de la tabla y abiertas; después,
          // abajo y plegadas, con el resumen a la vista. Plegarlas a mano se
          // respeta al repintar.
          const lugar = () => {
            const cj = document.querySelector('#lic-res-c .lic-tus');
            const tabla = [...document.querySelectorAll('#lic-res-c table')].find(t => !t.closest('.lic-tus'));
            return cj && tabla ? { arriba: !!(cj.compareDocumentPosition(tabla) & Node.DOCUMENT_POSITION_FOLLOWING),
              abierta: !cj.querySelector('.lic-tus-c').hidden, filas: cj.querySelectorAll('tbody tr').length, cj } : null;
          };
          const orig = licOrdReciente;
          try {
            licOrdReciente = () => true; licRenderResultado('ars');
            const nueva = lugar();
            nueva.cj.querySelector('.lic-plegar').click();
            licRenderResultado('ars');
            const aMano = lugar();
            LIC_ESTADO.ars.tus = {};
            licOrdReciente = () => false; licRenderResultado('ars');
            const vieja = lugar();
            out.tus.lugar = { nueva: [nueva.arriba, nueva.abierta], aMano: aMano.abierta, vieja: [vieja.arriba, vieja.abierta, vieja.filas] };
          } finally { licOrdReciente = orig; LIC_ESTADO.ars.tus = {}; }
          licOrdenes('2099-12-31');
          out.tus.archivo = LIC_ORD.fecha === '2099-12-31' && Array.isArray((licOrdDe(ult.fecha) || {})[c]);
        } finally {
          LIC_ORD = null;
          try { localStorage.removeItem(LIC_ORD_LS); localStorage.removeItem(LIC_ORD_HIST_LS); } catch (e) {}
          LIC_ESTADO.ars.sel = null;
          licRenderResultado('ars');
        }
      }
    }
    // El rollover: el de Finanzas cuando lo informa y, si no, el estimado sobre
    // el total de vencimientos, con un detalle que cuadra.
    {
      const crono = new Set((D.cronograma || []).map(c => c[1]));
      const prog = D.licitaciones.filter(l => l.fuente === 'Finanzas' && crono.has(l.fecha) && l.fecha >= '2025-01-01' && l.liquidacion && l.liquidacion <= hoyAR());
      const est = D.licitaciones.filter(l => l.vencEst && l.vencEst.total > 0);
      const cuadra = est.every(l => Math.abs(l.vencEst.detalle.reduce((s, x) => s + x[3], 0) - l.vencEst.total) <= 2
        && l.vencEst.detalle.every(x => Math.abs(x[1] * x[2] / 100 - x[3]) <= Math.max(2, x[3] * 1e-4)));
      const ofi = D.licitaciones.find(l => l.rollover != null);
      out.roll = { prog: prog.length, con: prog.filter(l => licRollover(l)).length, est: est.length, cuadra,
        oficialManda: !ofi || licRollover(ofi).est === false,
        texto: licRolloverTexto(licRollover(D.licitaciones[D.licitaciones.length - 1])) };
      // En la vista con la que abre la página, Pesos, la tarjeta lo muestra.
      LIC_ESTADO.ars.sel = null; licRenderResultado('ars');
      const tarjeta = [...document.querySelectorAll('#lic-res-c > div:nth-of-type(2) > div')].find(d => d.textContent.startsWith('Rollover'));
      out.roll.vista = LIC_ESTADO.ars.ver;
      out.roll.tarjeta = tarjeta ? tarjeta.textContent.replace(/^Rollover( estimado)?i?/, '').trim() : null;
    }
    // Dólares: la misma página, arrancando con los Bonares.
    switchSection('usd'); switchUsdTab('usd-licitaciones');
    await espera(1500);
    const pu = document.getElementById('page-usd-licitaciones');
    out.usd = { visible: pu.style.display !== 'none', ver: LIC_ESTADO.usd.ver,
      soloUsd: [...document.querySelectorAll('#ulic-res-c tbody tr td:first-child')].every(td => /Bonares/.test(td.textContent)),
      filas: document.querySelectorAll('#ulic-res-c tbody tr').length };
    licVer('usd', 'todos');
    out.todos = document.querySelectorAll('#ulic-res-c tbody tr').length;
    licVer('usd', 'usd');
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  if (lic.error || !lic.n) check(false, 'se leen las licitaciones', lic.error || 'sin datos');
  else {
    check(lic.n >= 40 && lic.crono >= 40 && lic.forma && lic.ordenadas,
          'licitaciones.json trae el historial desde 2025, el cronograma y cada instrumento con su tipo y su monto',
          JSON.stringify({ n: lic.n, crono: lic.crono, forma: lic.forma, ordenadas: lic.ordenadas }));
    check(!lic.conTotales.length, 'cada licitación de Finanzas trae el total adjudicado', lic.conTotales.join(', '));
    const motores = ['tf', 'cer', 'tamar', 'dl'].filter(k => lic[k]);
    check(motores.length >= 3 && motores.every(k => lic[k].ok),
          'la tasa de corte sale del mismo motor que la calculadora, con el precio por cada VNO 1.000',
          JSON.stringify(motores.map(k => [k, lic[k].t, lic[k].ok])));
    check(lic.filas === lic.esperadas && lic.esperadas > 0 && lic.tiles >= 5,
          'el resultado muestra una fila por instrumento y los cinco indicadores', `${lic.sel}: ${lic.filas}/${lic.esperadas} filas, ${lic.tiles} tarjetas`);
    check(lic.premio && lic.conPremio > 0 && lic.premioMax < LIC_PREMIO_MAX_SMOKE,
          'el premio es corte menos mercado, en pb, y queda en un rango creíble', JSON.stringify({ con: lic.conPremio, max: Math.round(lic.premioMax) }));
    check(lic.ayuda.botones >= 6 && lic.ayuda.globo && lic.ayuda.seVa,
          'las explicaciones de Licitaciones van detrás de un botón "i" que muestra el texto al pasar el mouse', JSON.stringify(lic.ayuda));
    check(lic.secciones === 6 && lic.meses === 12 && lic.graficos >= 3 && lic.proxima,
          'próxima licitación, resultado, colocación, plazos, premios y cronograma', JSON.stringify({ s: lic.secciones, m: lic.meses, g: lic.graficos }));
    const es = lic.estimado;
    if (!es) omitir('el próximo llamado trae el precio en curva y con premio', 'no quedan licitaciones en el cronograma publicado');
    else check(es.filas === es.esperadas && es.esperadas > 0 && es.vuelve > 0 && es.vuelveOk && (!es.hist || (es.conPremio > 0 && es.baja > 0 && es.bajaOk)),
          'el próximo llamado trae el precio en curva y con premio: el de curva vuelve a dar su tasa y el premio baja el precio', JSON.stringify(es));
    if (es && es.caucion == null) omitir('el secundario se lleva a la liquidación con la caución', 'sin caución de BYMA');
    else if (es) check(es.lleva > 0 && es.llevaOk && es.mismoVto,
          'el secundario se lleva a la liquidación con la caución, y lo nuevo va en la curva al mismo vencimiento', JSON.stringify(es));
    const sm = lic.sim;
    const ORD = 'órdenes: un gráfico por curva, premio contra el bono y la curva, monto, arrastre en el ampliado y CSV de back office';
    if (es && !sm) omitir(ORD, 'ningún instrumento de la última licitación cotiza hoy');
    else if (sm) check(sm.lienzos === sm.fams && Math.abs(sm.b0) < 0.5 && Math.abs(sm.c50 - 50) < 1e-6 && /^\+50$/.test((sm.celda || '').trim())
          && Math.abs(sm.monto - 1e6 * sm.precio / 1000) < 1e-6 && sm.montoTxt && sm.cruces === 2 && sm.solos === 1
          && Math.abs(sm.arrastre - 100) < 1 && sm.modo === 'precio' && sm.csv === 1 && sm.fila && sm.fila[0] === sm.ticker && sm.fila[2] === 1e6
          && Math.abs(sm.fila[3] - sm.monto) < 0.01, ORD, JSON.stringify(sm));
    if (sm) check(sm.resalta && sm.auto !== false && sm.miles.join('|') === '2.000.000|1.234.567,5|100.000',
          'ampliada, el panel muestra todas las órdenes y destaca las de esa curva; pararse en otra la amplía; VN con separadores',
          JSON.stringify({ resalta: sm.resalta, auto: sm.auto, miles: sm.miles }));
    if (sm) check(lic.globo && lic.globo.tasa && lic.globo.precio && lic.globo.dias && lic.globo.clic,
          'el globo de cada punto de la próxima licitación dice tasa, precio y días, y un clic abre su precio', JSON.stringify(lic.globo));
    const ps = lic.pxSolapa;
    if (sm && !ps) omitir('el precio se cambia desde Licitaciones', 'ninguna curva con bonos editables');
    else if (ps) check(ps.lista === ps.nuevo && ps.mano && ps.punto === ps.esperado && ps.filas >= 4 && ps.tipeo === true,
          'el precio se cambia desde Licitaciones: es el de la calculadora, queda a mano y mueve el punto del gráfico', JSON.stringify(ps));
    const tdl = lic.tcDl;
    check(tdl && tdl.emOk.length > 0 && tdl.emOk.every(Boolean) && tdl.de && tdl.de.em && tdl.de.mer && tdl.letra && tdl.bono && tdl.enUsd,
          'dólar linked: el bono a emitir va con el A3500 de la víspera (el del comunicado) y el secundario con el del día', JSON.stringify(tdl));
    const TUS = 'tus órdenes contra el resultado: arriba del corte entra, en el corte entra al corte, abajo queda afuera; se paga al corte y el llamado siguiente las guarda';
    const tu = lic.tus;
    if (!tu) omitir(TUS, 'la última licitación no trae un instrumento en pesos con precio de corte');
    else check(tu.filas === 3 && tu.estados === tu.esperados && tu.nPaga === 2 && tu.paga && tu.archivo, TUS, JSON.stringify(tu));
    if (tu) check(tu.lugar && tu.lugar.nueva.join() === 'true,true' && tu.lugar.aMano === false && tu.lugar.vieja.join() === 'false,false,3',
          'tus órdenes van arriba y abiertas hasta dos hábiles después de la licitación; después, abajo del resultado y plegadas', JSON.stringify(tu.lugar));
    const ro = lic.roll;
    check(ro && ro.con >= ro.prog * 0.8 && ro.est >= 20 && ro.cuadra && ro.oficialManda && ro.texto !== '—'
          && ro.vista === 'pesos' && ro.tarjeta && ro.tarjeta !== '—',
          'el rollover está en casi todas las licitaciones: el de Finanzas si lo informa, si no estimado con un detalle que cuadra', JSON.stringify(ro));
    check(lic.plegar && lic.plegar.plegado && lic.plegar.vuelve && lic.plegar.grafico,
          'cada módulo de Licitaciones se pliega desde su título, se recuerda y al desplegarse se repinta', JSON.stringify(lic.plegar));
    check(lic.usd.visible && lic.usd.ver === 'usd' && lic.usd.soloUsd && lic.todos >= lic.usd.filas,
          'en dólares la misma página arranca con los Bonares, y Todos suma el resto', JSON.stringify({ ...lic.usd, todos: lic.todos }));
  }

  // Calculadoras: un precio escrito en la tabla mueve el bono en el gráfico; un
  // bono destildado sale del gráfico y de la curva, queda atenuado en la tabla
  // y el desplegable "Bonos" lo cuenta. En pesos y en dólares.
  console.log('\nCalculadoras: precio y bonos en el gráfico');
  const calc = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    try { localStorage.removeItem('bonosAR_calc_excluidos_v1'); } catch (e) {}
    const editar = (sec, t, nuevo) => {
      if (sec === 'cer') { cerEditingCell = { ticker: t, col: 'precio' }; cerRenderTable(); document.getElementById('cer-ci-input').value = String(nuevo); cerCommitCell(); }
      else { tamarEditingCell = { ticker: t }; tamarRenderTable(); document.getElementById('tamar-ci-input').value = String(nuevo); tamarCommitCell(); }
    };
    for (const sec of ['cer', 'tamar']) {
      switchSection('pesos'); switchTab(sec); await espera(1200);
      const ch = () => sec === 'cer' ? cerTabChart : tamarTabChart;
      const punto = t => { const d = ch() && ch().data.datasets[1].data.find(x => x.ticker === t); return d ? d.y : null; };
      // Uno con plazo: a pocos días del vencimiento, un 2% de precio deja la TIR
      // sin calcular y el punto sale del gráfico, que es lo correcto.
      const d0 = ch() && ch().data.datasets[1].data.find(x => x.precio > 0 && x.x > 60);
      if (!d0) continue;
      const L = sec === 'cer' ? CER_BONDS : TAMAR_BONDS, t = d0.ticker, i = L.findIndex(x => x.ticker === t), orig = { ...L[i] };
      const antes = punto(t);
      editar(sec, t, +(orig.precio * 1.02).toFixed(2));
      out[sec] = { t, antes, despues: punto(t) };
      L[i] = orig;
      if (sec === 'cer') { CER_DATA = CER_BONDS.map(cerEnrich); cerRenderTable(); cerRenderTabChart(); }
      else { TAMAR_DATA = TAMAR_BONDS.map(tamarEnrich); tamarRenderTable(); tamarRenderTabChart(); }
      if (sec !== 'cer') continue;
      // La casilla de la fila saca el bono.
      const n0 = ch().data.datasets[1].data.length;
      const fila = () => [...document.querySelectorAll('#page-cer tr')].find(tr => (tr.querySelector('.c-ticker') || {}).textContent === t);
      const casilla = fila().querySelector('.calc-incl');
      casilla.checked = false; casilla.dispatchEvent(new Event('change', { bubbles: true }));
      out.fuera = { n0, n1: ch().data.datasets[1].data.length, sinPunto: punto(t) == null, atenuada: fila().classList.contains('calc-fuera'),
        oculta: getComputedStyle(fila()).display === 'none',
        boton: (document.querySelector('#calc-bonos-cer .msel-btn') || {}).textContent || '', guardado: calcExcl('cer').has(t) };
      calcTodos('cer', true);
      out.fuera.vuelve = ch().data.datasets[1].data.length === n0 && !fila().classList.contains('calc-fuera') && getComputedStyle(fila()).display !== 'none';
      // Uno que ya fijó se queda en la tabla, atenuado
      const fj = CER_BONDS.find(b => b.precio > 0 && b.vcto > hoyAR() && fijTasas(b));
      if (fj) {
        calcExcluir('cer', fj.ticker, true); await espera(200);
        const ff = [...document.querySelectorAll('#cer-table-body tr')].find(tr => (tr.querySelector('.c-ticker') || {}).textContent === fj.ticker);
        out.fuera.fijado = { t: fj.ticker, visible: !!ff && getComputedStyle(ff).display !== 'none' && ff.classList.contains('calc-fijado') };
        calcExcluir('cer', fj.ticker, false);
      }
    }
    // LECAP y Bonares, desde el desplegable.
    switchTab('lecap'); await espera(1000);
    if (curveChart) {
      const n0 = curveChart.data.datasets[0].data.length, t = DATA.find(r => r.dias > 0 && r.precio != null).ticker;
      calcExcluir('tf', t, true);
      out.lecap = { n0, n1: curveChart.data.datasets[0].data.length };
      calcTodos('tf', true);
    }
    switchSection('usd'); switchUsdTab('usd-bonares'); await espera(2000);
    const F = USD_FAM.bon;
    if (F.chart) {
      const n0 = F.chart.data.datasets[0].data.length, t = F.chart.data.datasets[0].data[0].ticker;
      calcExcluir('bon', t, true);
      out.bon = { n0, n1: F.chart.data.datasets[0].data.length, boton: (document.querySelector('#calc-bonos-bon .msel-btn') || {}).textContent || '' };
      calcTodos('bon', true);
    }
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  for (const sec of ['cer', 'tamar']) {
    const c = calc[sec];
    if (!c) omitir(`${sec.toUpperCase()}: el precio escrito en la tabla mueve el bono en el gráfico`, 'sin bonos con precio en el gráfico');
    else check(c.antes != null && c.despues != null && Math.abs(c.despues - c.antes) > 1e-6,
          `${sec.toUpperCase()}: el precio escrito en la tabla mueve el bono en el gráfico`, JSON.stringify(c));
  }
  const fu = calc.fuera;
  if (!fu) omitir('un bono destildado sale del gráfico y de la curva, de la tabla, y el desplegable lo cuenta', 'sin gráfico CER');
  else check(fu.n1 === fu.n0 - 1 && fu.sinPunto && fu.atenuada && fu.oculta && fu.guardado && /Bonos · \d+\/\d+/.test(fu.boton) && fu.vuelve,
        'un bono destildado sale del gráfico y de la curva, se oculta en la tabla, y el desplegable lo cuenta', JSON.stringify(fu));
  if (fu && fu.fijado) check(fu.fijado.visible, 'uno que ya fijó, destildado, se queda en la tabla atenuado', JSON.stringify(fu.fijado));
  else omitir('un indexado fijado destildado sigue en la tabla', 'ningún CER fijado hoy');
  check(calc.lecap && calc.lecap.n1 === calc.lecap.n0 - 1 && calc.bon && calc.bon.n1 === calc.bon.n0 - 1 && /Bonos/.test(calc.bon.boton),
        'en LECAP y en Bonares también: el desplegable saca el bono del gráfico', JSON.stringify({ lecap: calc.lecap, bon: calc.bon }));

  // RUN: las puntas de todos los bonos en pesos, por tipo, con sus cantidades.
  console.log('\nRUN');
  const run = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const antes = localStorage.getItem('bonosAR_run_v1');
    localStorage.removeItem('bonosAR_run_v1');
    const out = {};
    try {
      switchSection('pesos'); switchTab('run');
      await espera(600);
      out.fmt = [runCant(4992952926), runCant(15e6), runCant(508550), runCant(2111784), runCant(0), runPx(129.043), runPx(103.5), runPx(null)].join('|');
      out.leer = [runLeerPx('1.434,50'), runLeerPx('129.045'), runLeerPx('129,045'), runLeerPx(''), runLeerPx('abc')].join('|');
      const tablas = [...document.querySelectorAll('#page-run .run-tabla')];
      out.tipos = tablas.map(x => x.querySelector('.run-tipo input.run-grupo').dataset.g).join('|');
      out.cols = tablas.every(x => [...x.querySelectorAll('thead tr:last-child th')].map(h => h.textContent).join('|') === 'Ticker|Bid Size|Bid Px|Offer Px|Offer Size');
      const G = runGrupos();
      out.filas = tablas.reduce((s, x) => s + x.querySelectorAll('tbody tr').length, 0) === G.reduce((s, g) => s + g[1].length, 0);
      const duales = dualCombos('TAMAR');
      out.dualesAparte = G.filter(g => g[0] !== 'DUALES').every(g => g[1].every(b => !duales.has(b.ticker)));
      out.sinPeso = ![...document.querySelectorAll('#page-run input.run-in')].some(x => /\$/.test(x.value));
      out.nav = !!document.querySelector('#page-run .calc-nav button[aria-current]');
      const b = G.flatMap(g => g[1]).find(x => x.bid > 0 && x.ask > 0);
      if (b) {
        const inp = c => document.querySelector(`#page-run input.run-in[data-t="${b.ticker}"][data-c="${c}"]`);
        // A dos decimales: el bid para abajo y el offer para arriba.
        out.trae = Math.abs(runLeerPx(inp('bid').value) - runRedondeo(b.bid, 'bid')) < 1e-9 && Math.abs(runLeerPx(inp('ask').value) - runRedondeo(b.ask, 'ask')) < 1e-9;
        out.redondeo = [runRedondeo(129.043, 'bid'), runRedondeo(129.043, 'ask'), runRedondeo(129.04, 'bid'), runRedondeo(129.04, 'ask'),
          runRedondeo(101.2351, 'ask'), runRedondeo(0.995, 'bid'), runRedondeo(1434.5, 'ask'), runRedondeo(null, 'bid')].join('|');
        out.lados = G.flatMap(g => g[1]).filter(x => x.ticker in runEstado().byma).every(x => {
          const m = runEstado().byma[x.ticker], dos = v => v == null || Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
          return dos(m.bid) && dos(m.ask) && (m.bid == null || (m.bid <= x.bid + 1e-9 && x.bid - m.bid < 0.01))
            && (m.ask == null || (m.ask >= x.ask - 1e-9 && m.ask - x.ask < 0.01));
        });
        // BYMA se mueve y el run no
        const bid0 = b.bid;
        b.bid = +(bid0 * 1.01).toFixed(3);
        runRender(true);
        out.fijo = Math.abs(runLeerPx(inp('bid').value) - runRedondeo(bid0, 'bid')) < 1e-9;
        // Se edita un precio y una cantidad
        const ed = inp('bid');
        ed.focus(); ed.value = '101,5'; ed.dispatchEvent(new Event('change', { bubbles: true }));
        const q = inp('qb');
        q.focus(); q.value = '3b'; q.dispatchEvent(new Event('change', { bubbles: true })); q.blur();
        await espera(50);
        const E = runEstado();
        out.edita = E.px[b.ticker].bid === 101.5 && E.q[b.ticker].bid === '3B';
        out.marcado = inp('bid').classList.contains('run-ed') && inp('qb').value === '3B';
        // Traer de BYMA: los precios vuelven a los de pantalla; las cantidades quedan
        await runTraer({ sinPedir: true, sinConfirmar: true });
        const E2 = runEstado();
        out.traer = Math.abs(E2.px[b.ticker].bid - runRedondeo(b.bid, 'bid')) < 1e-9 && E2.q[b.ticker].bid === '3B' && !!E2.tomado && !inp('bid').classList.contains('run-ed');
        b.bid = bid0;
        // Destildado: no sale al exportar
        const casilla = document.querySelector(`#page-run input.run-incl[data-t="${b.ticker}"]`);
        casilla.checked = false; casilla.dispatchEvent(new Event('change', { bubbles: true }));
        await espera(50);
        const txt = runTexto();
        out.excluye = runEstado().fuera.includes(b.ticker) && !txt.split('\n').some(l => l.split(/\s+/)[0] === b.ticker)
          && /^Ticker +Bid Size/.test(txt) && !/RUN/.test(txt) && !/RUN/.test(runHtml())
          && !!document.querySelector(`#page-run input.run-incl[data-t="${b.ticker}"]`).closest('tr.run-fuera');
        const cv = runImagen();
        out.imagen = cv.width > 300 && cv.height > 200;
      }
      // La casilla de cada tabla la saca de la copia general, sin tocar sus bonos,
      // y cada tabla se exporta sola
      const tipo2 = G.find(g => g[1].length >= 2);
      if (tipo2) {
        const casG = () => document.querySelector(`#page-run input.run-grupo[data-g="${tipo2[0]}"]`);
        const fuera0 = runEstado().fuera.slice().sort().join();
        runGrupo(tipo2[0], false); await espera(50);
        const general = runTexto().split('\n');
        out.grupo = { casilla: !casG().checked, fueraDeGeneral: !general.includes(tipo2[0]) && G.filter(g => g[0] !== tipo2[0]).some(g => general.includes(g[0])),
          bonosIgual: runEstado().fuera.slice().sort().join() === fuera0, sola: runTexto(tipo2[0]).split('\n').includes(tipo2[0]),
          marcada: !!casG().closest('section.run-sin-general') };
        runGrupo(tipo2[0], true); await espera(50);
        out.grupo.vuelve = casG().checked && runTexto().split('\n').includes(tipo2[0]);
        const txtG = runTexto(tipo2[0]), lineas = txtG.split('\n');
        out.grupo.solo = lineas.includes(tipo2[0]) && G.filter(g => g[0] !== tipo2[0]).every(g => !lineas.includes(g[0]));
        const htmlG = runHtml(tipo2[0]);
        const incG = tipo2[1].filter(x => !runEstado().fuera.includes(x.ticker)).length;
        // Tab: de un precio al siguiente, sin las cantidades y salteando los destildados
        const [b0, b1, b2] = tipo2[1].length >= 3 ? tipo2[1] : [tipo2[1][0], null, tipo2[1][1]];
        runIncluir(b0.ticker, true);
        if (b1) runIncluir(b1.ticker, false);
        await espera(50);
        const celda = (tk, c) => document.querySelector(`#page-run input.run-in[data-t="${tk}"][data-c="${c}"]`);
        const tab = (x, shift) => x.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: !!shift, bubbles: true }));
        celda(b0.ticker, 'bid').focus(); tab(document.activeElement);
        const a1 = document.activeElement.dataset.t + ':' + document.activeElement.dataset.c;
        tab(document.activeElement);
        const a2 = document.activeElement.dataset.t + ':' + document.activeElement.dataset.c;
        tab(document.activeElement, true);
        const a3 = document.activeElement.dataset.t + ':' + document.activeElement.dataset.c;
        document.activeElement.blur();
        out.tab = { a1, a2, a3, ok: a1 === b0.ticker + ':ask' && a2 === b2.ticker + ':bid' && a3 === b0.ticker + ':ask' };
        if (b1) runIncluir(b1.ticker, true);
        // Ocultar: no se ve en la tabla ni sale al exportar; el desplegable lo cuenta
        runVer(tipo2[0], b0.ticker, false); await espera(50);
        const sec = [...document.querySelectorAll('#page-run section[data-g]')].find(x => x.dataset.g === tipo2[0]);
        out.ocultar = { fila: !celda(b0.ticker, 'bid'), exporta: !runTexto(tipo2[0]).split('\n').some(l => l.split(/\s+/)[0] === b0.ticker),
          boton: (sec.querySelector('.msel-btn') || {}).textContent || '', guardado: runEstado().ocultos.includes(b0.ticker) };
        runVerTodos(tipo2[0], false); await espera(50);
        out.ocultar.vacia = !!sec.querySelector('td.run-vacia');
        runVerTodos(tipo2[0], true); await espera(50);
        out.ocultar.vuelve = !!celda(b0.ticker, 'bid') && !runEstado().ocultos.length;
        out.grupo.tab = out.tab; out.grupo.ocultar = out.ocultar;
        out.grupo.html = /^<table/.test(htmlG) && (htmlG.match(/<tr>/g) || []).length === 2 + incG;
        out.grupo.botones = [...document.querySelectorAll(`#page-run .run-mini[data-g="${tipo2[0]}"]`)].map(x => x.dataset.acc).join('|') === 'img|png|tabla'
          && !/WhatsApp/.test(document.getElementById('page-run').textContent);
      }
      switchTab('breakeven');
    } finally {
      if (antes == null) localStorage.removeItem('bonosAR_run_v1'); else localStorage.setItem('bonosAR_run_v1', antes);
    }
    return out;
  });
  check(run.fmt === '5B|15M|509k|2,1M||129,043|103,50|' && run.leer === '1434.5|129.045|129.045||',
        'RUN: las cantidades en k, M y B, los precios sin "$", y lo escrito se lee con coma o con punto', run.fmt + ' · ' + run.leer);
  check(/^TASA FIJA\|CER\|TAMAR(\|DUALES)?(\|DLK)?$/.test(run.tipos) && run.cols && run.filas && run.dualesAparte && run.sinPeso && run.nav,
        'RUN: todos los bonos en pesos por tipo, con Ticker, Bid Size, Bid Px, Offer Px y Offer Size, y los duales aparte', JSON.stringify(run));
  if (run.trae === undefined) omitir('RUN: precios de BYMA, fijos y editables', 'sin libro');
  else {
    check(run.trae && run.fijo, 'RUN: trae los precios de BYMA y no se mueven aunque cambie la pantalla', JSON.stringify(run));
    check(run.redondeo === '129.04|129.05|129.04|129.04|101.24|0.99|1434.5|' && run.lados,
          'RUN: los precios de BYMA llegan a dos decimales, el bid para abajo y el offer para arriba', JSON.stringify({ redondeo: run.redondeo, lados: run.lados }));
    check(run.edita && run.marcado && run.traer, 'RUN: precios y cantidades se editan y se guardan; traer de BYMA cambia los precios y deja las cantidades', JSON.stringify(run));
    check(run.excluye && run.imagen, 'RUN: lo destildado no sale al exportar, y se arma la imagen y el texto', JSON.stringify(run));
  }
  if (run.grupo) {
    const gr = run.grupo;
    check(gr.casilla && gr.fueraDeGeneral && gr.bonosIgual && gr.sola && gr.marcada && gr.vuelve,
          'RUN: la casilla de cada tabla la saca de la copia general sin tocar sus bonos, y la tabla se sigue exportando sola', JSON.stringify(gr));
    check(gr.solo && gr.html && gr.botones, 'RUN: cada tabla se exporta sola, como imagen o como tabla (HTML)', JSON.stringify(gr));
    check(gr.tab && gr.tab.ok, 'RUN: Tab va de un precio al siguiente, sin las cantidades y salteando los destildados; Shift+Tab vuelve', JSON.stringify(gr.tab));
    const oc = gr.ocultar || {};
    check(oc.fila && oc.exporta && /Bonos · \d+\/\d+/.test(oc.boton) && oc.guardado && oc.vacia && oc.vuelve,
          'RUN: cada tabla tiene su desplegable para ocultar bonos, que no se ven ni salen al exportar', JSON.stringify(oc));
  }

  // Px Cierre: todos los bonos en pesos en el orden de la mesa, el orden a
  // elección, y la copia de sólo los precios.
  console.log('\nPx Cierre');
  const pxc = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const antes = localStorage.getItem('bonosAR_pxcierre_v1');
    localStorage.removeItem('bonosAR_pxcierre_v1');
    const out = {};
    try {
      switchSection('pesos'); switchTab('pxcierre');
      await espera(500);
      const G = pxcGrupos(), du = dualCombos('TAMAR');
      out.grupos = G.map(g => g[0]).join('|');
      const de = n => (G.find(g => g[0] === n) || [, []])[1].map(b => b.ticker);
      out.duales = [...du.entries()].filter(([tk]) => G.some(g => g[1].some(b => b.ticker === tk)))
        .every(([tk, k]) => de(k === 'cer' ? 'CER y duales CER/TAMAR' : k === 'dlk' ? 'Dollar linked y duales TAMAR/DLK' : 'Tasa fija').includes(tk));
      out.sinRepetir = (() => { const all = G.flatMap(g => g[1].map(b => b.ticker)); return new Set(all).size === all.length; })();
      out.cab = [...document.querySelectorAll('#page-pxcierre thead th')].map(x => x.textContent).join('|');
      const filas = () => [...document.querySelectorAll('#page-pxcierre tbody tr[data-t]')].map(r => r.dataset.t);
      out.filas = filas().length === G.reduce((s, g) => s + g[1].length, 0);
      // El tipo en su columna, sin filas de grupo
      const tipoDe = tk => { const r = [...document.querySelectorAll('#page-pxcierre tbody tr[data-t]')].find(x => x.dataset.t === tk); return r ? r.children[0].textContent : null; };
      const dCer = [...du.entries()].find(([tk, k]) => k === 'cer' && de('CER y duales CER/TAMAR').includes(tk));
      out.tipos = !document.querySelector('#page-pxcierre tr.pxc-grupo') && (!dCer || tipoDe(dCer[0]) === 'Dual CER/TAMAR')
        && G.every(g => g[0] !== 'TAMAR' || g[1].every(b => tipoDe(b.ticker) === 'TAMAR'));
      const txt = pxcTexto().split('\n');
      out.copia = txt.length === filas().length && pxcFilas().every((x, i) => txt[i] === pxcPx(x.b.precio)) && !/[A-Z]/.test(pxcTexto())
        && (pxcHtml().match(/<tr>/g) || []).length === filas().length;
      // Mover: con la flecha y arrastrando un grupo entero; se guarda y vuelve
      const f0 = filas();
      pxcMover(f0[0], 1); await espera(50);
      out.flecha = filas()[0] === f0[1] && filas()[1] === f0[0] && pxcTexto().split('\n')[0] === pxcPx(pxcFilas()[0].b.precio);
      const ultimo = G[G.length - 1];
      pxcMoverA(ultimo[1].map(b => b.ticker), filas()[0], true); await espera(50);
      out.grupo = filas().slice(0, ultimo[1].length).join() === ultimo[1].map(b => b.ticker).join() && pxcEstado().orden.length === f0.length;
      pxcOrdenOriginal(); await espera(50);
      out.vuelve = filas().join() === f0.join() && !pxcEstado().orden.length;
      out.nav = !!document.querySelector('#page-pxcierre .calc-nav button[aria-current]');
      // Por cada 1 de valor nominal
      out.vn = [pxcPx(129.059), pxcPx(130.96), pxcPx(49645), pxcPx(155740), pxcPx(null)].join('|');
      // Un bono agregado a mano: al final, con su precio escrito, se copia y se quita
      pxcAgregar('ZZ99X'); await espera(100);
      const fm = filas();
      out.mano = { alFinal: fm[fm.length - 1] === 'ZZ99X', repetido: (pxcAgregar(fm[0]), pxcEstado().manuales.length === 1) };
      pxcPrecioManual('ZZ99X', 1.2345); await espera(50);
      const celdaM = [...document.querySelectorAll('#page-pxcierre tbody tr[data-t]')].find(r => r.dataset.t === 'ZZ99X');
      out.mano.precio = !!celdaM && celdaM.children[2].textContent.trim() === '1,2345' && celdaM.children[2].classList.contains('pxc-manual') && celdaM.children[0].textContent === 'A mano';
      out.mano.copia = pxcTexto().split('\n').pop() === '1,2345';
      pxcMover('ZZ99X', -1); await espera(50);
      out.mano.mueve = filas().indexOf('ZZ99X') === fm.length - 2;
      pxcQuitar('ZZ99X'); await espera(50);
      out.mano.quita = !filas().includes('ZZ99X') && !pxcEstado().manuales.length;
      // Quitar uno de la lista: no se ve ni se copia; vuelve con Agregar o con Quitados
      const q0 = filas()[2], n0 = filas().length;
      pxcQuitar(q0); await espera(50);
      out.quitar = { fuera: !filas().includes(q0) && filas().length === n0 - 1 && pxcTexto().split('\n').length === n0 - 1,
        boton: !document.getElementById('pxc-restaurar').hidden };
      pxcAgregar(q0); await espera(50);
      out.quitar.vuelve = filas()[2] === q0 && !pxcEstado().quitados.length;
      pxcQuitar(q0); pxcQuitar(filas()[0]); await espera(50);
      pxcRestaurar(); await espera(50);
      out.quitar.restaura = filas().length === n0 && document.getElementById('pxc-restaurar').hidden;
      // Uno de las calculadoras que ya venció: toma el último precio que tenía la app
      const venc = [...LECAPS, ...CER_BONDS].find(b => b.vcto && b.vcto < hoyAR() && b.precio > 0);
      if (venc) {
        pxcAgregar(venc.ticker); await espera(50);
        await pxcResolver();
        const fv = [...document.querySelectorAll('#page-pxcierre tbody tr[data-t]')].find(r => r.dataset.t === venc.ticker);
        out.vencido = { t: venc.ticker, precio: !!fv && fv.children[2].textContent.trim() === pxcPx(venc.precio) };
        pxcQuitar(venc.ticker);
      }
      switchTab('breakeven');
    } finally {
      if (antes == null) localStorage.removeItem('bonosAR_pxcierre_v1'); else localStorage.setItem('bonosAR_pxcierre_v1', antes);
    }
    return out;
  });
  check(/^(CER y duales CER\/TAMAR)?\|?(Fija \(TY30P\))?\|?(Dollar linked y duales TAMAR\/DLK)?\|?(Tasa fija)?\|?(TAMAR)?$/.test(pxc.grupos) && pxc.grupos.length > 0
        && pxc.duales && pxc.sinRepetir && pxc.cab === 'Tipo|Ticker|Precio|Var. +1% tasa (1 M VN)' && pxc.filas && pxc.nav && pxc.tipos,
        'Px Cierre: todos los bonos en pesos con el orden de la mesa, los duales con su otra pata, y Tipo, Ticker, Precio y la variación con 1% de tasa', JSON.stringify(pxc));
  check(pxc.copia, 'Px Cierre: copiar precios copia sólo los precios, uno por fila, en el orden de la tabla', JSON.stringify(pxc));
  check(pxc.flecha && pxc.grupo && pxc.vuelve, 'Px Cierre: el orden se cambia con las flechas o moviendo un grupo entero, se guarda y vuelve al original', JSON.stringify(pxc));
  check(pxc.vn === '1,29059|1,3096|496,45|1.557,40|', 'Px Cierre: los precios van por cada 1 de valor nominal', pxc.vn);
  const pm = pxc.mano || {};
  check(pm.alFinal && pm.repetido && pm.precio && pm.copia && pm.mueve && pm.quita,
        'Px Cierre: un bono se agrega a mano, al final, con su precio escrito; se copia, se mueve y se quita', JSON.stringify(pm));
  if (!pxc.vencido) omitir('Px Cierre: un bono vencido agregado a mano', 'ningún vencido con precio en las calculadoras');
  else check(pxc.vencido.precio, 'Px Cierre: un bono vencido agregado a mano toma el último precio que tenía la app', JSON.stringify(pxc.vencido));
  const pq = pxc.quitar || {};
  check(pq.fuera && pq.boton && pq.vuelve && pq.restaura, 'Px Cierre: cualquier bono se quita de la lista y vuelve con Agregar o con Quitados', JSON.stringify(pq));

  // La variación del precio con 1% de tasa, en la tasa de cada calculadora,
  // repreciada entera.
  const pxs = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    switchSection('pesos'); switchTab('pxcierre'); await espera(400);
    const F = pxcFilas(), cerca = (a, b, tol) => a != null && b != null && Math.abs(a - b) < tol;
    // Una LECAP: con la TNA simple hay fórmula cerrada para el precio.
    const xl = F.find(x => x.g === 'Tasa fija' && LECAPS.some(b => b.ticker === x.b.ticker) && pxcPrecioFila(x) > 0);
    if (xl) {
      const S = pxcSensib(xl), r = enrich(LECAPS.find(b => b.ticker === xl.b.ticker)), P0 = pxcPrecioFila(xl);
      const P1 = tnaToPrice(calcTNA(P0, r.vf, r.dias) + 1, r.vf, r.dias);
      out.lecap = { t: xl.b.ticker, ok: !!S && cerca(S.P1, P1, 1e-6) && cerca(S.d, (P1 - P0) / 100, 1e-9) && S.d < 0 && S.n === 'la TNA' };
      // Con la duration bajaría de más: la convexidad.
      // (con la duration en TNA, un punto mueve el precio D %, D en años)
      out.lecap.convexo = !!S && Math.abs(S.pct) < r.dias / 365 / (1 + calcTNA(P0, r.vf, r.dias) / 100 * r.dias / 365);
    }
    // Un CER y un TAMAR: la tasa de la calculadora queda un punto arriba.
    const otro = (g, fn) => {
      const x = F.find(y => y.g === g && pxcPrecioFila(y) > 0 && pxcSensib(y));
      if (!x) return null;
      const S = pxcSensib(x);
      return { t: x.b.ticker, ok: cerca(fn(x.b.ticker, S.P1), S.r0 + 1, 1e-5) && S.d < 0 };
    };
    out.cer = otro('CER y duales CER/TAMAR', (t, P) => cerEnrich({ ...CER_BONDS.find(b => b.ticker === t), precio: P }).tir);
    out.tamar = otro('TAMAR', (t, P) => tamarVista(tamarEnrich({ ...TAMAR_BONDS.find(b => b.ticker === t), precio: P })).margenTNA);
    out.dlk = otro('Dollar linked y duales TAMAR/DLK', (t, P) => dlkEnrich({ ...DLK_BONDS.find(b => b.ticker === t), precio: P }).tir);
    // La celda: lo que baja el precio, en positivo, por cada millón de VN y sin
    // decimales, y al lado el %. Se copia con su botón, sin el %.
    const filas = [...document.querySelectorAll('#page-pxcierre tbody tr[data-t]')];
    const celdas = filas.map(r => r.children[3]);
    out.celdas = celdas.length === F.length && celdas.every(td => td && td.classList.contains('pxc-sens'));
    const conDato = celdas.filter(td => td.querySelector('.pxc-sens-pct'));
    out.formato = conDato.length > 0 && conDato.every(td => /^\d{1,3}(\.\d{3})*$/.test(td.firstChild.textContent.trim())
      && /^\d+,\d{2}%$/.test(td.querySelector('.pxc-sens-pct').textContent) && /sube 1 punto/.test(td.title) && /1\.000\.000/.test(td.title));
    out.cuantos = conDato.length + '/' + celdas.length;
    if (xl) {
      const S = pxcSensib(xl);
      out.millon = pxcSensValor(S) > 0 && Math.abs(pxcSensValor(S) + S.d * 1e6) < 1e-9 && pxcSensFmt(1234.6) === '1.235' && pxcSensFmt(-5) === '−5' && pxcSensFmt(null) === '';
    }
    const col = pxcSensCol();
    out.copia = !/%/.test(pxcTexto()) && col.length === F.length && col.every((v, i) => v === (celdas[i].querySelector('.pxc-sens-pct') ? celdas[i].firstChild.textContent.trim() : ''))
      && /<td>/.test(pxcColHtml(col)) && !!document.querySelector('#page-pxcierre button[onclick="pxcCopiarSens()"]');
    // Rápido: la tabla se repinta con cada precio.
    PXC_SENS.clear();
    const t0 = performance.now(); pxcRender(); out.ms = Math.round(performance.now() - t0);
    const t1 = performance.now(); pxcRender(); out.ms2 = Math.round(performance.now() - t1);
    switchTab('breakeven');
    return out;
  });
  if (!pxs.lecap) omitir('Px Cierre: variación con 1% de tasa en una LECAP', 'ninguna LECAP con precio');
  else check(pxs.lecap.ok && pxs.lecap.convexo, 'Px Cierre: en una LECAP, el precio con la TNA un punto arriba, menos de lo que diría la duration', JSON.stringify(pxs.lecap));
  for (const k of ['cer', 'tamar', 'dlk']) {
    if (!pxs[k]) omitir(`Px Cierre: variación con 1% de tasa en ${k}`, 'ningún bono con precio');
    else check(pxs[k].ok, `Px Cierre: en ${k}, la tasa de su calculadora queda un punto arriba`, JSON.stringify(pxs[k]));
  }
  check(pxs.celdas && pxs.formato && (pxs.millon !== false), 'Px Cierre: la columna trae lo que baja el precio, en positivo y por cada millón de VN, y al lado el %', JSON.stringify({ celdas: pxs.celdas, formato: pxs.formato, millon: pxs.millon, cuantos: pxs.cuantos }));
  check(pxs.copia, 'Px Cierre: la columna se copia con su propio botón, en el orden de la tabla y vacía donde no hay valor; los precios se copian solos', JSON.stringify({ copia: pxs.copia }));
  check(pxs.ms < 1500 && pxs.ms2 < 300, 'Px Cierre: la tabla se pinta rápido, y más la segunda vez', JSON.stringify({ ms: pxs.ms, ms2: pxs.ms2 }));

  // Respaldo de precios: si data912 no responde, BYMA; si BYMA tampoco, lo
  // último archivado. Siempre a la vista: la franja, el estado y la marca.
  console.log('\nRespaldo de precios');
  const resp = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, realFetch = window.fetch;
    // Una letra que se ve en la tabla: la que liquida en su vencimiento ya no está.
    const liqH = fmtDate(G_LIQ || addHabiles(TODAY, 1));
    const TK = ((LECAPS || []).filter(b => b.vcto > liqH).sort((x, y) => x.vcto.localeCompare(y.vcto))[0] || { ticker: 'S30N6' }).ticker;
    const panel = [
      { symbol: TK, settlementType: '2', trade: 129.5, bidPrice: 129.4, quantityBid: 1000, offerPrice: 129.6, quantityOffer: 2000, previousClosingPrice: 129, volume: 5000, numberOfOrders: 3 },
      { symbol: TK, settlementType: '1', trade: 129.2, bidPrice: 129.1, offerPrice: 129.3, previousClosingPrice: 129 },
    ];
    let byma = true;
    const av = document.getElementById('precios-aviso');
    try {
      const m = bymaComoData912(panel);
      out.mapa = m.length === 1 && m[0].c === 129.5 && m[0].px_bid === 129.4 && m[0].q_ask === 2000 && Math.abs(m[0].pct_change - 0.388) < 0.001 && m[0]._fuente === 'byma';
      window.fetch = (u, o) => {
        const url = String(u);
        if (url.includes('data912.com/live')) return Promise.reject(new TypeError('Failed to fetch'));
        if (url.includes('open.bymadata.com.ar') || url.includes('/byma?'))
          return byma ? Promise.resolve(new Response(JSON.stringify({ data: panel }), { status: 200 })) : Promise.reject(new TypeError('Failed to fetch'));
        return realFetch(u, o);
      };
      fetchData912.tandas = {}; BYMA_VIVO = null; BYMA_CAIDO = 0; PRECIOS_ARCH = null;
      const d = await fetchData912('arg_notes', true);
      out.byma = { c: d[0] && d[0].c, fuente: PRECIOS_FUENTE.fuente, aviso: !av.hidden && /BYMA/.test(av.textContent) && av.classList.contains('byma') };
      await fetchAllPrices(); await espera(300);
      switchSection('pesos'); switchTab('lecap'); await espera(400);
      const fila = [...document.querySelectorAll('#table-body tr')].find(tr => (tr.querySelector('.c-ticker') || {}).textContent === TK);
      out.marca = !!fila && !!fila.querySelector('.fuente-marca.fuente-byma');
      out.estado = /BYMA/.test(document.getElementById('api-status').textContent);
      // BYMA también cae: lo último archivado
      byma = false; fetchData912.tandas = {}; BYMA_VIVO = null; PRECIOS_ARCH = null;
      let arch = null;
      try { arch = await fetchData912('arg_notes', true); } catch (e) { arch = null; }
      // BYMA no se vuelve a esperar por un rato: el próximo va directo al archivo
      const memo = BYMA_CAIDO > Date.now();
      let tocoByma = false;
      const f2 = window.fetch;
      window.fetch = (u, o) => { if (String(u).includes('bymadata') || String(u).includes('/byma?')) tocoByma = true; return f2(u, o); };
      fetchData912.tandas = {};
      try { await fetchData912('arg_bonds', true); } catch (e) {}
      window.fetch = f2;
      out.archivo = arch ? { fuente: PRECIOS_FUENTE.fuente, marca: arch.every(x => x._fuente === 'archivo'), aviso: /ARCHIVADOS/.test(av.textContent) && av.classList.contains('archivo'), memo, sinEsperarByma: !tocoByma }
        : { sinArchivo: PRECIOS_FUENTE.fuente === 'ninguna' };
      // data912 vuelve: la franja se va
      window.fetch = (u, o) => String(u).includes('data912.com/live')
        ? Promise.resolve(new Response(JSON.stringify([{ symbol: TK, c: 129.1, px_bid: 129, px_ask: 129.2 }]), { status: 200 }))
        : realFetch(u, o);
      fetchData912.tandas = {};
      await fetchData912('arg_notes', true); await fetchData912('arg_bonds', true);
      out.vuelve = PRECIOS_FUENTE.fuente === 'data912' && av.hidden && getComputedStyle(document.documentElement).getPropertyValue('--alto-aviso').trim() === '0px';
    } finally {
      window.fetch = realFetch; fetchData912.tandas = {}; BYMA_VIVO = null; BYMA_CAIDO = 0; PRECIOS_ARCH = null;
      try { await fetchAllPrices(); } catch (e) {}
      switchTab('breakeven');
    }
    return out;
  });
  check(resp.mapa, 'respaldo: BYMA se pasa al formato de data912, con el plazo que se mira y la variación contra el cierre anterior', JSON.stringify(resp));
  check(resp.byma && resp.byma.fuente === 'byma' && resp.byma.c === 129.5 && resp.byma.aviso && resp.marca && resp.estado,
        'si data912 no responde, los precios vienen de BYMA, con la franja arriba, el estado y la marca en cada precio', JSON.stringify(resp));
  if (resp.archivo && resp.archivo.sinArchivo) omitir('respaldo: lo último archivado', 'el archivo no respondió');
  else check(resp.archivo && resp.archivo.fuente === 'archivo' && resp.archivo.marca && resp.archivo.aviso && resp.archivo.memo && resp.archivo.sinEsperarByma,
        'si BYMA tampoco, los últimos precios archivados, con la franja en rojo y cada uno marcado; BYMA no se vuelve a esperar por un rato', JSON.stringify(resp.archivo));
  check(resp.vuelve, 'cuando data912 vuelve, la franja se va', JSON.stringify(resp));

  // Bonos nuevos de las licitaciones: cada uno se propone en su calculadora con
  // lo del comunicado (un dual, en las dos de sus patas); el formulario de alta
  // se abre completo y con la nota de lo que falta; el aviso es sólo del admin;
  // un bono cargado deja de proponerse y, hasta que liquida, va marcado.
  console.log('\nBonos nuevos de las licitaciones');
  const alt = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    await licCargar();
    const D = LIC_DATA, hoy = hoyAR(), dia = n => fmtDate(new Date(parseDate(hoy).getTime() + n * 864e5));
    const liq = dia(2), vto = dia(200);
    const prueba = { fecha: dia(-1), liquidacion: liq, fuente: 'Finanzas', url: 'https://www.argentina.gob.ar/', a3500: 1500, instrumentos: [
      { ticker: 'ZZPRU', nombre: 'LETRA DEL TESORO NACIONAL CAPITALIZABLE EN PESOS', clase: 'fija', estado: 'nuevo', vencimiento: vto, tem: 2.1, vnoAdjudicado: 1, ronda: 1 },
      { nombre: 'LETRA DEL TESORO NACIONAL CAPITALIZABLE EN PESOS', clase: 'fija', estado: 'nuevo', vencimiento: dia(230), tem: 2.2, vnoAdjudicado: 1, ronda: 1 },
      { nombre: 'BONO DEL TESORO NACIONAL EN PESOS DUAL CER / TAMAR', clase: 'dual', dual: 'cer', estado: 'nuevo', vencimiento: dia(400), precio: 1000, vnoAdjudicado: 1, ronda: 1 }] };
    D.licitaciones.push(prueba);
    const adminOrig = isAdmin;
    try {
      const tf = altasPropuestas('tf'), cer = altasPropuestas('cer'), tam = altasPropuestas('tamar');
      const deducido = tf.find(x => x.i.vencimiento === dia(230));
      out.propuestas = { tf: tf.filter(x => x.l === prueba).map(x => x.ticker), deducido: deducido && deducido.deducido ? deducido.ticker : null,
        dual: [cer.some(x => x.l === prueba), tam.some(x => x.l === prueba)] };
      // Sin admin, ningún aviso; con admin, el aviso con el bono.
      switchSection('pesos'); switchTab('lecap'); await espera(800); renderTable();
      out.sinAdmin = !(document.getElementById('altas-tf') || {}).textContent;
      isAdmin = () => true; renderTable();
      out.conAdmin = /ZZPRU/.test((document.getElementById('altas-tf') || {}).textContent || '');
      // Desde cualquier solapa: la píldora del encabezado y las marcas del menú.
      altasAvisosPintar();
      const pil = document.getElementById('altas-pildora');
      out.pildora = { ve: pil.style.display !== 'none' && /para revisar/.test(pil.textContent),
        num: +((document.querySelector('#nav-pesos .altas-num') || {}).textContent || 0),
        item: document.getElementById('nav-lecap').classList.contains('altas-pend') };
      // Un bono que todavía no liquidó no se busca como "sin precio".
      out.sinBuscar = pesosSinPrecioHoy({ ticker: 'ZZPRU', vcto: vto, emision: liq, precio: 5 }, parseDate(hoy)).precioCierre === null;
      // El formulario, completo y con la nota.
      altaRevisar('tf', tf.find(x => x.ticker === 'ZZPRU').id);
      out.form = ['m-ticker', 'm-tem-emision', 'm-emision', 'm-vcto'].map(id => document.getElementById(id).value).join('|');
      out.esperado = ['ZZPRU', '2.1', liq, vto].join('|');
      out.nota = !!document.querySelector('#modal .altas-nota');
      closeModal(); openModal(); out.notaSeVa = !document.querySelector('#modal .altas-nota'); closeModal();
      const dualT = tam.find(x => x.l === prueba);
      altaRevisar('tamar', dualT.id);
      const nT = (document.querySelector('#tamar-modal .altas-nota') || {}).textContent || '';
      out.dualFalta = /margen/.test(nT) && /ticker/.test(nT) && document.getElementById('tamar-m-margen').value === '';
      tamarCloseModal();
      // Cargado: deja de proponerse y, antes de liquidar, va marcado.
      LECAPS.push({ ticker: 'ZZPRU', emision: liq, vcto: vto, tem_emision: 2.1, precio: null, pct_change: null });
      DATA = LECAPS.map(enrich); renderTable();
      const fila = [...document.querySelectorAll('#table-body tr')].find(tr => tr.textContent.includes('ZZPRU'));
      out.cargado = { yaNo: !altasPropuestas('tf').some(x => x.ticker === 'ZZPRU'), marca: !!fila && !!fila.querySelector('.por-liquidar') };
    } finally {
      isAdmin = adminOrig;
      LECAPS = LECAPS.filter(x => x.ticker !== 'ZZPRU'); DATA = LECAPS.map(enrich);
      D.licitaciones.splice(D.licitaciones.indexOf(prueba), 1);
      renderTable();
      altasAvisosPintar();
      out.pildoraSeVa = document.getElementById('altas-pildora').style.display === 'none' && !document.querySelector('#nav-pesos .altas-num');
    }
    switchTab('breakeven');
    return out;
  });
  check(alt.propuestas && alt.propuestas.tf.includes('ZZPRU') && /^S\d{2}[A-Z]\d$/.test(alt.propuestas.deducido || '') && alt.propuestas.dual.every(Boolean),
        'cada bono nuevo se propone en su calculadora, el ticker de una letra se deduce y un dual va a sus dos patas', JSON.stringify(alt.propuestas));
  check(alt.sinAdmin && alt.conAdmin && alt.form === alt.esperado && alt.nota && alt.notaSeVa && alt.dualFalta,
        'el admin lo revisa en el formulario de alta ya completado, con la nota de lo que falta', JSON.stringify({ ...alt, propuestas: undefined }));
  check(alt.pildora && alt.pildora.ve && alt.pildora.num >= 1 && alt.pildora.item && alt.pildoraSeVa,
        'un bono para revisar se ve desde cualquier solapa: la píldora del encabezado, el número en Calculadoras y la marca en el menú',
        JSON.stringify({ pildora: alt.pildora, seVa: alt.pildoraSeVa }));
  check(alt.cargado && alt.cargado.yaNo && alt.cargado.marca && alt.sinBuscar,
        'cargado, deja de proponerse y hasta la liquidación va marcado "por liquidar"', JSON.stringify(alt.cargado));

  // Calendario: las fechas oficiales de calendario.json (INDEC, la Ciudad, la
  // Fed), el cronograma de licitaciones, los vencimientos y pagos de los bonos y
  // el futuro de dólar entran solos; el IPC aproximado sólo donde no hay fecha
  // oficial; cada día muestra sus eventos con texto, y la leyenda filtra.
  console.log('\nCalendario');
  const cal = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    switchSection('pesos'); switchTab('calendario');
    for (let k = 0; k < 40 && (!CAL_DATA || !LIC_DATA); k++) await espera(250);
    await espera(300);
    const out = {};
    out.n = CAL_DATA ? CAL_DATA.eventos.length : 0;
    out.tiposOf = CAL_DATA ? [...new Set(CAL_DATA.eventos.map(e => e[2]))].sort().join() : '';
    const auto = calAutoEventos(), cub = calCubiertos();
    out.aproxTapado = auto.filter(e => e.aprox && e.tipo === 'ipc_nacion' && cub.ipc_nacion.has(e.fecha.slice(0, 7))).length;
    out.lic = auto.filter(e => e.id.startsWith('lic_')).length;
    out.vto = auto.filter(e => e.tipo === 'vencimiento').length;
    out.fut = auto.filter(e => e.tipo === 'futuro').length;
    out.chips = document.querySelectorAll('#cal-grid .cal-ev').length;
    out.conTexto = [...document.querySelectorAll('#cal-grid .cal-ev')].every(c => c.textContent.trim().length > 2);
    out.leyenda = document.querySelectorAll('#cal-leyenda .cal-ley').length;
    const tiene = t => Object.values(calEventosPorFecha()).some(a => a.some(e => e.tipo === t));
    const antes = tiene('futuro');
    calToggleTipo('futuro');
    out.oculta = antes && !tiene('futuro');
    calToggleTipo('futuro');
    out.vuelve = tiene('futuro');
    switchTab('breakeven');
    return out;
  });
  check(cal.n >= 30 && cal.tiposOf === 'fomc,indec,ipc_caba,ipc_nacion',
        'calendario.json trae las fechas oficiales del INDEC, la Ciudad y la Fed', JSON.stringify({ n: cal.n, tipos: cal.tiposOf }));
  check(cal.aproxTapado === 0 && cal.lic >= 3 && cal.vto > 5 && cal.fut >= 12,
        'entran solos el cronograma de licitaciones, los vencimientos y el futuro de dólar, y el IPC aproximado sólo donde no hay fecha oficial',
        JSON.stringify({ aprox: cal.aproxTapado, lic: cal.lic, vto: cal.vto, fut: cal.fut }));
  check(cal.chips > 3 && cal.conTexto && cal.leyenda > 3 && cal.oculta && cal.vuelve,
        'cada día muestra sus eventos con texto y la leyenda oculta y vuelve a mostrar un tipo',
        JSON.stringify({ chips: cal.chips, texto: cal.conTexto, ley: cal.leyenda, oculta: cal.oculta, vuelve: cal.vuelve }));

  // Tasa fija con cupón: el TY30P (BONTE 2030, 29,5% semestral 30/360, put a
  // la par el 27/05/2027 que paga capital más el cuarto cupón). Con precio y
  // liquidación fijos, las cuentas dan lo que da la planilla. Se ve como dos
  // bonos: "TY30P put", que entra al ajuste de la curva con las letras, y
  // "TY30P", al vencimiento, aparte. TNA semestral, como el cupón.
  console.log('\nTasa fija con cupón');
  const tfc = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const b = { ...TF_CUPON.find(x => x.ticker === 'TY30P'), precio: 114.2 };
    const c = tfcCalc(b, parseDate('2026-11-16'));
    out.cuentas = { corrido: +c.corrido.toFixed(2), limpio: +c.limpio.toFixed(2), put: +c.put.tir.toFixed(2), vto: +c.vto.tir.toFixed(2),
      durPut: +c.put.dur.toFixed(2), durVto: +c.vto.dur.toFixed(2), mejor: c.mejor, prox: c.prox.fecha + ' ' + c.prox.monto.toFixed(2) };
    const cs = tfcCupones(b);
    out.flujos = cs.length === 10 && cs[0].cupon.toFixed(2) === '14.42' && cs[0].pago === '2025-12-01' && cs[9].amort === 100 && tfcHabil(b.put.pago) === '2027-05-31';
    out.sinPut = tfcCalc(b, parseDate('2027-05-28')).conPut === false;
    const guardado = TF_CUPON.slice();
    TF_CUPON = TF_CUPON.map(x => x.ticker === 'TY30P' ? { ...x, precio: 114.2 } : x);
    const vs = tfcVariantes(parseDate('2026-11-16'));
    const vp = vs.find(v => v.ticker === 'TY30P put'), vv = vs.find(v => v.ticker === 'TY30P');
    out.dos = !!(vp && vv) && vp.enCurva && !vv.enCurva && vp.vcto === '2027-05-31' && vv.vcto === '2030-05-30'
      && vp.tna.toFixed(2) === '28.19' && vv.tna.toFixed(2) === '29.20' && vp.tir.toFixed(2) === '30.18' && vv.tir.toFixed(2) === '31.33';
    switchSection('pesos'); switchTab('lecap');
    renderTable(); await espera(300);
    const tb = document.querySelector('#tfc-wrap tbody');
    out.fila = !!tb && tb.querySelectorAll('tr').length === 2 && tb.closest('table').querySelectorAll('thead th').length === tb.querySelector('tr').querySelectorAll('td').length
      && document.querySelector('#tfc-wrap thead').textContent.replace(/\s+/g, '') === document.querySelector('#table-body').closest('table').querySelector('thead').textContent.replace(/[↑↓\s]/g, '');
    // Las letras y los indexados que fijaron, que también van en el gráfico
    const letras = DATA.filter(r => r.dias > 0 && r.precio != null && !isNaN(r[chartMode]) && !calcExcl('tf').has(r.ticker)).length
      + tfFijFilas().filter(r => !calcExcl('tf').has(r.ticker) && isFinite(r[chartMode])).length;
    out.enAjuste = curveChart.data.datasets[0].data.length === letras + 1;
    const ds = curveChart.data.datasets.find(d => d.tfc && d.label === 'TY30P');
    out.aparte = ds ? ds.data.length : 0;
    calcExcluir('tf', 'TY30P put', true); await espera(200);
    out.sacaPut = curveChart.data.datasets[0].data.length === letras;
    calcExcluir('tf', 'TY30P', true); await espera(200);
    out.excluye = !curveChart.data.datasets.some(d => d.tfc);
    calcExcluir('tf', 'TY30P put', false); calcExcluir('tf', 'TY30P', false);
    // Resumen: los dos se agregan y se quitan como cualquier tasa fija.
    switchTab('breakeven'); await espera(400);
    document.getElementById('be-cp-tipo').value = 'tf';
    beCPModalUpdateList();
    const ofrece = [...document.getElementById('be-cp-ticker').options].map(o => o.value);
    const prevCP = CP_BONDS.slice();
    CP_BONDS = [{ ticker: 'TY30P put', tipo: 'tf' }, { ticker: 'TY30P', tipo: 'tf' }];
    beCPRecalc();
    const filasCP = [...document.querySelectorAll('#be-cp-tbody tr')].filter(tr => /TY30P/.test(tr.textContent) && /\d[.,]\d\d%/.test(tr.textContent)).length;
    beCPRemove('TY30P put', 'tf');
    out.resumen = ofrece.includes('TY30P put') && ofrece.includes('TY30P') && filasCP === 2 && CP_BONDS.length === 1;
    CP_BONDS = prevCP; beCPRecalc();
    // Y en el gráfico de tasa fija del Resumen, con el del vencimiento fuera del ajuste.
    beRenderChartTF();
    const dsR = beChartTF && beChartTF.data.datasets.find(d => d.label === 'tf');
    out.graficoResumen = !!dsR && ['TY30P put', 'TY30P'].every(t => dsR.data.some(q => q.ticker === t))
      && beGetBondsForTipo('tf').some(x => x.ticker === 'TY30P put');
    TF_CUPON = guardado; renderTable();
    out.cal = calAutoEventos().some(e => e.id === 'put_TY30P' && e.fecha === '2027-05-27') && calAutoEventos().some(e => e.id === 'pago_TY30P_2026-11-30');
    return out;
  });
  const k = tfc.cuentas;
  check(k.corrido === 13.6 && k.limpio === 100.6 && k.put === 30.18 && k.vto === 31.33 && k.durPut === 0.47 && k.durVto === 2.14 && k.mejor === 'vto' && tfc.flujos && tfc.sinPut,
        'TY30P: corrido, limpio, TIR al put y al vencimiento y duration como en la planilla; el put deja de contar después del aviso', JSON.stringify(tfc.cuentas));
  check(tfc.dos && tfc.fila,
        'TY30P put y TY30P son dos bonos, con TNA semestral, en una tabla con el mismo formato que la de las letras', JSON.stringify({ dos: tfc.dos, fila: tfc.fila }));
  check(tfc.enAjuste && tfc.aparte === 1 && tfc.sacaPut && tfc.excluye && tfc.resumen && tfc.graficoResumen && tfc.cal,
        'el del put entra al ajuste de la curva y el del vencimiento va aparte; se sacan por separado, están en la tabla y el gráfico del Resumen, y van al calendario',
        JSON.stringify({ ajuste: tfc.enAjuste, aparte: tfc.aparte, sacaPut: tfc.sacaPut, excluye: tfc.excluye, resumen: tfc.resumen, graficoResumen: tfc.graficoResumen, cal: tfc.cal }));

  // El TY30P se edita y abre su detalle como una letra: el precio (uno solo
  // para el put y el vencimiento) y las tasas desde la tabla, el panel con sus
  // cupones, y la matriz de forwards con el mismo precio que la tabla.
  const tfe = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, guardado = TF_CUPON.slice(), liq = G_LIQ || addHabiles(TODAY, 1);
    TF_CUPON = TF_CUPON.map(x => x.ticker === 'TY30P' ? { ...x, precio: 99.5, manualOverride: false } : x);
    switchSection('pesos'); switchTab('lecap'); renderTable(); await espera(300);
    const escribir = async (tk, col, v) => {
      const c = document.querySelector(`#tfc-wrap .cv.editable[data-tk="${tk}"][data-ed="${col}"]`);
      if (!c) return false;
      c.click(); await espera(80);
      const inp = document.getElementById('ci-input');
      if (!inp) return false;
      inp.value = String(v); inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await espera(250);
      return true;
    };
    const px = () => TF_CUPON.find(x => x.ticker === 'TY30P').precio;
    const conPut = !!tfcVariantes(liq).find(v => v.ticker === 'TY30P put');
    out.precio = await escribir('TY30P', 'precio', 98.25) && px() === 98.25 && TF_CUPON.find(x => x.ticker === 'TY30P').manualOverride === true
      && (!conPut || document.querySelector('#tfc-wrap .cv[data-tk="TY30P put"][data-ed="precio"]').textContent.trim().startsWith(fmtPx(98.25)));
    const fila = conPut ? 'TY30P put' : 'TY30P';
    out.tir = await escribir(fila, 'tir', 36) && Math.abs(tfcVariantes(liq).find(v => v.ticker === fila).tir - 36) < 1e-6;
    out.tna = await escribir('TY30P', 'tna', 31) && Math.abs(tfcVariantes(liq).find(v => v.ticker === 'TY30P').tna - 31) < 1e-6;
    // El detalle
    const tr = [...document.querySelectorAll('#tfc-wrap tbody tr')].find(r => r.querySelector('.c-ticker').textContent === fila);
    tr.querySelector('.c-ticker').click(); await espera(300);
    const caja = document.getElementById('p-bonte'), fl = tfcFlujos(TF_CUPON.find(x => x.ticker === 'TY30P'), liq, conPut);
    out.panel = { abierto: document.getElementById('right-panel').classList.contains('open') && selectedTicker === fila && (document.querySelector('#tfc-wrap tr.selected .c-ticker') || {}).textContent === fila,
      bonte: caja.style.display !== 'none' && document.getElementById('p-lecap').style.display === 'none',
      cupones: caja.querySelectorAll('.tfc-flujo tbody tr').length === fl.length + 1,
      precio: Math.abs(parseFloat(document.getElementById('p-precio-in').value) - px()) < 1e-4,
      put: !conPut || /Ejercer el put/i.test(caja.textContent) };
    setMode('tir'); document.getElementById('p-tir-in').value = '40'; recalcPanel();
    const pTir = parseFloat(document.getElementById('p-precio-in').value);
    out.panel.tir = Math.abs(pTir - tfcPrecioDeTir(fl, 40, liq)) < 1e-3;
    setMode('precio');
    // La matriz de forwards: el mismo precio, y escrito ahí llega a la tabla y al panel
    calcPanelVista('lecap', 'fwd'); await espera(400);
    const td = document.querySelector(`#calc-fwd-lecap td[data-px="${fila}"]`);
    if (td) {
      out.matriz = { igual: td.textContent.trim() === fmtPx(px()) };
      td.click(); await espera(80);
      const inp = td.querySelector('input');
      if (inp) { inp.value = '101.75'; inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await espera(400); }
      out.matriz.llega = px() === 101.75 && document.querySelector('#tfc-wrap .cv[data-tk="TY30P"][data-ed="precio"]').textContent.trim().startsWith(fmtPx(101.75))
        && Math.abs(parseFloat(document.getElementById('p-precio-in').value) - 101.75) < 1e-4;
    }
    calcPanelVista('lecap', 'curva');
    // Una letra después: vuelve su panel
    const l = DATA.find(r => r.dias > 0);
    if (l) { openPanel(l.ticker); await espera(200); out.vuelveLecap = document.getElementById('p-lecap').style.display !== 'none' && document.getElementById('p-bonte').style.display === 'none'; }
    closePanel();
    TF_CUPON = guardado; renderTable(); renderChart();
    return out;
  });
  check(tfe.precio && tfe.tir && tfe.tna,
        'TY30P: el precio se escribe en la tabla (uno solo al put y al vencimiento) y una TIR o TNA escrita da su precio', JSON.stringify(tfe));
  check(tfe.panel && tfe.panel.abierto && tfe.panel.bonte && tfe.panel.cupones && tfe.panel.precio && tfe.panel.put && tfe.panel.tir && tfe.vuelveLecap !== false,
        'TY30P: la fila abre su detalle, con sus cupones, el put y el precio desde una tasa; una letra después vuelve a su panel', JSON.stringify(tfe.panel));
  check(tfe.matriz && tfe.matriz.igual && tfe.matriz.llega,
        'TY30P: en la matriz de forwards va el precio de la tabla, y escrito ahí llega a la tabla y al detalle', JSON.stringify(tfe.matriz));

  // Resumen: los eventos del calendario de hoy a N días, en pesos y en dólares.
  // Más días traen al menos los mismos; achicado no muestra la lista; un clic
  // en un día abre el calendario en ese día, sin salir de la sección.
  const rev = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const guardado = localStorage.getItem('bonosAR_res_eventos_v1');
    const out = {};
    switchSection('pesos'); switchTab('breakeven');
    await espera(400);
    const n = () => document.querySelectorAll('#res-ev-ars .res-ev-dia').length;
    resEvDias('ars', 3); out.d3 = n();
    resEvDias('ars', 30); out.d30 = n();
    out.chips = document.querySelectorAll('#res-ev-ars .cal-ev').length;
    // Soberanos y ONs: los dos, uno solo o ninguno
    const agenda = ONS_AGENDA, hay = g => { resEvPintar('ars', true); const c = RES_EV_GRUPOS[g].tipos.map(t => CAL_TIPOS[t].color);
      return [...document.querySelectorAll('#res-ev-ars .cal-ev')].some(x => c.includes(x.style.getPropertyValue('--c'))); };
    const boton = g => document.querySelector(`#res-ev-ars [onclick*="'${g}'"]`);
    ONS_AGENDA = { dia: hoyAR(), eventos: [{ fecha: hoyAR(), tipo: 'pago_on', corto: 'Paga PRUEBA', titulo: 'Paga 1 ON' }] };
    resEvDias('ars', 90);
    const par = () => +hay('sob') + '' + +hay('ons');
    out.grupos = [par()];
    boton('sob').click(); out.grupos.push(par());
    boton('ons').click(); out.grupos.push(par());
    boton('sob').click(); out.grupos.push(par());
    boton('ons').click(); out.grupos.push(par());
    ONS_AGENDA = agenda; resEvDias('ars', 30);
    resEvPlegar('ars');
    out.plegado = document.getElementById('res-ev-ars').classList.contains('plegado')
      && getComputedStyle(document.querySelector('#res-ev-ars .res-ev-lista')).display === 'none';
    resEvPlegar('ars');
    switchSection('usd'); switchUsdTab('usd-resumen');
    await espera(400);
    out.usd = document.querySelectorAll('#res-ev-usd .res-ev-dia').length;
    const dia = document.querySelector('#res-ev-usd .res-ev-dia');
    const f = dia && dia.getAttribute('onclick').match(/\d{4}-\d{2}-\d{2}/)[0];
    if (dia) dia.click();
    out.ir = currentSection === 'usd' && currentUsdTab === 'usd-calendario' && comunVisible('calendario') && CAL_SELECTED_DATE === f;
    if (guardado == null) localStorage.removeItem('bonosAR_res_eventos_v1'); else localStorage.setItem('bonosAR_res_eventos_v1', guardado);
    switchUsdTab('usd-resumen'); switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(rev.d30 >= rev.d3 && rev.d30 > 0 && rev.chips > 0 && rev.usd > 0,
        'el Resumen de pesos y el de dólares muestran los eventos de los próximos días, y con más días no se pierde ninguno',
        JSON.stringify(rev));
  check(rev.grupos.join() === '11,01,00,10,11', 'los eventos del Resumen se filtran por Soberanos y ONs, los dos a la vez o cada uno', rev.grupos.join());
  check(rev.plegado && rev.ir, 'achicado esconde la lista, y un clic en un día abre el calendario en ese día', JSON.stringify(rev));

  // Resumen: cada módulo se achica a su encabezado y el de al lado ocupa el
  // lugar; la tabla Resumen y la curva en dólares, solas en su columna, quedan
  // en una tira y las otras columnas se ensanchan.
  const rpl = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const guardado = localStorage.getItem('bonosAR_res_plegados_v1');
    const h = id => document.getElementById(id).getBoundingClientRect().height;
    const w = id => document.getElementById(id).getBoundingClientRect().width;
    const out = {};
    switchSection('pesos'); switchTab('breakeven');
    await espera(500);
    const a = { col3: w('be-col3'), tf: h('be-chart-tf') };
    resPlegar('be-col2'); resPlegar('be-graf-cer'); resPlegar('be-infla');
    await espera(500);
    out.col2 = Math.round(w('be-col2'));
    out.col3Crece = w('be-col3') > a.col3 + 200;
    out.tfCrece = h('be-chart-tf') > a.tf + 100;
    out.inflaOculta = getComputedStyle(document.getElementById('be-tbody').closest('table')).display === 'none';
    resPlegar('be-col2'); resPlegar('be-graf-cer'); resPlegar('be-infla');
    await espera(300);
    out.vuelve = w('be-col2') > 150 && getComputedStyle(document.getElementById('be-tbody').closest('table')).display !== 'none';
    switchSection('usd'); switchUsdTab('usd-resumen');
    await espera(500);
    const f0 = h('ures-fwd-wrap'), c2 = w('ures-c2');
    resPlegar('ures-sleg'); resPlegar('ures-curva');
    await espera(500);
    out.fwdCrece = h('ures-fwd-wrap') > f0 + 100;
    out.c3 = Math.round(w('ures-c3'));
    out.c2Crece = w('ures-c2') > c2 + 200;
    resPlegar('ures-sleg'); resPlegar('ures-curva');
    if (guardado == null) localStorage.removeItem('bonosAR_res_plegados_v1'); else localStorage.setItem('bonosAR_res_plegados_v1', guardado);
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(rpl.col2 <= 40 && rpl.col3Crece && rpl.tfCrece && rpl.inflaOculta && rpl.vuelve,
        'en el Resumen de pesos los módulos se achican y el resto ocupa el lugar', JSON.stringify(rpl));
  check(rpl.fwdCrece && rpl.c3 <= 40 && rpl.c2Crece,
        'en el Resumen de dólares también', JSON.stringify(rpl));

  // Liquidez: liquidez.json con el REPO y la caución del MAE, la parte del BCRA
  // estimada con las dos tasas —contra lo que tomó el BCRA el 19/10 y el
  // 27/10/2026—, las series del BCRA de alrededor, las licitaciones y la página
  // con sus nueve gráficos, en pesos y en dólares: los seis del REPO y, del
  // monitor monetario, los encajes, el interés abierto y el volumen de los DLK.
  console.log('\nLiquidez');
  const liq = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    switchSection('pesos'); switchTab('liquidez');
    for (let k = 0; k < 40 && !LIQ_DATA && !LIQ_ERROR; k++) await espera(250);
    out.error = LIQ_ERROR;
    if (!LIQ_DATA) return out;
    const R = LIQ_DATA.ruedas;
    out.n = R.length;
    out.forma = R.every((r, k) => /^\d{4}-\d{2}-\d{2}$/.test(r[0]) && r[1] > 0 && (!k || R[k - 1][0] < r[0]));
    // La caución a un día hábil: el 05/11/2026 operó 2,88 billones a 6 días y
    // casi nada a uno, y la que vale es la de 6.
    const cau = f => { const r = R.find(x => x[0] === f); return r ? liqEstimar(r).c : null; };
    out.caucion = { conDato: R.filter(r => r[4] != null).length, n: R.length, '2026-11-05': cau('2026-11-05'), '2026-11-16': cau('2026-11-16') };
    const de = f => { const r = R.find(x => x[0] === f); return r ? +liqEstimar(r).bcra.toFixed(3) : null; };
    out.bcra = { '2026-10-19': de('2026-10-19'), '2026-10-27': de('2026-10-27') };
    // Sin diferencia entre las tasas, el BCRA no operó; con la tasa sin BCRA casi
    // en la suya, no se estima; cerca, va marcada.
    out.cero = liqEstimar(['x', 1e6, 21, 21]).bcra === 0;
    out.indet = liqEstimar(['x', 1e6, 20.0, 20.01]).indet === true;
    out.imprecisa = liqEstimar(['x', 1e6, 20.05, 20.15]).imprecisa === true && !liqEstimar(['x', 1e6, 20.4, 20.85]).imprecisa;
    await espera(500);
    const ch = LIQ_CHARTS.ars;
    out.graficos = ['liq-g-puntas', 'liq-g-bcra', 'liq-g-mix', 'liq-g-var', 'liq-g-tasa', 'liq-g-colchon', 'liq-g-encajes', 'liq-g-ia', 'liq-g-dlk'].filter(k => ch[k]).length;
    out.tarjetas = document.querySelectorAll('#liq-tiles > div').length;
    out.barras = ch['liq-g-bcra'] ? ch['liq-g-bcra'].data.labels.length : 0;
    liqSetVentana('ars', '66');
    out.barras66 = LIQ_CHARTS.ars['liq-g-bcra'] ? LIQ_CHARTS.ars['liq-g-bcra'].data.labels.length : 0;
    liqSetVentana('ars', '22');
    // Los colores son los de la app: el celeste del BCRA en las barras, no el
    // azul de antes.
    const fondos = [].concat(...LIQ_CHARTS.ars['liq-g-mix'].data.datasets.filter(d => d.type !== 'line').map(d => d.backgroundColor));
    out.paleta = fondos.every(c => /^rgba\((56,189,248|150,150,150),/.test(c));
    // Ampliar deja sólo ese gráfico, más alto, y volver los muestra a todos.
    const alto0 = document.getElementById('liq-g-tasa').getBoundingClientRect().height;
    liqFoco('ars', 'g-tasa'); await espera(300);
    const vis = () => LIQ_GRAFICOS.filter(id => getComputedStyle(document.getElementById('liq-c-' + id)).display !== 'none');
    out.foco = vis().join() === 'g-tasa' && document.getElementById('liq-g-tasa').getBoundingClientRect().height > alto0 + 50;
    liqFoco('ars', null); await espera(300);
    out.vuelve = vis().length === LIQ_GRAFICOS.length && LIQ_GRAFICOS.length === 9;
    // El dato del BCRA (id 198, "Otros" del informe monetario diario) contra la
    // estimación: el 27/10/2026 publicó 2,988 billones.
    for (let k = 0; k < 60 && !LIQ_OFICIAL && LIQ_OFICIAL_PEDIDO; k++) await espera(250);
    if (LIQ_OFICIAL) {
      liqRender('ars');
      const r27 = R.find(x => x[0] === '2026-10-27');
      out.oficial = { dato: LIQ_OFICIAL.get('2026-10-27'), est: r27 ? liqEstimar(r27).bcra : null,
        series: LIQ_CHARTS.ars['liq-g-bcra'].data.datasets.map(d => d.label).join(' + '),
        tarjeta: [...document.querySelectorAll('#liq-tiles > div')].some(d => /Estimación vs\. BCRA/.test(d.textContent)) };
    }
    // Las series del BCRA de alrededor, con datos que ya publicó.
    for (let k = 0; k < 60 && LIQ_OFICIAL_PEDIDO; k++) await espera(250);
    await espera(200);
    if (['tesoro', 'bancos', 'liquidez', 'baibar'].every(k => LIQ_BCRA[k])) {
      liqRender('ars'); await espera(200);
      const lbl = id => LIQ_CHARTS.ars[id] ? LIQ_CHARTS.ars[id].data.datasets.map(d => d.label) : [];
      out.alrededor = { tesoro: liqDeBCRA('tesoro', '2026-11-12'), bancos: liqDeBCRA('bancos', '2026-11-12'),
        liquidez: liqDeBCRA('liquidez', '2026-11-11'), baibar: liqDeBCRA('baibar', '2026-11-13'),
        puntas: lbl('liq-g-puntas').length === 3 && LIQ_CHARTS.ars['liq-g-puntas'].data.datasets.every(d => d.data.some(v => v != null)),
        tasas: ['Caución a un día', 'BAIBAR'].every(l => lbl('liq-g-tasa').includes(l)),
        colchon: (LIQ_CHARTS.ars['liq-g-colchon'] || { data: { datasets: [{ data: [] }] } }).data.datasets[0].data.some(v => v != null),
        tarjetas: ['Tesoro en el BCRA', 'Bancos en el BCRA', 'Liquidez de los bancos', 'Caución · BAIBAR'].every(t => [...document.querySelectorAll('#liq-tiles > div')].some(d => d.textContent.includes(t))) };
    }
    // El monitor monetario. El promedio del mes cuenta todos los días: el
    // domingo 01/11/2026 va con el saldo del viernes 30/10.
    const mp = liqPromedioMes(new Map([['2026-10-30', 10], ['2026-11-02', 20], ['2026-11-03', 30]]), '2026-11', '2026-11-03');
    const mc = liqPromedioMes(new Map([['2026-09-30', 12], ['2026-10-01', 14]]), '2026-10', '2026-11-03');
    out.mon = { promedio: mp && mp.prom === 20 && mp.dias === 3 && !mp.completo, completo: mc && mc.completo && mc.dias === 31 && Math.abs(mc.prom - 14) < 1e-9 };
    // El interés abierto del 18/11/2026: USD 4.331 millones, como el monitor de
    // la mesa.
    for (let k = 0; k < 40 && !FUT_DATA && FUT_PROMESA; k++) await espera(250);
    const ia = liqMapaIA(), i18 = ia && ia.get('2026-11-18');
    out.mon.ia = i18 ? +i18.ia.toFixed(1) : null;
    out.mon.iaHist = ia ? [...ia.keys()].filter(f => f < '2026-01-01').length : 0;
    // Los dollar linked, de las fotos de la app: el 18/11/2026 se operaron $854
    // mil millones; la rueda de hoy no entra.
    for (let k = 0; k < 60 && LIQ_DLK_PEDIDO; k++) await espera(250);
    if (LIQ_DLK) out.mon.dlk = { d18: +(LIQ_DLK.get('2026-11-18') || 0).toFixed(0), hoy: LIQ_DLK.has(liqHoraAR().f), prom: liqDLKProm('2026-11-18') != null };
    if (LIQ_BCRA.efectivo && LIQ_BCRA.depositos && LIQ_BCRA.bancos) {
      const S = [...LIQ_BCRA.bancos.keys()].sort().map(f => liqSistema(f)).filter(s => s && s.pct != null);
      const u = S[S.length - 1];
      out.mon.sistema = u ? { pct: +u.pct.toFixed(2), total: +u.total.toFixed(2), suma: Math.abs(u.total - (u.cc + u.ef + (u.repo || 0))) < 1e-9 } : null;
      const M = liqEncajesMeses(13);
      out.mon.encajes = { n: M.length, rango: M.every(o => o.prom > 5 && o.prom < 60), soloUltimo: M.slice(0, -1).every(o => o.completo) };
    }
    liqRender('ars'); await espera(200);
    const dsMon = id => (LIQ_CHARTS.ars[id] || { data: { labels: [], datasets: [] } }).data;
    out.mon.graf = { encajes: dsMon('liq-g-encajes').labels.length, ia: (dsMon('liq-g-ia').datasets[0] || { data: [] }).data.some(v => v != null),
      dlk: (dsMon('liq-g-dlk').datasets[0] || { data: [] }).data.some(v => v != null),
      sistema: dsMon('liq-g-colchon').datasets.map(d => d.label).join(' + ') };
    out.mon.tarjetas = ['Liquidez del sistema', 'Encajes', 'Interés abierto', 'Volumen DLK'].filter(t => [...document.querySelectorAll('#liq-tiles > div')].some(d => d.textContent.includes(t)));
    // Las licitaciones: la del 14/10 renovó 136,14% de 6,61 billones y absorbió
    // 1,75 billones al liquidar el 16/10.
    for (let k = 0; k < 40 && !LIC_DATA && LIC_PROMESA; k++) await espera(250);
    if (LIC_DATA) {
      const L = liqLicitaciones().get('2026-10-16');
      const cfg = (LIQ_CHARTS.ars['liq-g-puntas'] || {}).config || {};
      out.lic = { neto: L && L.neto != null ? +L.neto.toFixed(3) : null, plugin: (cfg.plugins || []).some(x => x.id === 'liqMarcas') };
    }
    // El REPO de hoy, con respuestas armadas: lo acumulado por rueda, sin las de
    // tasa simbólica; sin la ruta en el Worker, no insiste.
    const hoyAr = liqHoraAR().f;
    const fx = [{ fecha: hoyAr + 'T00:00:00', details: [
      { rueda: 'REPO', moneda: '$', plazo: '001', volumen: 1.5e12, tasaPP: 20.53, tasaApertura: 20.75, ultimaTasa: 20.25, tasaMaximo: 23.1, tasaMinimo: 16.5, cantOperaciones: 132 },
      { rueda: 'REPX', moneda: '$', plazo: '001', volumen: 2.6e11, tasaPP: 20.24, tasaApertura: 20.25, ultimaTasa: 20.25, tasaMaximo: 20.25, tasaMinimo: 20.1, cantOperaciones: 22 },
      { rueda: 'REPI', moneda: '$', plazo: '000', volumen: 1.9e11, tasaPP: 0.74, tasaApertura: 0.5, ultimaTasa: 0.5, tasaMaximo: 3, tasaMinimo: 0.5, cantOperaciones: 4 }] }];
    const leido = liqVivoLeer(fx);
    // Con la rueda abierta o recién cerrada, la solapa ya está leyendo el REPO
    // real: se espera a que termine y se frena la próxima lectura, para que la
    // prueba no choque con ella.
    clearTimeout(LIQ_VIVO.timer); LIQ_VIVO.timer = null;
    for (let k = 0; k < 60 && LIQ_VIVO.pidiendo; k++) await espera(250);
    const maeOrig = maeGet, vivoOrig = { ...LIQ_VIVO }, lsOrig = localStorage.getItem(LIQ_VIVO_LS);
    try {
      maeGet = async () => { throw new Error('MAE HTTP 400'); };
      LIQ_VIVO.data = null; LIQ_VIVO.ts = 0;   // sin lo que haya leído del REPO real
      await liqVivoPedir();
      const sinRuta = LIQ_VIVO.sinRuta && !LIQ_VIVO.data;
      maeGet = async () => fx;
      localStorage.removeItem(LIQ_VIVO_LS);
      await liqVivoPedir(); await liqVivoPedir();
      const html = liqVivoHTML('ars', LIQ_VIVO.data, 'abierta');
      out.vivo = { repo: !!leido.repo && leido.repo.vol === 1.5 && leido.repo.tasa === 20.53, ruedas: leido.ruedas.map(x => x.rueda).join(), sinRuta,
        dato: !!LIQ_VIVO.data && !LIQ_VIVO.sinRuta, puntos: liqVivoPuntos(hoyAr).length,
        html: ['Volumen acumulado', 'Tasa promedio', 'Apertura', 'Operaciones', 'REPX'].every(t => html.includes(t)) };
    } finally {
      maeGet = maeOrig; Object.assign(LIQ_VIVO, vivoOrig);
      if (lsOrig == null) localStorage.removeItem(LIQ_VIVO_LS); else localStorage.setItem(LIQ_VIVO_LS, lsOrig);
    }
    // El semáforo de la tasa a un día: las reglas, el calendario, la historia
    // de 2026 hasta el 16/11 y cómo se leía antes del 05/11 (rojo) y del 21/10
    // (verde).
    const N = liqSemNivel, x = [{ k: 'fin' }];
    out.sem = { reglas: N(0.5, 3, []) === 'verde' && N(1.2, 3, []) === 'amarillo' && N(0.5, 0.8, []) === 'amarillo' && N(0.5, 3, x) === 'amarillo'
        && N(1.6, 1.2, []) === 'rojo' && N(1.6, 3, x) === 'rojo' && N(1.6, 3, []) === 'amarillo' && N(0.2, null, []) === 'verde',
      plazo: liqSemCal('2026-11-05', '2026-11-04', '2026-11-11', '2026-11-12', new Set()).map(c => c.k).join(),
      finLic: liqSemCal('2026-11-30', '2026-11-27', '2026-12-01', '2026-12-02', new Set(['2026-11-30'])).map(c => c.k).join(),
      viernes: liqSemCal('2026-11-13', '2026-11-12', '2026-11-16', '2026-11-17', new Set()).length };
    const hs = liqSemHistoria('2026-11-16');
    out.sem.hist = Object.fromEntries(Object.entries(hs).map(([k, o]) => [k, o.k + '/' + o.n]));
    const R0 = LIQ_DATA.ruedas;
    try {
      LIQ_DATA.ruedas = R0.filter(r => r[0] <= '2026-11-04'); const a = liqSemaforo();
      LIQ_DATA.ruedas = R0.filter(r => r[0] <= '2026-10-20'); const v = liqSemaforo();
      out.sem.antes = { '05/11': a.nivel + ' ' + a.T, '21/10': v.nivel + ' ' + v.T };
      out.sem.texto = /REPO sin el BCRA cerró en 22,06%/.test(liqSemTexto(a)) && !/\.\./.test(liqSemTexto(a)) && /ninguna cerró con estrés/.test(liqSemTexto(v));
      // En rojo, la liquidez del sistema contra el cuartil bajo de sus tres meses.
      if (LIQ_BCRA.efectivo && LIQ_BCRA.depositos && LIQ_BCRA.bancos)
        out.sem.sis = { bajo: a.sis ? a.sis.bajo : null, q1: a.sis && a.sis.q1 != null ? +a.sis.q1.toFixed(2) : null,
          frase: /La liquidez del sistema está en [\d,]+% de los depósitos \(\d{2}\/\d{2}\), (debajo|arriba) del cuartil bajo de los últimos 3 meses \([\d,]+%\)/.test(liqSemTexto(a)),
          verde: !/liquidez del sistema/.test(liqSemTexto(v)) };
      // Una rueda sin la tasa sin el BCRA, que es como la da el histórico del MAE:
      // cuenta la de todo el REPO como mínimo, y sin lo que absorbió el BCRA (su
      // dato, que entra si ya salió) no se dice que sobran pesos.
      const otros0 = LIQ_BCRA.otros, h0 = liqHoraAR, base = R0.filter(r => r[0] <= '2026-10-20');
      const con = (t, hoy, bcra) => {
        LIQ_BCRA.otros = new Map(bcra == null ? [] : [['2026-10-21', bcra]]); LIQ_SIS_CACHE.de = null;
        liqHoraAR = () => ({ ...h0(), f: hoy });
        LIQ_DATA.ruedas = [...base, ['2026-10-21', 3e6, t, null, 21, 2e6]];
        const s = liqSemaforo(); return { ...s, texto: liqSemTexto(s), aviso: liqSemAviso(s) };
      };
      try {
        const m = con(21.5, '2026-10-22', null), rojo = con(21.5, '2026-10-22', 1.2), quieto = con(20.4, '2026-10-22', null), medio = con(20.6, '2026-10-22', null);
        out.sem.minimo = { niveles: [m, rojo, quieto, medio].map(s => s.nivel).join(),
          texto: /cerró en 21,50% con el BCRA adentro, al menos 1,50 puntos sobre el piso del 20%.*, y cuánto absorbió el BCRA todavía no se sabe\./.test(m.texto)
            && /el color es un mínimo/.test(m.texto) && !/pegada al piso|—|null|NaN/.test(m.texto) && /absorbió 1,20 billones/.test(rojo.texto) };
        // Con ruedas de menos, el aviso dice cuáles; al día no hay aviso.
        const una = con(21.5, '2026-10-23', null), dos = con(21.5, '2026-10-26', null);
        liqSemPintar('ars');
        const av = document.getElementById('liq-sem-aviso');
        out.sem.aviso = { alDia: m.aviso === '', una: /^Falta la rueda del jue 22\/10: .* la del mié 21\/10\.$/.test(una.aviso), dos: /^Faltan 2 ruedas, del jue 22\/10 al vie 23\/10/.test(dos.aviso),
          caja: !!av && av.textContent.includes('Faltan 2 ruedas'), chips: /al menos \+1,50/.test(document.getElementById('liq-sem').textContent) && /sin dato/.test(document.getElementById('liq-sem').textContent) };
        // Las tarjetas y los gráficos con esa rueda al final.
        liqRender('ars');
        const tt = document.getElementById('liq-tiles').textContent;
        out.sem.tarjetas = /21,50%/.test(tt) && !/sin BCRA —|NaN|null/.test(tt) && /no publicó la tasa sin el BCRA/.test(liqNotaRueda(liqEstimar(LIQ_DATA.ruedas[LIQ_DATA.ruedas.length - 1])));
      } finally { LIQ_BCRA.otros = otros0; LIQ_SIS_CACHE.de = null; liqHoraAR = h0; }
    } finally { LIQ_DATA.ruedas = R0; }
    liqRender('ars'); await espera(200);
    const caja = document.getElementById('liq-sem');
    out.sem.caja = !!caja && getComputedStyle(caja).display !== 'none' && caja.querySelectorAll('div[title]').length >= 3
      && /Sin señales de estrés|Atención|Riesgo alto de estrés/.test(caja.textContent);
    switchSection('usd'); switchUsdTab('usd-liquidez'); await espera(800);
    out.usd = ['uliq-g-puntas', 'uliq-g-bcra', 'uliq-g-mix', 'uliq-g-var', 'uliq-g-tasa', 'uliq-g-colchon', 'uliq-g-encajes', 'uliq-g-ia', 'uliq-g-dlk'].filter(k => LIQ_CHARTS.usd[k]).length;
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  if (liq.error || !liq.n) check(false, 'se lee el REPO del MAE', liq.error || 'sin datos');
  else {
    check(liq.n >= 100 && liq.forma, 'liquidez.json trae el REPO desde enero de 2026, una rueda por fecha', `${liq.n} ruedas`);
    const cerca = (a, b) => a != null && Math.abs(a - b) <= 0.05;
    check(cerca(liq.bcra['2026-10-19'], 2.28) && cerca(liq.bcra['2026-10-27'], 2.99),
          'la parte del BCRA, despejada de las dos tasas con el BCRA a 20%, da lo que tomó el 19/10 y el 27/10', JSON.stringify(liq.bcra));
    check(liq.cero && liq.indet && liq.imprecisa,
          'sin diferencia de tasas el BCRA no operó; con la tasa sin BCRA casi en 20% no se estima, y cerca va marcada', JSON.stringify({ cero: liq.cero, indet: liq.indet, imprecisa: liq.imprecisa }));
    check(liq.graficos === 9 && liq.tarjetas >= 4 && liq.barras === 22 && liq.barras66 === Math.min(66, liq.n - 1) && liq.usd === 9,
          'la solapa Liquidez muestra las tarjetas y los nueve gráficos, cambia de ventana, y está también en dólares',
          JSON.stringify({ g: liq.graficos, t: liq.tarjetas, b: liq.barras, b66: liq.barras66, usd: liq.usd }));
    check(liq.paleta && liq.foco && liq.vuelve,
          'los gráficos usan los colores de la app, y ampliar deja uno solo, más alto, y vuelve a los nueve',
          JSON.stringify({ paleta: liq.paleta, foco: liq.foco, vuelve: liq.vuelve }));
    if (!liq.oficial) omitir('liquidez: el dato del BCRA', 'el BCRA no respondió ahora');
    else check(Math.abs(liq.oficial.dato - 2.988) < 0.005 && Math.abs(liq.oficial.est - liq.oficial.dato) < 0.05
               && liq.oficial.series === 'Dato del BCRA + Nuestra estimación' && liq.oficial.tarjeta,
          'el gráfico del BCRA muestra su dato con la estimación encima, y la tarjeta mide cuánto le erra',
          JSON.stringify(liq.oficial));
    const cc = liq.caucion;
    check(cc.conDato === cc.n && Math.abs(cc['2026-11-05'] - 24.71) < 0.01 && Math.abs(cc['2026-11-16'] - 20.33) < 0.01,
          'liquidez.json trae la caución en pesos a un día hábil en cada rueda, también a 6 días antes de un feriado', JSON.stringify(cc));
    const al = liq.alrededor;
    if (!al) omitir('liquidez: Tesoro, bancos, liquidez y BAIBAR', 'el BCRA no respondió ahora');
    // Las unidades, no el valor: el BCRA revisa datos ya publicados (el 17/11
    // corrigió la liquidez del 11/11 y la BAIBAR del 13/11). Los saldos van en
    // billones; la liquidez y la BAIBAR, en %.
    else check(al.tesoro > 0.5 && al.tesoro < 60 && al.bancos > 5 && al.bancos < 80 && al.liquidez > 20 && al.liquidez < 90
               && al.baibar > 5 && al.baibar < 90 && al.puntas && al.tasas && al.colchon && al.tarjetas,
          'Tesoro, bancos y BCRA en un gráfico, caución y BAIBAR con el REPO, la liquidez de los bancos y sus tarjetas, con datos del BCRA',
          JSON.stringify(al));
    const mon = liq.mon || {};
    check(mon.promedio && mon.completo,
          'los encajes se promedian sobre todos los días del mes, el fin de semana con el saldo del último día hábil', JSON.stringify({ promedio: mon.promedio, completo: mon.completo }));
    check(mon.ia != null && Math.abs(mon.ia - 4330.7) < 1 && mon.iaHist > 1000 && mon.graf && mon.graf.ia,
          'el interés abierto de los futuros de dólar sale de futuros.json desde 2020: USD 4.331 millones el 18/11, como el monitor', JSON.stringify({ ia: mon.ia, hist: mon.iaHist }));
    if (!mon.dlk) omitir('liquidez: el volumen de los DLK', 'Supabase no respondió ahora');
    else check(Math.abs(mon.dlk.d18 - 854) <= 5 && !mon.dlk.hoy && mon.dlk.prom && mon.graf.dlk,
          'el volumen de los dollar linked suma el monto de las fotos por rueda cerrada, con su promedio de 20 ruedas', JSON.stringify(mon.dlk));
    if (!mon.sistema) omitir('liquidez: la liquidez del sistema y los encajes', 'el BCRA no respondió ahora');
    // Las unidades, no el valor: el BCRA revisa lo publicado.
    else check(mon.sistema.pct > 5 && mon.sistema.pct < 40 && mon.sistema.total > 5 && mon.sistema.total < 100 && mon.sistema.suma
               && mon.encajes.n === 13 && mon.encajes.rango && mon.encajes.soloUltimo && mon.graf.encajes === 13
               && /Cuenta corriente.*Efectivo.*REPO con el BCRA.*% de los depósitos.*BCRA, con títulos/.test(mon.graf.sistema) && mon.tarjetas.length === 4,
          'la liquidez del sistema suma cuenta corriente, efectivo y REPO con el BCRA sobre los depósitos, y los encajes muestran trece meses',
          JSON.stringify({ sistema: mon.sistema, encajes: mon.encajes, graf: mon.graf, tarjetas: mon.tarjetas }));
    if (!liq.lic) omitir('liquidez: las licitaciones', 'no se pudo leer licitaciones.json');
    else check(liq.lic.neto != null && Math.abs(liq.lic.neto - 1.755) < 0.01 && liq.lic.plugin,
          'cada liquidación de licitación marca lo que el Tesoro absorbió o devolvió: 1,75 billones el 16/10', JSON.stringify(liq.lic));
    const vv = liq.vivo || {};
    check(vv.repo && vv.ruedas === 'REPO,REPX' && vv.sinRuta && vv.dato && vv.puntos === 1 && vv.html,
          'el REPO de hoy se lee por rueda sin las de tasa simbólica, guarda un punto por cambio, y sin la ruta del Worker no insiste',
          JSON.stringify(vv));
    const se = liq.sem || {};
    check(se.reglas && se.plazo === 'plazo' && se.finLic === 'fin,lic' && se.viernes === 0,
          'el semáforo: verde sin señales, amarillo con alguna, rojo con la tasa arriba y poco excedente o calendario; fin de mes, licitación y plazo largo',
          JSON.stringify({ reglas: se.reglas, plazo: se.plazo, finLic: se.finLic, viernes: se.viernes }));
    const hv = se.hist || {};
    check(hv.total === '24/172' && /^0\//.test(hv.verde || '') && +String(hv.rojo).split('/')[0] >= 15,
          'en 2026 (hasta el 16/11) ninguna rueda en verde terminó con estrés, y la mitad de las rojas sí', JSON.stringify(hv));
    check(se.antes && se.antes['05/11'] === 'rojo 2026-11-05' && se.antes['21/10'] === 'verde 2026-10-21' && se.texto && se.caja,
          'el semáforo daba rojo antes del 05/11 y verde antes del 21/10, y el comentario dice los números sin inventar',
          JSON.stringify({ antes: se.antes, texto: se.texto, caja: se.caja }));
    check(se.minimo && se.minimo.niveles === 'amarillo,rojo,verde,amarillo' && se.minimo.texto && se.tarjetas,
          'sin la tasa sin el BCRA, el semáforo usa la de todo el REPO como mínimo y lo dice', JSON.stringify({ minimo: se.minimo, tarjetas: se.tarjetas }));
    check(se.aviso && Object.values(se.aviso).every(Boolean),
          'si falta una rueda, el semáforo avisa cuál y de qué día es el dato', JSON.stringify(se.aviso));
    if (!se.sis) omitir('semáforo: la liquidez del sistema', 'el BCRA no respondió ahora');
    else {
      const par = s => String(s || '0/0').split('/').map(Number);
      const [ks, ns] = par(hv.rojoSis), [kn, nn] = par(hv.rojoNoSis), [, nr] = par(hv.rojo);
      check(ns + nn <= nr && ns >= 10 && nn >= 3 && ks / ns > kn / nn && se.sis.frase && se.sis.verde,
            'en rojo, la liquidez del sistema bajo el cuartil de sus 3 meses separa las rojas que más se estresaron, y sólo en rojo el texto lo dice',
            JSON.stringify({ rojoSis: hv.rojoSis, rojoNoSis: hv.rojoNoSis, rojo: hv.rojo, sis: se.sis }));
    }
  }

  // Futuros de A3: futuros.json, las tasas con el spot de A3 y la página entera.
  console.log('\nFuturos de dólar y de caución');
  const fut = await page.evaluate(async () => {
    const out = {};
    const espera = ms => new Promise(r => setTimeout(r, ms));
    switchSection('pesos'); switchTab('futuros');
    for (let k = 0; k < 40 && !FUT_DATA && !FUT_ERROR; k++) await espera(250);
    out.error = FUT_ERROR;
    const D = FUT_DATA;
    if (!D) return out;
    await espera(500);
    const F = Object.keys(D.curvas).sort(), H = D.historia;
    out.ruedas = F.length; out.hist = H.length; out.desde = H[0][0];
    out.ultima = D.rueda === F[F.length - 1] && H[H.length - 1][0] === D.rueda;
    const C = futCurva(D.rueda, 'rueda');
    out.contratos = C.rows.length; out.cau = C.cau.length;
    // La TNA es la de A3: con el spot despejado, cada contrato vuelve a dar la suya.
    out.tna = C.rows.every(o => Math.abs((o.ajuste / C.spot - 1) * 365 / o.dias * 100 - o.tna) < 0.05);
    // Cada contrato vence el último día hábil de su mes.
    out.vence = C.rows.filter(o => {
      const d = new Date(o.vence + 'T12:00:00'), s = new Date(d);
      do s.setDate(s.getDate() + 1); while (!esHabil(s));
      return !(esHabil(d) && s.getMonth() !== d.getMonth());
    }).map(o => o.contrato + ' ' + o.vence);
    // La historia de la última rueda es la tasa a 90 días de su curva.
    out.t90 = Math.abs(futTasa90(C.rows) - H[H.length - 1][2]) < 0.01;
    // Con T+1 los días se cuentan desde la liquidación y el spot se lleva hasta ahí
    // con la tasa del primer contrato: sube si es positiva y baja si es negativa.
    // El 25/11/2026 el de noviembre ajustó a 1.597 con el A3500 en 1.604 (−31,9%
    // de TNA a 5 días) y el spot a T+1 quedó en 1.602,60: antes esto exigía que
    // siempre subiera.
    const T = futCurva(D.rueda, 't1'), dd = futDias(D.rueda, futT1(D.rueda)), r0 = C.rows[0];
    out.t1 = T.rows.length > 0 && !!r0 && Math.abs(T.spot - C.spot * (1 + r0.tna / 100 * dd / 365)) < 1e-6
      && Math.sign(T.spot - C.spot) === Math.sign(r0.tna)
      && T.rows.every(o => { const r = C.rows.find(x => x.contrato === o.contrato); return r && o.dias === r.dias - dd; });
    out.filas = document.querySelectorAll('#fut-tabla tbody tr').length;
    out.cauFilas = document.querySelectorAll('#fut-cau-c tbody tr').length;
    out.tiles = document.querySelectorAll('#fut-tiles > div').length;
    out.graficos = ['curva-ch', 'ia-ch', 'vol-ch', 'fwd-ch', 'his-ch'].filter(k => FUT_CHARTS.ars[k]).length;
    // Devaluación mensual y la curva de LECAP con el spread; después, como estaba.
    const pref = { ...FUT_PREF };
    futSetVista('ars', 'dev'); futSetLecap('ars');
    await espera(300);
    const ch = FUT_CHARTS.ars['curva-ch'];
    out.dev = !!ch && /Devaluación/.test(ch.options.scales.y.title.text);
    out.spread = document.getElementById('fut-spread').style.display !== 'none'
      && (!!FUT_CHARTS.ars['spread-ch'] || /LECAP/.test(document.getElementById('fut-spread-n').textContent));
    futSetVista('ars', 'tna'); futSetLecap('ars');
    out.vuelve = !FUT_CHARTS.ars['spread-ch'] && document.getElementById('fut-spread').style.display === 'none';
    FUT_PREF = pref; futPrefGuardar();
    // Dólares: la misma página.
    switchSection('usd'); switchUsdTab('usd-futuros');
    await espera(800);
    out.usd = document.getElementById('page-usd-futuros').style.display !== 'none'
      && document.querySelectorAll('#ufut-tabla tbody tr').length === out.contratos && !!FUT_CHARTS.usd['curva-ch'];
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  if (fut.error || !fut.ruedas) check(false, 'se leen los futuros', fut.error || 'sin datos');
  else {
    check(fut.ruedas >= 20 && fut.hist >= 1500 && fut.desde < '2020-02-01' && fut.ultima,
          'futuros.json trae las últimas ruedas completas y la historia desde 2020',
          JSON.stringify({ ruedas: fut.ruedas, hist: fut.hist, desde: fut.desde, ultima: fut.ultima }));
    check(fut.contratos >= 8 && fut.tna && !fut.vence.length,
          'la TNA de cada contrato es la que publica A3, y cada uno vence el último día hábil de su mes',
          JSON.stringify({ n: fut.contratos, tna: fut.tna, vence: fut.vence }));
    check(fut.t90 && fut.t1, 'la tasa a 3 meses de la historia sale de la curva, y con T+1 los días se cuentan desde la liquidación');
    check(fut.filas === fut.contratos && fut.cau > 0 && fut.cauFilas === fut.cau && fut.tiles >= 6 && fut.graficos === 5,
          'tarjetas, curva, tabla, volumen e interés abierto, forwards, historia y caución',
          JSON.stringify({ filas: fut.filas, cau: fut.cauFilas, tiles: fut.tiles, g: fut.graficos }));
    check(fut.dev && fut.spread && fut.vuelve, 'la curva pasa a devaluación mensual, suma las LECAP con el spread y vuelve');
    check(fut.usd, 'en dólares, la misma solapa');
  }

  // Riesgo país (sólo en dólares): la serie, las fechas clave y la reacción a cada una.
  console.log('\nRiesgo país');
  const rps = await page.evaluate(async () => {
    const out = {};
    const espera = ms => new Promise(r => setTimeout(r, ms));
    switchSection('usd'); switchUsdTab('usd-riesgo');
    for (let k = 0; k < 60 && !RPS_DATA && !RPS_ERROR; k++) await espera(250);
    out.error = RPS_ERROR;
    if (!RPS_DATA) { switchSection('pesos'); switchTab('breakeven'); return out; }
    await espera(400);
    const D = RPS_DATA, n = D.f.length;
    out.n = n; out.desde = D.f[0]; out.ultima = D.f[n - 1];
    out.habiles = D.f.every(f => { const d = new Date(f + 'T12:00:00').getDay(); return d !== 0 && d !== 6; });
    out.ordenada = D.f.every((f, i) => !i || D.f[i - 1] < f);
    // Las fechas clave: en orden, con un tipo conocido y fechas reales.
    const E = RPS_EVENTOS;
    out.eventos = E.length;
    out.eventosOk = E.every((e, i) => /^\d{4}-\d{2}-\d{2}$/.test(e[0]) && !isNaN(new Date(e[0])) && RPS_TIPOS[e[1]] && e[2] && e[3] && (!i || E[i - 1][0] <= e[0]));
    out.tipos = Object.keys(RPS_TIPOS).every(t => E.some(e => e[1] === t));
    // La reacción: contra el cierre anterior a la fecha. Las PASO de 2019 fueron
    // un domingo: el antes es el viernes y la primera rueda, el lunes.
    const r = rpsReaccion('2019-08-11'), i = rpsIdx('2019-08-11');
    out.reaccion = !!r && r.fechaAntes === D.f[i - 1] && r.fechaAntes < '2019-08-11' && D.f[i] > '2019-08-11'
      && r.d1 === D.v[i] - D.v[i - 1] && r.d5 === D.v[i + 4] - D.v[i - 1] && r.d1 > 300;
    // La tabla muestra las fechas de la ventana, la más nueva arriba.
    rpsVentana('todo');
    await espera(300);
    const filas = () => document.querySelectorAll('#rps-tabla tbody tr').length;
    out.filasTodo = filas();
    out.tiles = document.querySelectorAll('#rps-tiles > div').length;
    out.grafico = !!RPS_CHART && RPS_CHART.data.labels.length === n && (RPS_CHART.$rpsEventos || []).length === E.length;
    // Ocultar un tipo lo saca del gráfico y de la tabla.
    const fed = E.filter(e => e[1] === 'fed').length;
    rpsTipo('fed');
    await espera(200);
    out.ocultaFed = filas() === E.length - fed && RPS_CHART.$rpsEventos.length === E.length - fed;
    rpsTipo('fed');
    // Escala logarítmica y el acercamiento a una fecha.
    rpsLog(); out.log = RPS_CHART.options.scales.y.type === 'logarithmic'; rpsLog();
    rpsFoco('2019-08-11');
    await espera(200);
    out.foco = RPS_CHART.data.labels.length < 100 && RPS_CHART.data.labels[0] >= '2019-06-01' && filas() === out.filasTodo;
    rpsFoco(null);
    rpsVentana('2015');
    out.usd = document.getElementById('page-usd-riesgo').style.display !== 'none' && !document.getElementById('nav-riesgo');
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  if (rps.error || !rps.n) omitir('Riesgo país', 'la fuente no respondió: ' + (rps.error || 'sin datos'));
  else {
    check(rps.n > 6000 && rps.desde < '2000-01-01' && rps.habiles && rps.ordenada,
          'la serie trae el riesgo país diario desde 1999, sólo en días hábiles', JSON.stringify({ n: rps.n, desde: rps.desde, ultima: rps.ultima }));
    check(rps.eventos >= 60 && rps.eventosOk && rps.tipos, 'las fechas clave están en orden, con fecha y tipo, y hay de todos los tipos', JSON.stringify({ n: rps.eventos }));
    check(rps.reaccion, 'la reacción se mide contra el cierre anterior: las PASO de 2019, del viernes al lunes');
    check(rps.filasTodo === rps.eventos && rps.tiles >= 6 && rps.grafico, 'tarjetas, gráfico con las fechas y una fila por fecha',
          JSON.stringify({ filas: rps.filasTodo, tiles: rps.tiles, grafico: rps.grafico }));
    check(rps.ocultaFed && rps.log && rps.foco, 'ocultar un tipo, la escala logarítmica y acercarse a una fecha');
    check(rps.usd, 'está en dólares y no en pesos');
  }

  // El último dato, en la barra de arriba (en las dos secciones) y en la solapa
  // FX de Calculadoras, en pesos y en dólares. Tocar la barra lleva a la solapa.
  const rpBar = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    await rpBarraRefrescar();
    const u = rpUltimos();
    out.hay = !!u;
    if (!u) return out;
    const txt = id => (document.getElementById(id) || {}).textContent || '';
    const F = [..._rpSerie.mapa.keys()].filter(rpHabil).sort();
    out.ultimo = F[F.length - 1] === u.f && F[F.length - 2] === u.fAnt && u.d === u.v - u.vAnt;
    out.barra = txt('usd-rp') === futN(u.v, 0) && txt('usd-rp-fecha') === futFecha(u.f) && (u.d == null || txt('usd-rp-var') === futSg(u.d));
    const gr = document.getElementById('usd-rp-grupo');
    out.globo = /EMBI/.test(gr.title) && gr.title.includes(futFecha(u.f, 1));
    const caja = id => document.querySelector(`#${id} .fx-caja[data-fx="riesgo"]`);
    const bien = id => !!caja(id) && caja(id).querySelector('b').textContent === futN(u.v, 0) + ' pb' && /EMBI/.test(caja(id).querySelector('.fx-caja-tit').title);
    switchSection('pesos'); switchTab('fx'); await espera(300); fxPintar();
    out.pesos = gr.getClientRects().length > 0 && bien('page-fx');
    switchSection('usd'); switchUsdTab('usd-fx'); await espera(300); fxPintar();
    out.usd = gr.getClientRects().length > 0 && bien('page-usd-fx');
    switchSection('pesos'); switchTab('breakeven'); await espera(100);
    rpBarraIr(); await espera(400);
    out.ir = currentSection === 'usd' && document.getElementById('page-usd-riesgo').style.display !== 'none';
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  if (!rpBar.hay) omitir('Riesgo país en la barra y en FX', 'la fuente no respondió');
  else {
    check(rpBar.ultimo, 'el último dato hábil y la variación contra el anterior', JSON.stringify(rpBar));
    check(rpBar.barra && rpBar.globo, 'la barra muestra el riesgo país con su variación y su fecha', JSON.stringify(rpBar));
    check(rpBar.pesos && rpBar.usd, 'la barra se ve en las dos secciones y la solapa FX trae la caja, en pesos y en dólares', JSON.stringify(rpBar));
    check(rpBar.ir, 'tocar el riesgo país de la barra lleva a la solapa');
  }

  // Sintético ARS: el gráfico de los sintéticos contra la curva de LECAP. Con
  // sintéticos de prueba que no se guardan: la lista del usuario no se toca.
  console.log('\nSintético ARS contra la tasa fija');
  const sar = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    switchSection('pesos'); switchTab('sintetico');
    for (let k = 0; k < 40 && !(MAE_FUTUROS || []).length; k++) await espera(250);
    await espera(500);
    const out = { lecap: sintChart ? (sintChart.data.datasets.find(d => d.label === 'LECAP y BONCAP') || { data: [] }).data.length : 0 };
    const previo = SINT_BONDS.slice(), guardado = localStorage.getItem(SINT_BONDS_LS);
    const dls = DLK_BONDS.filter(b => b.precio > 0 && (MAE_FUTUROS || []).some(f => f.ticker === maeTickerFromVcto(b.vcto))).slice(0, 3);
    if (dls.length) {
      SINT_BONDS = dls.map(b => ({ ticker: b.ticker, precioFuturo: MAE_FUTUROS.find(f => f.ticker === maeTickerFromVcto(b.vcto)).precio }));
      SINT_DATA = SINT_BONDS.map(sintEnrich);
      sintRenderTable();
      const ds = sintChart && sintChart.data.datasets.find(d => /^Sintético/.test(d.label));
      out.sint = ds ? ds.data.length : 0;
      out.esperados = SINT_DATA.filter(r => r.tea != null && r.diasFechaFixing > 0).length;
      // El mismo número que la columna TIR, por la MD hasta el fixing, como en el Resumen.
      out.mismos = !!ds && ds.data.every(p => SINT_DATA.some(r => sintNameFromVcto(r.dlkBond.vcto) === p.t && Math.abs(p.y - r.tea * 100) < 1e-9
        && p.dias === r.diasFechaFixing && Math.abs(p.x - r.diasFechaFixing / 365 / (1 + r.tea)) < 1e-9));
      out.selector = !!document.querySelector('[data-curva-sel="sint"] select');
    }
    SINT_BONDS = previo; SINT_DATA = SINT_BONDS.map(sintEnrich); sintRenderTable();
    out.noGuarda = localStorage.getItem(SINT_BONDS_LS) === guardado;
    switchTab('breakeven');
    return out;
  });
  if (sar.sint == null) omitir('Sintético ARS contra la tasa fija', 'sin dollar linked con futuro del MAE');
  else check(sar.lecap > 0 && sar.sint === sar.esperados && sar.sint > 0 && sar.mismos && sar.selector && sar.noGuarda,
             'el gráfico pone cada sintético, con la TIR de la tabla, contra la curva de LECAP', JSON.stringify(sar));

  // Sintético USD: LECAP + compra de futuro, contra el dollar linked. Con el
  // formato del Sintético ARS: precios editables, la calculadora al costado y
  // el gráfico abajo.
  console.log('\nSintético USD');
  const sus = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    switchSection('pesos'); switchTab('sintusd');
    for (let k = 0; k < 60 && !(susDatos() && susDatos().filas.length); k++) await espera(250);
    susRender('ars');
    await espera(300);
    const D = susDatos();
    if (!D || !D.filas.length) return { sinDatos: true, fut: (MAE_FUTUROS || []).length, tc: dlkTCHoy() };
    const guardado = localStorage.getItem(SUS_LS);
    const out = { filas: document.querySelectorAll('#sus-tbody tr').length, esperadas: D.filas.length,
      grafico: !!SUS_CHARTS.ars, arrastre: !!document.getElementById('sus-chart-resize-handle'),
      editables: document.querySelectorAll('#sus-tbody .cv.editable').length,
      sinDif: !document.getElementById('sus-g-dif'), sinNotas: !document.getElementById('page-sintusd').textContent.includes('Cómo se lee') };
    // La cuenta, a mano: USD al vencimiento sobre USD hoy, anualizado.
    out.formula = D.filas.every(r => Math.abs(r.u - (Math.pow((r.pago / r.F) / (r.P / D.C.spot), 365 / r.d) - 1) * 100) < 1e-9);
    out.pago = D.filas.every(r => { const b = LECAPS.find(x => x.ticker === r.k); return b && Math.abs(r.pago - enrich(b).vf) < 1e-9; });
    // Una LECAP que vence el día del contrato usa su precio; otra, el interpolado y la marca.
    const fin = D.filas.find(r => r.ct && !r.ct.interp), mitad = D.filas.find(r => r.ct && r.ct.interp);
    out.contrato = !fin || Math.abs(fin.Fm - MAE_FUTUROS.find(f => f.ticker === fin.ct.ticker).precio) < 1e-9;
    out.interp = !mitad || document.getElementById('sus-tbody').innerHTML.includes('riesgo de base');
    out.dif = D.filas.filter(r => r.dif != null).every(r => Math.abs(r.dif - (r.u - r.ref.v) * 100) < 1e-9);
    out.refsOk = D.refs.every(o => o.enHorizonte);
    // Jugar con los precios: la TEA sale de lo escrito, la LECAP no cambia en
    // el resto de la app, y lo mismo que el de mercado vuelve al de mercado.
    const r0 = D.filas[0], b0 = LECAPS.find(x => x.ticker === r0.k), pxApp = b0.precio;
    susAplicar(r0.k, 'px', String(r0.Pm * 0.99)); susAplicar(r0.k, 'fut', String(r0.Fm * 1.01));
    susRender('ars');
    const r1 = susDatos().filas.find(r => r.k === r0.k);
    out.juega = r1.pxMan && r1.futMan && Math.abs(r1.P - r0.Pm * 0.99) < 1e-9 && Math.abs(r1.F - r0.Fm * 1.01) < 1e-9
      && Math.abs(r1.u - (Math.pow((r1.pago / r1.F) / (r1.P / D.C.spot), 365 / r1.d) - 1) * 100) < 1e-9
      && b0.precio === pxApp && !!JSON.parse(localStorage.getItem(SUS_LS) || '{}')[r0.k]
      && document.querySelectorAll('#sus-tbody .cv.c-green').length === 2;
    susAplicar(r0.k, 'px', String(r0.Pm));
    out.vuelve = !susDatos().filas.find(r => r.k === r0.k).pxMan;
    // La calculadora: se abre al costado, pliega el gráfico y muestra la cuenta.
    susAbrirPanel('ars', r0.k);
    out.panel = document.getElementById('sus-right-panel').classList.contains('open')
      && document.getElementById('sus-chart-area').style.height === '0px'
      && !!document.getElementById('sus-pp-px') && !!document.getElementById('sus-pp-fut')
      && document.getElementById('sus-pp-res').textContent.includes('USD al vencimiento');
    susPanelInput('ars', 'px', String(r0.Pm * 0.98));
    out.panelEdita = Math.abs(susDatos().filas.find(r => r.k === r0.k).P - r0.Pm * 0.98) < 1e-9;
    susCerrarPanel('ars');
    out.cierra = !document.getElementById('sus-right-panel').classList.contains('open') && document.getElementById('sus-chart-area').style.height !== '0px';
    susRestablecer();
    out.restablece = !localStorage.getItem(SUS_LS) && !susDatos().filas.some(r => r.pxMan || r.futMan);
    if (guardado) { localStorage.setItem(SUS_LS, guardado); SUS_MAN = null; }
    // El gráfico de tipo de cambio sigue, en el selector.
    susVista('ars', 'tc');
    out.tc = !!SUS_CHARTS.ars && SUS_CHARTS.ars.data.datasets.some(d => d.label === 'Futuros del MAE');
    susVista('ars', 'tasas');
    switchSection('usd'); switchUsdTab('usd-sintusd');
    await espera(800);
    out.usd = document.getElementById('page-usd-sintusd').style.display === 'flex' && document.querySelectorAll('#usus-tbody tr').length === out.esperadas;
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  if (sus.sinDatos) omitir('Sintético USD', `sin futuros del MAE o sin A3500 (${sus.fut} contratos, A3500 ${sus.tc})`);
  else {
    check(sus.filas === sus.esperadas && sus.esperadas > 0 && sus.editables === 2 * sus.esperadas && sus.grafico && sus.arrastre && sus.sinDif && sus.sinNotas,
          'una fila por LECAP con su precio y su futuro editables, y el gráfico abajo con el borde para el alto', JSON.stringify(sus));
    check(sus.formula && sus.pago, 'TEA en USD = (pago / futuro) / (precio / A3500), anualizada, con el pago de la LECAP');
    check(sus.contrato && sus.interp, 'al vencimiento del contrato, su precio; antes de fin de mes, interpolado y marcado');
    check(sus.dif && sus.refsOk, 'la diferencia es contra el dollar linked de referencia, dentro del horizonte de futuros');
    check(sus.juega && sus.vuelve, 'los precios escritos mueven la TEA sin tocar la LECAP en el resto de la app, y el de mercado vuelve a ser de mercado');
    check(sus.panel && sus.panelEdita && sus.cierra && sus.restablece,
          'la calculadora se abre al costado y pliega el gráfico, se edita desde ahí, y Restablecer borra lo escrito',
          JSON.stringify({ panel: sus.panel, edita: sus.panelEdita, cierra: sus.cierra, restablece: sus.restablece }));
    check(sus.tc && sus.usd, 'el tipo de cambio esperado sigue en el selector del gráfico, y la misma calculadora desde dólares');
  }

  // Desvío histórico contra la curva, en pesos y en dólares.
  console.log('\nDesvío histórico contra la curva');
  const dv = await page.evaluate(async () => {
    const out = {};
    // Sintético: puntos sobre y = 3 + 2·ln(x) salvo uno, 50 pb arriba.
    const filas = [5, 20, 60, 120, 250, 400].map((x, i) => ({ ticker: 'B' + i, dias: x, tir: 3 + 2 * Math.log(x) + (i === 3 ? 0.5 : 0) }));
    const m = desvDeRueda(filas, 'dias', 'log');
    out.sintetico = m && m.size === 6 && m.get('B3').d > 30 && [...m.values()].reduce((s, v) => s + v.d, 0) < 1e-6;
    const probar = async (sec, abrir, sector) => {
      abrir();
      await new Promise(r => setTimeout(r, 1200));
      desvSet(sec, 'modo', 'desvio');
      (sec === 'ars' ? curvasArsSetSector : curvasUsdSetSector)(sector);
      const res = await desvCalcular(sec, sector, '6M');
      await new Promise(r => setTimeout(r, 1500));
      const o = { filas: res.filas.length, ruedas: res.ruedas,
        dom: document.querySelectorAll(`#${desvCfg(sec).p}-dv-tabla tr`).length,
        chart: !!desvCharts[sec], errores: [] };
      for (const f of res.filas) if (f.st && Math.abs(f.st.z - (f.actual - f.st.media) / f.st.sd) > 1e-9) o.errores.push(f.ticker);
      // La curva de cada rueda deja los desvíos centrados: suman casi cero.
      const s = res.filas.reduce((a, f) => a + f.actual, 0);
      o.centrado = Math.abs(s) < 1e-6 * Math.max(1, res.filas.length);
      desvSet(sec, 'modo', 'curvas');
      return o;
    };
    out.ars = await probar('ars', () => { switchSection('pesos'); switchTab('curvas-ars'); }, 'CER');
    out.usd = await probar('usd', () => { switchSection('usd'); switchUsdTab('usd-curvas'); }, 'GLO');
    out.sync = SUPA_USER_KEYS.includes(DESV_LS);
    return out;
  });
  check(dv.sintetico, 'el desvío es la distancia a la curva de la rueda: centrado en cero y positivo para el que rinde de más');
  check(dv.sync, 'el modo y el rango del desvío viajan por usuario');
  for (const [k, nombre] of [['ars', 'pesos (CER)'], ['usd', 'dólares (Globales)']]) {
    const o = dv[k];
    if (!o.filas) { omitir(`desvío histórico en ${nombre}`, 'sin curva para hoy'); continue; }
    check(o.dom === o.filas && o.chart && o.ruedas > 20 && o.errores.length === 0,
          `desvío histórico en ${nombre}: una fila por bono, historia de la curva y z bien calculado`, JSON.stringify(o));
  }

  // A/B en Series: retorno total con lo cobrado, y el relativo.
  console.log('\nComparación A/B');
  const ab = await page.evaluate(async () => {
    const out = {};
    // Sintético: cobra 5 el segundo día y vence el tercero (precio cero).
    const precio = new Map([['2026-01-01', 100], ['2026-01-02', 98]]);
    const r = abRetornos(precio, [{ fecha: '2026-01-02', monto: 5 }, { fecha: '2026-01-03', monto: 100 }], ['2026-01-01', '2026-01-02', '2026-01-04']);
    out.sintetico = Math.abs(r[0]) < 1e-12 && Math.abs(r[1] - 0.03) < 1e-12 && Math.abs(r[2] - 0.05) < 1e-12;
    // Un CER cero cupón paga una vez: 100 por el coeficiente de su vencimiento.
    const lecer = CER_BONDS.find(b => b.tipo === 'lecer' && b.emision && b.vcto && b.vcto < hoyAR());
    if (lecer) {
      const f = abCerFlujos(lecer);
      const fac = cerGetValorCer(parseDate(lecer.vcto)) / cerGetValorCer(parseDate(lecer.emision));
      out.lecer = f.length === 1 && Math.abs(f[0].monto - 100 * fac) < 1e-9;
    }
    const probar = async (sec, abrir, a, b) => {
      abrir();
      await new Promise(r => setTimeout(r, 2000));
      const P = abPrefs()[sec]; P.a = a; P.b = b; P.vista = 'retorno';
      seriesSetModo(sec, 'ab');
      for (let i = 0; i < 30 && !(seriesEstado[sec].chart && seriesEstado[sec].chart.data.datasets.length === 3); i++) await new Promise(r => setTimeout(r, 300));
      const ch = seriesEstado[sec].chart;
      const o = { datasets: ch ? ch.data.datasets.length : 0, resumen: document.getElementById(`series-${sec}-ab-res`).textContent };
      if (ch && o.datasets === 3) {
        // En la última rueda con los dos: durante la rueda la foto de hoy puede
        // haber llegado para uno solo.
        const ds = ch.data.datasets, rel = ds[2].data[ds[2].data.length - 1];
        const ra = rel && ds[0].data.find(q => q.x === rel.x), rb = rel && ds[1].data.find(q => q.x === rel.x);
        o.relativo = ra && rb ? Math.abs(rel.y - 100 * (1 + ra.y / 100) / (1 + rb.y / 100)) < 1e-3 : null;
      }
      o.sectoresOcultos = document.getElementById(`series-${sec}-sectores`).style.display === 'none';
      seriesSetModo(sec, 'tasas');
      o.vuelve = document.getElementById(`series-${sec}-sectores`).style.display !== 'none' && document.getElementById(`series-${sec}-abbar`).style.display === 'none';
      return o;
    };
    const tf = LECAPS.find(x => x.precio > 0), cer = CER_BONDS.find(x => x.precio > 0 && !TAMAR_BONDS.some(t => t.ticker === x.ticker));
    out.ars = tf && cer ? await probar('ars', () => { switchSection('pesos'); switchTab('series-ars'); }, 'TF|' + tf.ticker, 'CER|' + cer.ticker) : null;
    const al = BON_BONDS.find(x => x.ticker === 'AL30'), gd = GLO_BONDS.find(x => x.ticker === 'GD30');
    out.usd = al && gd ? await probar('usd', () => { switchSection('usd'); switchUsdTab('usd-series'); }, 'BON|AL30', 'GLO|GD30') : null;
    out.sync = SUPA_USER_KEYS.includes(AB_LS);
    return out;
  });
  check(ab.sintetico, 'el retorno total suma lo cobrado y, después del último pago, queda en lo cobrado');
  if (ab.lecer != null) check(ab.lecer, 'un CER cero cupón paga 100 por el coeficiente de su vencimiento');
  check(ab.sync, 'la elección A/B viaja por usuario');
  for (const [k, nombre] of [['ars', 'pesos'], ['usd', 'dólares']]) {
    const o = ab[k];
    if (!o) { omitir(`A/B en ${nombre}`, 'sin instrumentos'); continue; }
    check(o.datasets === 3 && o.relativo === true && /rindió más/.test(o.resumen) && o.sectoresOcultos && o.vuelve,
          `A/B en ${nombre}: dos retornos totales y el relativo, y al salir vuelven los sectores`, JSON.stringify(o));
  }

  // Las matrices de forwards en pesos: sin "%%" ni infinitos.
  console.log('\nForwards en pesos');
  const fw = await page.evaluate(async () => {
    switchSection('pesos'); switchTab('forwards');
    await new Promise(r => setTimeout(r, 2000));
    const t = ['fwd-tf-wrap', 'fwd-cer-wrap', 'fwd-tamar-wrap'].map(id => (document.getElementById(id) || {}).innerText || '').join(' ');
    return { celdas: (t.match(/%/g) || []).length, dobles: (t.match(/%%/g) || []).length, infinitos: (t.match(/Infinity|NaN/g) || []).length };
  });
  if (!fw.celdas) omitir('matrices de forwards', 'sin tasas');
  else check(fw.dobles === 0 && fw.infinitos === 0, 'las matrices de forwards en pesos no muestran "%%" ni infinitos', JSON.stringify(fw));

  // Cartera: valores, DV01, escenarios y VaR, y que se vea igual desde las dos
  // secciones.
  console.log('\nCartera');
  const ca = await page.evaluate(async () => {
    const out = {};
    // Sintéticos: el retorno diario suma lo pagado, y el percentil interpola.
    const rd = cartRetornosDiarios(new Map([['2026-01-01', 100], ['2026-01-02', 101]]), [{ fecha: '2026-01-02', monto: 1 }]);
    out.retorno = Math.abs(rd.get('2026-01-02') - 0.02) < 1e-12;
    out.percentil = cartPercentil([1, 2, 3, 4, 5], 0.25) === 2 && cartPercentil([0, 10], 0.05) === 0.5;
    const previo = JSON.stringify(cartLeer());
    switchSection('pesos'); switchTab('cartera');
    await new Promise(r => setTimeout(r, 800));
    cartNueva();
    const c = cartActiva();
    const liq = bopFmtDate(G_LIQ || addHabiles(TODAY, 1));
    const tf = LECAPS.find(b => b.precio > 0 && parseDate(b.vcto) > parseDate(liq));
    const usd = BON_BONDS.find(b => b.lastPrecio > 0);
    if (!tf || !usd) { out.sinPrecios = true; CART = JSON.parse(previo); cartGuardar(); return out; }
    // Una posición en monto: los nominales salen del precio.
    document.getElementById('cart-inst').value = 'TF|' + tf.ticker;
    document.getElementById('cart-cant').value = '1000000';
    document.getElementById('cart-modo').value = 'monto';
    cartAgregar('ars');
    out.monto = Math.abs(c.pos[0].vn - 1000000 / tf.precio * 100) < 1e-6;
    c.pos.push({ inst: 'BON|' + usd.ticker, vn: 10000 });
    cartGuardar();
    // El MEP llega de data912 cuando la cartera se repinta: en las máquinas de
    // GitHub a veces tarda más de un segundo y medio. Se espera hasta 8.
    await new Promise(r => setTimeout(r, 1500));
    for (let k = 0; k < 26 && !(_cartMep > 0); k++) await new Promise(r => setTimeout(r, 250));
    const mep = _cartMep;
    out.mep = mep > 0;
    for (const vista of ['ARS', 'USD']) {
      const res = cartCalcular(c, vista, mep, liq);
      const suma = res.ok.reduce((s, p) => s + p.valorVista, 0);
      const dv01 = res.ok.reduce((s, p) => s + p.valorVista * p.md * 1e-4, 0);
      out[vista] = { total: Math.abs(res.total - suma) < 1e-6, dv01: Math.abs(res.dv01 - dv01) < 1e-6 };
    }
    // El tipo de instrumento filtra la lista.
    const tipoSel = document.getElementById('cart-tipo'), instSel = document.getElementById('cart-inst');
    tipoSel.value = 'BON'; cartTipo('ars');
    out.filtro = instSel.options.length > 0 && [...instSel.options].every(o => o.value.startsWith('BON|'));
    tipoSel.value = ''; cartTipo('ars');
    out.todos = [...instSel.options].some(o => o.value.startsWith('TF|')) && [...instSel.options].some(o => o.value.startsWith('GLO|'));
    // Los dólares van en MEP aunque la sección Dólares mire cable.
    const pxMep = cartPrecioUsd(usd), monedaAntes = usdCurrency;
    usdCurrency = 'Cable';
    const evCable = cartEvaluar({ inst: 'BON|' + usd.ticker, vn: 100 }, liq);
    usdCurrency = monedaAntes;
    out.mepSiempre = pxMep > 0 && (usd.lastPrecioMEP > 0 ? evCable.precio === usd.lastPrecioMEP : evCable.error === 'Sin precio');
    // Sin el escenario a una fecha.
    out.sinEscFecha = !document.getElementById('cart-e-palancas') && typeof cartEscRender === 'undefined';
    // La misma cartera desde dólares.
    switchSection('usd'); switchUsdTab('usd-cartera');
    await new Promise(r => setTimeout(r, 1500));
    out.desdeUsd = document.querySelectorAll('#ucart-tbody tr').length === c.pos.length && document.getElementById('ucart-sel').value === c.id;
    out.botones = !!document.getElementById('nav-cartera') && !!document.getElementById('nav-usd-cartera');
    out.sync = SUPA_USER_KEYS.includes(CART_LS);
    CART = JSON.parse(previo); cartGuardar();
    return out;
  });
  check(ca.retorno && ca.percentil, 'el retorno diario de la cartera suma lo cobrado y el percentil del VaR interpola');
  if (ca.sinPrecios) omitir('cartera en vivo', 'sin precios de tasa fija o de Bonares');
  else {
    check(ca.monto, 'una posición cargada en monto se pasa a nominales con el precio');
    check(ca.mep && ['ARS', 'USD'].every(v => ca[v].total && ca[v].dv01),
          'en pesos y en dólares: el total suma las posiciones y el DV01 es valor × MD', JSON.stringify({ ARS: ca.ARS, USD: ca.USD }));
    check(ca.filtro && ca.todos, 'el tipo de instrumento filtra la lista, y en Todos vuelven todos');
    check(ca.mepSiempre, 'los bonos en dólares van en MEP aunque la sección Dólares mire cable');
    check(ca.sinEscFecha, 'el escenario a una fecha ya no está');
    check(ca.desdeUsd && ca.botones && ca.sync, 'la misma cartera se ve desde las dos secciones y viaja por usuario', JSON.stringify(ca));
  }

  // Escenarios de tasas: reprecio instantáneo con un shock por nodo.
  console.log('\nCartera: escenarios de tasas');
  const ts = await page.evaluate(async () => {
    const out = {};
    const N = CART_TS_NODOS, a = 100, cerca = (x, y, tol = 1e-9) => Math.abs(x - y) < tol;
    const f = k => N.map(n => cartTsForma(k, a, n));
    const pb = f('pbfly');
    out.formas = f('par').every(v => v === a) && cerca(f('par').length, 10)
      && cerca(f('bullst')[0], -a) && cerca(f('bullst')[9], 0) && cerca(f('bearst')[0], 0) && cerca(f('bearst')[9], a)
      && cerca(f('bullfl')[0], 0) && cerca(f('bullfl')[9], -a) && cerca(f('bearfl')[0], a) && cerca(f('bearfl')[9], 0)
      && cerca(pb[0], a) && cerca(pb[9], a) && Math.min(...pb) < -0.7 * a && f('nbfly').every((v, i) => cerca(v, -pb[i]))
      && cartTsForma('par', -50, 3) === -50;
    const arr = N.map((_, i) => i * 10);
    out.interpola = cerca(cartTsEn(arr, 1), 20 / 1e4) && cerca(cartTsEn(arr, 1.5), 25 / 1e4) && cerca(cartTsEn(arr, 0.1), 0) && cerca(cartTsEn(arr, 30), 90 / 1e4);

    const previo = JSON.stringify(cartLeer());
    switchSection('pesos'); switchTab('cartera');
    await new Promise(r => setTimeout(r, 800));
    cartNueva();
    const c = cartActiva();
    const liq = bopFmtDate(G_LIQ || addHabiles(TODAY, 1));
    const tf = LECAPS.filter(b => b.precio > 0 && parseDate(b.vcto) > new Date(parseDate(liq).getTime() + 60 * 86400000)).pop();
    const usd = BON_BONDS.find(b => b.lastPrecio > 0);
    const tam = TAMAR_BONDS.find(b => b.precio > 0 && !dualTipo(b) && parseDate(b.vcto) > new Date(parseDate(liq).getTime() + 120 * 86400000));
    if (!tf || !usd) { CART = JSON.parse(previo); cartGuardar(); return { ...out, sinPrecios: true }; }
    c.pos = [{ inst: 'TF|' + tf.ticker, vn: 1000000 }, { inst: 'BON|' + usd.ticker, vn: 10000 }].concat(tam ? [{ inst: 'TAMAR|' + tam.ticker, vn: 1000000 }] : []);
    c.tasas = { sc: 'par', m: 0, a: 'all' };
    cartGuardar();
    await new Promise(r => setTimeout(r, 1500));
    const res = CART_RES.ars;
    // En cero no cambia nada.
    let R = cartTsCalcular(res, c);
    out.cero = R.filas.length === res.ok.length && R.filas.length >= 2 && R.filas.every(x => x.r != null && Math.abs(x.r) < 1e-12);
    // La suma de las key rate durations de un bono de flujos fijos es su duración
    // modificada a la TIR efectiva.
    const mdEf = ev => {
      const l = parseDate(liq), y = ev.y / 100; let pv = 0, t = 0;
      ev.flujos.forEach(q => { const a = diasACT(l, parseDate(q.fecha)) / 365; if (a <= 0) return; const v = q.flujo / Math.pow(1 + y, a); pv += v; t += a * v; });
      return t / pv / (1 + y);
    };
    out.krd = R.filas.filter(x => x.g !== 'TAMAR').map(x => ({ t: x.ev.ticker, suma: x.kr.reduce((s, k) => s + k, 0), md: mdEf(x.ev) }));
    out.krdOk = out.krd.every(x => Math.abs(x.suma - x.md) < 1e-4);
    const tamF = R.filas.find(x => x.g === 'TAMAR');
    out.tamar = tamF ? { efectiva: tamF.kr.reduce((s, k) => s + k, 0), md: tamF.ev.md } : null;
    // +100 pb en paralelo: con flujos fijos la pérdida es menor que la lineal
    // (convexidad), y un solo cupón cero es su propio bullet.
    c.tasas = { sc: 'par', m: 100, a: 'all' };
    R = cartTsCalcular(res, c);
    out.convexo = R.tot < 0 && R.tot > R.lin && Math.abs(R.tot - R.lin) < Math.abs(R.lin) * 0.05;
    out.nodos = Math.abs(R.nodos.reduce((s, v) => s + v, 0) - R.lin) < 1e-6 * Math.max(1, Math.abs(R.lin));
    const soloTF = { pos: [c.pos[0]], tasas: { sc: 'par', m: 100, a: 'all' } };
    const resTF = cartCalcular(soloTF, 'ARS', res.mep, liq), RT = cartTsCalcular(resTF, soloTF);
    out.bullet = RT.tot !== 0 && Math.abs(RT.tot - RT.bullet) < Math.abs(RT.tot) * 1e-6;
    // Aplicar sólo al hard dollar: la tasa fija no se mueve.
    c.tasas = { sc: 'par', m: 100, a: 'USD' };
    R = cartTsCalcular(res, c);
    out.soloUsd = R.filas.find(x => x.g === 'TF').r === 0 && R.filas.find(x => x.g === 'USD').r < 0;
    // La pantalla: tocar un nodo pasa a personalizado y mueve sólo ese nodo.
    c.tasas = { sc: 'par', m: 100, a: 'all' };
    cartTsGuardar();
    await new Promise(r => setTimeout(r, 300));
    out.dom = { tiles: document.querySelectorAll('#cart-ts-tiles > div').length,
      inputs: document.querySelectorAll('#cart-ts-in input').length, grupos: R.grupos.length,
      filas: document.querySelectorAll('#cart-ts-pos tr').length, chart: !!CART_TS_CHART.ars };
    cartTsNodo('ars', 'TF', 2, 250);
    const t = cartTs(cartActiva());
    out.custom = t.sc === 'custom' && t.shk.TF[2] === 250 && t.shk.TF[1] === 100 && t.shk.USD[2] === 100
      && document.getElementById('cart-ts-esc').value === 'custom' && document.getElementById('cart-ts-m').disabled;
    cartTsSet('ars', 'reset');
    out.reset = cartTs(cartActiva()).sc === 'par' && !cartTs(cartActiva()).shk;
    CART = JSON.parse(previo); cartGuardar();
    return out;
  });
  check(ts.formas && ts.interpola, 'los escenarios armados tienen su forma y el shock se interpola entre nodos');
  if (ts.sinPrecios) omitir('escenarios de tasas en vivo', 'sin precios de tasa fija o de Bonares');
  else {
    check(ts.cero, 'sin shock no cambia ningún precio');
    check(ts.krdOk, 'las key rate durations de un bono de flujos fijos suman su duración modificada', JSON.stringify(ts.krd));
    if (ts.tamar) check(ts.tamar.efectiva < ts.tamar.md, 'en TAMAR la TAMAR proyectada acompaña: la duración efectiva es menor que la del bono a tasa fija', JSON.stringify(ts.tamar));
    check(ts.convexo && ts.nodos, '+100 pb: la pérdida es menor que la lineal (convexidad) y los nodos suman la lineal');
    check(ts.bullet, 'un solo cupón cero es su propio bullet');
    check(ts.soloUsd, 'aplicado sólo al hard dollar, la tasa fija no se mueve');
    check(ts.dom.tiles === 4 && ts.dom.inputs === 10 * ts.dom.grupos && ts.dom.filas === ts.dom.grupos && ts.dom.chart,
          'la pantalla muestra las cuatro tarjetas, un nodo por grupo, el gráfico y una fila por bono', JSON.stringify(ts.dom));
    check(ts.custom && ts.reset, 'tocar un nodo pasa a personalizado y mueve sólo ese nodo; restablecer vuelve al paralelo');
  }

  // Riesgo: la cartera de la mesa, la misma desde las dos secciones, y la
  // cobertura de mínima varianza, las dos con la historia de tasas.
  console.log('\nRiesgo');
  const rg = await page.evaluate(async () => {
    const out = {};
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const esperar = async (fn, ms) => { for (let k = 0; k < ms / 250 && !fn(); k++) await espera(250); return fn(); };
    // Cobertura, sintéticos. A = 2·B: correlación 1, delta 2, no queda nada.
    const fechas = Array.from({ length: 100 }, (_, i) => '2026-' + String(1 + Math.floor(i / 28)).padStart(2, '0') + '-' + String(1 + i % 28).padStart(2, '0'));
    const ruido = i => Math.sin(i * 1.7) + 0.5 * Math.cos(i * 0.31);
    const serie = f => new Map(fechas.map((d, i) => [d, f(i)]));
    const B = { dP: serie(ruido), dv01: 2 };
    const A2 = { dP: serie(i => 2 * ruido(i)), dv01: 2 };
    const e = cobEst(A2, B, fechas.slice(-60));
    out.exacta = Math.abs(e.rho - 1) < 1e-9 && Math.abs(e.delta - 2) < 1e-9 && e.queda < 1e-6;
    // Con ruido propio: delta = corr × σA / σB, y queda = √(1 − corr²).
    const C = { dP: serie(i => ruido(i) + Math.sin(i * 5.3)), dv01: 2 };
    const e2 = cobEst(C, B, fechas.slice(-60));
    out.formula = Math.abs(e2.delta - e2.rho * e2.sa / e2.sb) < 1e-9 && Math.abs(e2.queda - Math.sqrt(1 - e2.rho * e2.rho)) < 1e-9 && e2.rho > 0 && e2.rho < 1;
    // En la historia: A = 2·B se cubre del todo; con DV01 iguales (1 a 1) queda la mitad.
    const h = cobHistoria(A2, B, 20);
    out.historia = h.est < 1e-6 && Math.abs(h.dv01 - 0.5) < 1e-9 && h.per === 4;
    // La historia de tasas: con la curva subiendo 1 pb por día en todos los plazos y un bono
    // con tasa propia el día 1, el 4 y el 5. Antes de la primera y en el hueco, la curva; el
    // día que vuelve, se pone al día: 1 + 10 − (2 + 1) = 8, y en los tres días suma lo propio.
    const calD = ['2026-02-02', '2026-02-03', '2026-02-04', '2026-02-05', '2026-02-06', '2026-02-09'];
    const Cs = { cal: calD, de: () => CART_TS_NODOS.map(() => 1) };
    const nivD = new Map([[calD[1], { y: 10, T: 2 }], [calD[4], { y: 10.1, T: 2 }], [calD[5], { y: 10.12, T: 2 }]]);
    const Dd = mesaDeltas(nivD, Cs, 'USD', 2);
    out.deltas = [1, 2, 3, 4, 5].map(j => Math.round(Dd.d.get(calD[j]) * 1e6) / 1e6).join(',') === '1,1,1,8,2'
      && Dd.ini === calD[1] && Dd.fin === calD[5] && Dd.ds.length === 2 && Dd.gap.join(',') === '3,1';
    // Un precio suelto que salta y vuelve no cuenta; un salto que se queda, sí.
    const fS = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-09'];
    const sS = mesaSinSaltos(new Map(fS.map((f, i) => [f, { y: [10, 10.05, 13, 10.1, 10.08, 10.12][i], T: 2 }])));
    const sQ = mesaSinSaltos(new Map(fS.map((f, i) => [f, { y: [10, 10.05, 13, 13.1, 13.08, 13.12][i], T: 2 }])));
    out.saltos = !sS.has(fS[2]) && sS.size === 5 && sQ.size === 6;
    // El riesgo de la cartera, sintético: los aportes suman el riesgo, que es el
    // desvío del resultado de la ventana; una posición sin historia queda afuera.
    const f2 = Array.from({ length: 300 }, (_, i) => new Date(Date.UTC(2025, 0, 2 + i)).toISOString().slice(0, 10));
    const x = i => Math.sin(i * 1.3) * 1000, y = i => Math.cos(i * 0.7) * 600;
    const M = mesaMedir([
      { pos: { inst: 'A' }, r: new Map(f2.map((f, i) => [f, x(i)])) },
      { pos: { inst: 'B' }, r: new Map(f2.map((f, i) => [f, 0.5 * x(i) + y(i)])) },
      { pos: { inst: 'C' }, r: new Map(f2.slice(0, 10).map(f => [f, 1])) },
    ], 60);
    const pnl = f2.map((f, i) => 1.5 * x(i) + y(i));
    // Lo propio del crédito: se suma aparte, por la parte de la ventana sin tasa propia, y el
    // VaR se escala en la misma proporción.
    const conPropio = cubre => mesaMedir([
      { pos: { inst: 'A' }, r: new Map(f2.map((f, i) => [f, x(i)])) },
      { pos: { inst: 'P' }, r: new Map(f2.map((f, i) => [f, 0.3 * x(i)])), propioDia: 500, cubre },
    ], 60);
    const P1 = conPropio({ d: true, ini: null, fin: null }), P2 = conPropio({ d: true, ini: f2[269], fin: f2[289] });
    const h1 = Math.sqrt(cobVar(f2.map((f, i) => 1.3 * x(i)).slice(-60))), v1 = -cartPercentil(f2.map((f, i) => 1.3 * x(i)).slice(-MESA_ANIO), 0.05);
    out.propio = Math.abs(P1.sigma - Math.sqrt(h1 * h1 + 500 * 500)) < 1e-6 && Math.abs(P1.aportes.reduce((a, q) => a + q.aporte, 0) - P1.sigma) < 1e-6
      && Math.abs(P1.propio - 500) < 1e-9 && Math.abs(P1.v95 - v1 * P1.sigma / h1) < 1e-6 && P1.aportes[1].fuera === 1
      && Math.abs(P2.propio - 500 * Math.sqrt(40 / 60)) < 1e-9 && Math.abs(P2.aportes[1].fuera - 40 / 60) < 1e-12;
    out.medir = M.n === 300 && Math.abs(M.aportes.reduce((a, q) => a + q.aporte, 0) - M.sigma) < 1e-6 && M.sigma <= M.sumaSolo + 1e-9
      && Math.abs(M.sigma - Math.sqrt(cobVar(pnl.slice(-60)))) < 1e-6 && M.v99 >= M.v95 && Math.abs(M.peor.v - Math.min(...pnl)) < 1e-6
      && M.sinHist.length === 1 && M.sinHist[0].inst === 'C' && M.pctl >= 0 && M.pctl <= 1 && M.nRoll > 200;
    // El control del VaR: cada rueda contra el percentil del año anterior.
    let e95 = 0, e99 = 0;
    for (let k = 60; k < 300; k++) { const prev = pnl.slice(Math.max(0, k - 250), k); if (pnl[k] < cartPercentil(prev, 0.05)) e95++; if (pnl[k] < cartPercentil(prev, 0.01)) e99++; }
    out.control = M.control.tests === 240 && M.control.e95 === e95 && M.control.e99 === e99 && M.ultimo.f === f2[299] && Math.abs(M.ultimo.tot - pnl[299]) < 1e-6
      && mesaControlVeredicto({ tests: 240, e95: 12, e99: 2 }) === 'en línea' && mesaControlVeredicto({ tests: 240, e95: 30, e99: 6 }) === 'subestima' && mesaControlVeredicto({ tests: 40, e95: 2, e99: 0 }) === null;
    // Stress: los pb por nodo salen de los bonos cerca de cada plazo; si no hay, se interpola.
    const nod = mesaNodosDe([{ x: 1, d: 100 }, { x: 10, d: 300 }, { x: 0.02, d: 9999 }]);
    out.nodos = nod[2] === 100 && nod[5] === Math.round(100 + 200 * 4 / 9) && nod[0] === 100 && nod[9] === 300 && mesaNodosDe([]) === null
      && Math.abs(mesaNodosDe([{ x: 1, d: 100 }, { x: 10, d: 300 }], true)[5] - (100 + 200 * 4 / 9)) < 1e-9
      && MESA_ST_SECTORES.USD.join() === 'BON,GLO' && MESA_ST_SECTORES.BOP.join() === 'BOP' && mesaGrupo('BOP') === 'BOP' && mesaGrupo('PROV') === 'USD' && mesaGrupo('CRT') === 'TAMAR'
      && Math.abs(mesaTeaArchivo('TF', { tir: 36.5, dias: 365 }) - 36.5) < 1e-9 && mesaTeaArchivo('TF', { tir: 36.5, dias: 30 }) > 36.5 && mesaTeaArchivo('CER', { tir: 8 }) === 8;
    // Crédito $ sin precio en vivo: el último cierre archivado, sin lo que pagó desde
    // entonces, con su fecha y sin resultado de hoy. Con precio, vuelve el precio.
    const hayCp = await cpCargar().then(() => credCpDatos()).then(() => CRED_ULT.size > 0, () => false);
    if (hayCp) try {
      const ctx = mesaCpCtx(), liqS = fmtDate(ctx.liq), px0 = CP_PX, ult0 = CRED_ULT, man0 = CP_MANUAL, max0 = CRED_ULT_MAX;
      const ev = b => cartEvaluar({ inst: mesaCatalogo().find(q => q.ticker === b.ticker && /^CR/.test(q.fam)).inst, vn: 1e6 }, bopFmtDate(ctx.liq));
      const vivos = CP_DOC.bonos.filter(b => b.vto > liqS && mesaFamCp(b) && CRED_ULT.has(b.ticker) && diasACT(parseDate(CRED_ULT.get(b.ticker).f), TODAY) <= CRED_ULT_MAX);
      out.cierre = { archivo: CRED_ULT.size, con: 0, ruedaDe: [...CRED_ULT.values()].map(q => q.f).sort().pop() };
      try {
        CP_PX = new Map(); CP_MANUAL = {};
        const evs = vivos.map(b => ({ b, e: ev(b) }));
        out.cierre.vivos = vivos.length;
        out.cierre.con = evs.filter(q => !q.e.error && q.e.viejo === CRED_ULT.get(q.b.ticker).f && /cierre \d\d\/\d\d/.test(q.e.marca) && q.e.precio > 0).length;
        // Un bono que pagó hace poco: un cierre de antes del pago vale eso menos el pago.
        const F = vivos.map(b => {
          const pg = (b.capitaliza ? [] : b.pagos || []).filter(f => f < liqS && f > fmtDate(restarHabiles(parseDate(hoyAR()), 80))).pop();
          return pg && ['Fija', 'TAMAR', 'BADLAR'].includes(b.indice) ? { b, pg } : null;   // los que pagan en pesos sin ajuste
        }).filter(Boolean)[0];
        if (F) {
          const antes = fmtDate(restarHabiles(parseDate(F.pg), 5)), fl = cpFlujos(F.b, { ...ctx, liq: addHabiles(parseDate(antes), 1) }).flujos.filter(q => q.f <= liqS);
          const pago = fl.reduce((s, q) => s + q.total, 0);
          CRED_ULT = new Map([[F.b.ticker, { f: antes, p: 104 }]]); CRED_ULT_MAX = 400;
          const e = ev(F.b);
          CRED_ULT_MAX = 1;
          out.cierre.vencido = /^Sin precio; el último cierre es del/.test(ev(F.b).error || '');
          CRED_ULT_MAX = max0;
          out.cierre.pago = pago > 0 && Math.abs(e.precio - (104 - pago)) < 1e-6 && /menos lo que pagó/.test(e.marca);
        }
        CRED_ULT = ult0;
        // Hoy: con el cierre no hay resultado; con precio en vivo, sí, y sin la marca.
        const q0 = evs.find(q => !q.e.error), R = { cierres: new Map([[q0.e.inst, { f: '2026-12-01', p: q0.e.precio * 0.99, mep: 1500 }]]) };
        const viejo = mesaHoy([{ ...q0.e, moneda: 'ARS' }], R, 1500);
        CP_PX = new Map([[q0.b.ticker, { precio: ult0.get(q0.b.ticker).p, fuente: 'data912', bid: null, ask: null, pct: null }]]);
        const v = ev(q0.b), vivo = mesaHoy([{ ...v, moneda: 'ARS' }], R, 1500);
        out.cierre.hoy = viejo === null && !!vivo && vivo.tot > 0 && !v.viejo && !v.marca;
      } finally { CP_PX = px0; CRED_ULT = ult0; CP_MANUAL = man0; CRED_ULT_MAX = max0; }
    } catch (e) { out.cierre = { error: e.message }; }
    // Sin acceso: el aviso, y ninguna posición.
    switchSection('pesos'); switchTab('mesa');
    await esperar(() => (document.getElementById('mesa-aviso') || {}).style && document.getElementById('mesa-aviso').style.display === 'block', 8000);
    out.sinAcceso = MESA.sinAcceso && /autorizadas/.test(document.getElementById('mesa-aviso').textContent) && !document.querySelector('#mesa-tbody tr[data-inst]');
    // El equipo (simulado) con una cartera de ejemplo, sin escribir en la base.
    const antes = BRIEF_EQUIPO;
    BRIEF_EQUIPO = true;
    try {
      const liq = bopFmtDate(G_LIQ || addHabiles(TODAY, 1)), cat = cartCatalogo();
      const conPrecio = f => cat.filter(q => q.fam === f).map(q => q.inst).find(i => { const ev = cartEvaluar({ inst: i, vn: 100 }, liq); return !ev.error && ev.precio > 0; });
      const usd = conPrecio('BON'), ars = conPrecio('CER') || conPrecio('TF');
      if (!usd || !ars) out.sinPrecios = true;
      else {
        Object.assign(MESA, { ts: Date.now(), sinAcceso: false, falta: false, error: null, aviso: '', capital: 20e6, pos: [{ inst: usd, vn: 1e6 }, { inst: ars, vn: -2e8 }] });
        MESA_FIRMA.ars = MESA_FIRMA.usd = null;
        await mesaRender('ars', true);
        const R = MESA_RES && MESA_RES.riesgo, msg = document.getElementById('mesa-mensaje').textContent;
        out.ars = {
          filas: document.querySelectorAll('#mesa-tbody tr[data-inst]').length === 2,
          tiles: document.querySelectorAll('#mesa-tiles > div').length === 8,
          columnas: document.querySelectorAll('#mesa-thead th').length === 13,
          riesgo: !!(R && R.sigma > 0) && Math.abs(R.aportes.reduce((a, q) => a + q.aporte, 0) - R.sigma) < 1e-6 * R.sigma,
          vendido: [...document.querySelectorAll('#mesa-tbody tr[data-inst]')].some(tr => /Vendido/.test(tr.textContent)),
          msg: /^Riesgo al \d\d\/\d\d: usamos US\$/.test(msg) && /VaR 95%/.test(msg) && (!(_mesaMep > 0) || /MEP sube 1%, los pesos ganan/.test(msg)),
          soloLee: getComputedStyle(document.getElementById('mesa-form')).display === 'none' && document.getElementById('mesa-capital').disabled,
        };
        // Si se repitiera: los seis episodios, y el peor en el mensaje.
        await esperar(() => Array.isArray(MESA_RES && MESA_RES.stress), 30000);
        const ST = MESA_RES.stress, peorEp = mesaPeorEpisodio(ST), msg2 = document.getElementById('mesa-mensaje').textContent;
        out.stress = Array.isArray(ST) && ST.length === MESA_EPISODIOS.length && document.querySelectorAll('#mesa-st-b tr').length === MESA_EPISODIOS.length
          && ST.every(e => e.filas.length + e.sinDato.length === MESA_RES.pos.filter(x => x.valorUsd != null).length && Math.abs(e.tot - e.filas.reduce((a, f) => a + f.d, 0)) < 1e-6)
          && ST.every(e => Array.isArray(e.curvas.BOP)) && (!peorEp || msg2.includes('Si se repitiera'));
        // Con la historia de tasas todas tienen todas las ruedas del archivo; la concentración,
        // por emisor: el Tesoro.
        out.tasas = !!(R && R.n >= 300 && !R.sinHist.length && R.aportes.every(a => a.fuera != null));
        out.conc = /Tesoro Nacional/.test((document.getElementById('mesa-conc') || {}).textContent || '') && document.querySelectorAll('#mesa-conc tbody tr').length >= 1;
        // La misma desde dólares.
        switchSection('usd'); switchUsdTab('usd-mesa');
        await esperar(() => (document.getElementById('umesa-mensaje') || {}).textContent === msg2, 15000);
        out.misma = document.getElementById('umesa-mensaje').textContent === msg2 && document.querySelectorAll('#umesa-tbody tr[data-inst]').length === 2;
        await esperar(() => document.querySelector('#umesa-cob-b tr[data-inst]'), 30000);
        out.cobCartera = MESA.pos.some(q => q.inst === cobPref().inst);
      }
    } finally {
      BRIEF_EQUIPO = antes;
      Object.assign(MESA, { ts: 0, pos: [] }); MESA_RES = null; MESA_RIESGO_CACHE = null; MESA_FIRMA.ars = MESA_FIRMA.usd = null;
      if (COB_PREF) { COB_PREF.inst = null; COB_PREF.elegida = false; }
    }
    // La cobertura en vivo, desde las dos secciones: cualquier bono contra cualquiera, de la
    // misma moneda o de la otra; los filtros de cobertores, el horizonte y la matriz.
    for (const [sec, p, ir] of [['ars', 'mesa', () => { switchSection('pesos'); switchTab('mesa'); }], ['usd', 'umesa', () => { switchSection('usd'); switchUsdTab('usd-mesa'); }]]) {
      ir();
      const hay = await esperar(() => document.querySelector('#' + p + '-cob-b tr[data-inst]'), 90000);
      if (!hay || !COB_U) { out[sec] = { sinDatos: true }; continue; }
      const mon = sec === 'ars' ? 'ARS' : 'USD', U = COB_U, G = { insts: U.insts.filter(q => q.mon === mon && COB_SOBERANOS.includes(q.fam)) };
      await cobSet(sec, 'cob', 'todos'); await cobSet(sec, 'h', 1); await cobSet(sec, 'fam', '');
      await cobSet(sec, 'inst', G.insts[Math.floor(G.insts.length / 2)].inst);
      const P = cobPref(), T = cobTabla(U, P.inst, +P.w, 1, 'todos'), Mt = COB_MAT[sec];
      let sim = 0, prod = 0;
      for (let i = 0; i < Mt.L.length; i++) for (let j = 0; j < Mt.L.length; j++) {
        const a = Mt.V[i][j], b = Mt.V[j][i];
        if (!a || a.diag) continue;
        sim = Math.max(sim, Math.abs(a.rho - b.rho)); prod = Math.max(prod, Math.abs(a.delta * b.delta - a.rho * a.rho));
      }
      out[sec] = Object.assign(out[sec] || {}, {
        cobFilas: document.querySelectorAll('#' + p + '-cob-b tr[data-inst]').length === T.filas.length && T.filas.length > 0,
        orden: T.filas.every((f, i) => !i || f.queda >= T.filas[i - 1].queda),
        cruzada: T.X.mon === mon && T.filas.some(f => f.B.X.mon !== mon) && T.filas.some(f => f.B.X.mon === mon),
        sinHoy: U.fin < hoyAR(),
        matriz: Mt.L.every(q => q.fam === T.X.fam) && Mt.L.length + Mt.fuera.length === U.insts.filter(q => q.fam === T.X.fam).length
          && Mt.L.every(q => q.dP.size >= +P.w) && document.querySelectorAll('#' + p + '-cob-m tbody tr').length === Mt.L.length && sim < 1e-12 && prod < 1e-9,
        resumen: document.getElementById(p + '-cob-res').textContent.includes(T.A.ticker) && !!document.getElementById(p + '-cob-copiar'),
      });
      // Los cobertores: de la misma moneda, sólo soberanos, de la misma familia.
      const filtra = async (k, ok) => { await cobSet(sec, 'cob', k); const t = cobTabla(U, P.inst, +P.w, 1, k), n = document.querySelectorAll('#' + p + '-cob-b tr[data-inst]').length; return t.filas.every(f => ok(f.B.X)) && n === t.filas.length; };
      out[sec].filtros = await filtra('moneda', Y => Y.mon === mon) && await filtra('soberanos', Y => COB_SOBERANOS.includes(Y.fam)) && await filtra('familia', Y => Y.fam === T.X.fam);
      await cobSet(sec, 'cob', 'todos');
      // A 5 ruedas: la variación entre una rueda y la de 5 antes.
      await cobSet(sec, 'h', 5);
      const T5 = cobTabla(U, P.inst, +P.w, 5, 'todos'), A5 = T5.A, f5 = [...A5.dP.keys()].pop(), i5 = U.cal.indexOf(f5);
      const a5 = A5.X.niv.get(U.cal[i5 - 5]), b5 = A5.X.niv.get(f5);
      out[sec].h5 = /en 5 ruedas/.test(document.getElementById(p + '-cob-h').textContent) && T5.filas.length > 0 && !!(a5 && b5)
        && Math.abs(A5.dP.get(f5) - A5.X.V * ((1 + A5.X.rep(CART_TS_NODOS.map(() => (b5.y - a5.y) * 100))) * (A5.X.dl ? cpValorEn(U.a3, f5) / cpValorEn(U.a3, U.cal[i5 - 5]) : 1) - 1)) < 1e-9 * Math.max(1, A5.X.V);
      await cobSet(sec, 'h', 1);
      const otro = G.insts.find(q => q.inst !== P.inst);
      await cobSet(sec, 'inst', otro.inst);
      out[sec].elegir = document.getElementById(p + '-cob-pos').value === otro.inst && !document.querySelector('#' + p + '-cob-b tr[data-inst="' + otro.inst + '"]');
      // La matriz: una familia, o los soberanos de la otra moneda sin cambiar la posición; si
      // mezcla monedas, en dólares.
      const fam = G.insts[0].fam, otra = mon === 'ARS' ? 'USD' : 'ARS';
      await cobSet(sec, 'fam', fam);
      const soloFam = COB_MAT[sec].L.every(q => q.fam === fam) && COB_MAT[sec].base === mon;
      await cobSet(sec, 'fam', otra);
      const nOtra = U.insts.filter(q => q.mon === otra && COB_SOBERANOS.includes(q.fam) && cobSerie(U, q, otra, 1).dP.size >= +cobPref().w).length;
      const laOtra = nOtra > 0 && COB_MAT[sec].L.length === nOtra && COB_MAT[sec].L.every(q => q.X.mon === otra) && COB_MAT[sec].base === otra
        && cobPref().inst === otro.inst && document.querySelectorAll('#' + p + '-cob-m tbody tr').length === nOtra;
      await cobSet(sec, 'fam', '');
      out[sec].familia = soloFam && laOtra && COB_MAT[sec].L.every(q => q.fam === otro.fam);
    }
    // La cobertura elegida es la misma desde las dos secciones.
    switchSection('pesos'); switchTab('mesa');
    await esperar(() => document.getElementById('mesa-cob-pos').value === cobPref().inst, 15000);
    out.mismaCob = document.getElementById('mesa-cob-pos').value === cobPref().inst && document.getElementById('umesa-cob-pos').value === cobPref().inst;
    out.carteraSinCob = !document.getElementById('cart-cob') && !document.getElementById('ucart-cob');
    return out;
  });
  check(rg.exacta && rg.formula, 'cobertura: delta = corr × σ posición / σ cobertor, y queda √(1 − corr²)', JSON.stringify(rg));
  check(rg.historia, 'cobertura: en la historia, una cobertura exacta deja cero y la de DV01 1 a 1 deja la mitad', JSON.stringify(rg));
  check(rg.deltas, 'historia de tasas: sin tasa propia se mueve la curva, y el día que vuelve se pone al día con lo que se movió su spread', JSON.stringify(rg));
  check(rg.saltos, 'historia de tasas: un precio suelto que salta y vuelve no cuenta; un salto que se queda, sí', JSON.stringify(rg));
  if (!rg.cierre) omitir('riesgo: Crédito $ con el último cierre', 'Supabase o el BCRA no respondieron ahora');
  else check(!rg.cierre.error && rg.cierre.con >= rg.cierre.vivos * 0.9 && rg.cierre.con >= 10 && rg.cierre.pago === true && rg.cierre.vencido === true && rg.cierre.hoy,
    'riesgo: un bono de Crédito $ sin precio en vivo va con su último cierre archivado, sin lo que pagó desde entonces, con la fecha y sin resultado de hoy', JSON.stringify(rg.cierre));
  check(rg.propio, 'riesgo: lo propio del crédito suma aparte por la parte de la ventana sin tasa propia, y escala el VaR', JSON.stringify(rg));
  check(rg.medir, 'riesgo: los aportes suman el riesgo de la cartera, el desvío de la ventana; sin historia queda afuera', JSON.stringify(rg));
  check(rg.control, 'riesgo: el control del VaR cuenta las ruedas que lo pasaron contra el año anterior, con su veredicto', JSON.stringify(rg));
  check(rg.nodos, 'riesgo: el stress mueve cada nodo con los bonos de ese plazo, interpola si no hay, pasa la TNA a TEA, y los Bopreales van con su curva', JSON.stringify(rg));
  check(rg.sinAcceso, 'riesgo: sin acceso se avisa y no se ve ninguna posición', JSON.stringify(rg));
  if (rg.sinPrecios) omitir('riesgo con una cartera de ejemplo', 'sin precios de Bonares o de CER');
  else {
    const a = rg.ars || {};
    check(a.filas && a.tiles && a.columnas && a.riesgo && a.vendido, 'riesgo: una fila por posición con ayer y hoy, ocho tarjetas, y los aportes suman el riesgo', JSON.stringify(a));
    check(rg.stress, 'riesgo: los seis episodios de 2025 con la cartera de hoy, los Bopreales con su curva, y el peor en el mensaje', JSON.stringify({ stress: rg.stress }));
    check(rg.tasas, 'riesgo: con la historia de tasas, todas las posiciones tienen todas las ruedas del archivo', JSON.stringify({ tasas: rg.tasas }));
    check(rg.conc, 'riesgo: la concentración por emisor, con el Tesoro', JSON.stringify({ conc: rg.conc }));
    check(a.msg, 'riesgo: el mensaje del día dice cuánto se usa, el VaR y qué pasa con el MEP', JSON.stringify(a));
    check(a.soloLee, 'riesgo: quien no es admin la ve sin poder cargar', JSON.stringify(a));
    check(rg.misma && rg.cobCartera, 'riesgo: la misma cartera desde pesos y dólares, y la cobertura abre en una posición de la cartera', JSON.stringify(rg));
  }
  for (const sec of ['ars', 'usd']) {
    const q = rg[sec] || {};
    if (q.sinDatos) { omitir('cobertura en ' + sec, 'sin historia de tasas'); continue; }
    check(q.cobFilas && q.orden && q.cruzada && q.sinHoy, `cobertura en ${sec}: una fila por cobertor, de las dos monedas, de menos a más riesgo, sin la rueda de hoy`, JSON.stringify(q));
    check(q.filtros && q.h5, `cobertura en ${sec}: los cobertores se filtran por moneda, soberanos y familia; a 5 ruedas, la variación contra 5 ruedas antes`, JSON.stringify(q));
    check(q.matriz && q.resumen, `cobertura en ${sec}: la matriz es simétrica y delta × delta inverso = corr²`, JSON.stringify(q));
    check(q.elegir && q.familia, `cobertura en ${sec}: elegir otra posición cambia la tabla; la matriz se filtra por familia y muestra los soberanos de la otra moneda en su moneda`, JSON.stringify(q));
  }
  check(rg.mismaCob && rg.carteraSinCob, 'la cobertura vive en Riesgo, la misma desde las dos secciones, y ya no en Cartera', JSON.stringify(rg));

  // Bonos en dólares sin precio en la Cartera de Pesos: se piden solos.
  const cartUsd = await page.evaluate(async () => {
    const usd = BON_BONDS.find(b => b.lastPrecioMEP > 0);
    if (!usd) return { sinPrecios: true };
    const previo = JSON.stringify(cartLeer());
    const guardado = { mep: usd.lastPrecioMEP, px: usd.lastPrecio };
    let pidio = 0;
    const real = usdRefreshPrices;
    usdRefreshPrices = async () => { pidio++; usd.lastPrecioMEP = guardado.mep; usd.lastPrecio = guardado.px; };
    try {
      switchSection('pesos'); switchTab('cartera');
      await new Promise(r => setTimeout(r, 500));
      cartNueva();
      cartActiva().pos = [{ inst: 'BON|' + usd.ticker, vn: 10000 }];
      usd.lastPrecioMEP = null; usd.lastPrecio = null;
      CART_USD_TS = 0;
      cartGuardar();
      await new Promise(r => setTimeout(r, 2500));
      const fila = (document.querySelector('#cart-tbody tr') || {}).textContent || '';
      return { pidio, conPrecio: !/Sin precio/.test(fila) && /US\$/.test(fila), fila: fila.replace(/\s+/g, ' ').slice(0, 80) };
    } finally {
      usdRefreshPrices = real; usd.lastPrecioMEP = guardado.mep; usd.lastPrecio = guardado.px;
      CART = JSON.parse(previo); cartGuardar();
    }
  });
  if (cartUsd.sinPrecios) omitir('dólares en la Cartera de Pesos', 'sin precios de Bonares');
  else check(cartUsd.pidio >= 1 && cartUsd.conPrecio, 'en la Cartera de Pesos, un bono en dólares sin precio se pide solo y aparece', JSON.stringify(cartUsd));

  // Mientras un refresco busca el cierre de un bono, la Cartera se queda con el
  // precio que tenía; y si nada cambió, no repinta.
  const cartEst = await page.evaluate(async () => {
    const tf = LECAPS.find(b => b.precio > 0 && b.vcto && parseDate(b.vcto) > TODAY);
    const usd = BON_BONDS.find(b => cartPrecioUsd(b) > 0);
    if (!tf || !usd) return { sinPrecios: true };
    const previo = JSON.stringify(cartLeer());
    const liq = bopFmtDate(G_LIQ || addHabiles(TODAY, 1));
    const out = {};
    const g = { tf: { ...tf }, usd: { mep: usd.lastPrecioMEP, px: usd.lastPrecio, ci: usd.lastPrecioCierre } };
    try {
      switchSection('pesos'); switchTab('cartera');
      await new Promise(r => setTimeout(r, 500));
      cartNueva();
      cartActiva().pos = [{ inst: 'TF|' + tf.ticker, vn: 1e6 }, { inst: 'BON|' + usd.ticker, vn: 1e4 }];
      cartGuardar();
      await new Promise(r => setTimeout(r, 1500));
      const antes = cartCalcular(cartActiva(), 'ARS', _cartMep || 1, liq).pos.map(x => x.precio);
      // Como en pesosSinPrecioHoy y usdRefreshPrices mientras buscan el cierre.
      const i = LECAPS.indexOf(tf);
      LECAPS[i] = { ...tf, precio: null, precioCierre: { buscando: true } };
      Object.assign(usd, { lastPrecio: null, lastPrecioMEP: null, lastPrecioCierre: { buscando: true } });
      const durante = cartCalcular(cartActiva(), 'ARS', _cartMep || 1, liq).pos.map(x => x.precio);
      out.estable = antes.every(v => v > 0) && antes.every((v, k) => v === durante[k]);
      // Sin precio de verdad (el cierre no apareció): ahí sí, sin precio.
      LECAPS[i] = { ...tf, precio: null, precioCierre: { sinPrecio: true } };
      out.sinPrecio = cartEvaluar({ inst: 'TF|' + tf.ticker, vn: 100 }, liq).error === 'Sin precio';
      LECAPS[i] = g.tf;
      Object.assign(usd, { lastPrecio: g.usd.px, lastPrecioMEP: g.usd.mep, lastPrecioCierre: g.usd.ci });
      // Si nada cambió, no repinta: el contenido de las tarjetas sigue siendo el mismo nodo.
      await cartRender('ars');
      const nodo = document.querySelector('#cart-tiles > div');
      await cartRender('ars'); await cartRender('ars');
      out.noRepinta = !!nodo && document.querySelector('#cart-tiles > div') === nodo;
      cartActiva().pos[0].vn = 2e6;
      await cartRender('ars');
      out.repintaSiCambia = document.querySelector('#cart-tiles > div') !== nodo;
    } finally {
      const i = LECAPS.findIndex(b => b.ticker === g.tf.ticker); if (i >= 0) LECAPS[i] = g.tf;
      Object.assign(usd, { lastPrecio: g.usd.px, lastPrecioMEP: g.usd.mep, lastPrecioCierre: g.usd.ci });
      CART = JSON.parse(previo); cartGuardar();
    }
    return out;
  });
  // Volver a la pestaña del navegador: Supabase repite SIGNED_IN con el mismo
  // usuario, y eso no tiene que recargar los datos ni borrar los precios.
  const foco = await page.evaluate(async () => {
    const real = authSetUser, previo = SUPA_USER;
    let cargas = 0;
    authSetUser = async u => { cargas++; SUPA_USER = u; };
    try {
      SUPA_USER = { id: 'u-prueba', email: 'x@x' };
      await authOnCambio('SIGNED_IN', { user: { id: 'u-prueba', email: 'x@x' } });
      const mismo = cargas;
      await authOnCambio('SIGNED_IN', { user: { id: 'otro', email: 'y@y' } });
      return { mismo, otro: cargas - mismo };
    } finally { authSetUser = real; SUPA_USER = previo; }
  });
  check(foco.mismo === 0 && foco.otro === 1, 'volver a la pestaña con el mismo usuario no recarga los datos; otro usuario sí', JSON.stringify(foco));

  // Nominales con separador de miles, y se leen igual.
  const vnFmt = await page.evaluate(async () => {
    const out = {};
    out.txt = cartVnTxt(1234567.5) === '1.234.567,5' && cartVnTxt(1000000) === '1.000.000';
    out.parse = cartParseVn('1.234.567,5') === 1234567.5 && cartParseVn('1000000') === 1e6 && isNaN(cartParseVn(''));
    const el = document.createElement('input'); document.body.appendChild(el);
    el.value = '1234567'; el.setSelectionRange(7, 7); cartVnTipear(el);
    const a = el.value, cur = el.selectionStart;
    el.value = '1.234.5678,256'; cartVnTipear(el);
    out.tipea = a === '1.234.567' && cur === 9 && el.value === '12.345.678,25';
    el.remove();
    const tf = LECAPS.find(b => b.precio > 0 && b.vcto && b.vcto > hoyAR());
    if (!tf) return out;
    const previo = JSON.stringify(cartLeer());
    try {
      switchSection('pesos'); switchTab('cartera');
      await new Promise(r => setTimeout(r, 500));
      cartNueva(); cartActiva().pos = [{ inst: 'TF|' + tf.ticker, vn: 2500000 }]; cartGuardar();
      // La tabla puede tardar en armarse en una máquina lenta: se espera hasta
      // 5 segundos, y si no aparece es una falla, no un corte de todo el smoke.
      let inp = null;
      for (let i = 0; i < 25 && !inp; i++) { await new Promise(r => setTimeout(r, 200)); inp = document.querySelector('#cart-tbody input'); }
      out.tabla = !!inp && inp.value === '2.500.000';
      if (inp) { inp.value = '3.000.000'; inp.dispatchEvent(new Event('change')); }
      out.guarda = !!inp && cartActiva().pos[0].vn === 3000000;
    } finally { CART = JSON.parse(previo); cartGuardar(); }
    return out;
  });
  check(vnFmt.txt && vnFmt.parse && vnFmt.tipea, 'los nominales llevan punto de miles y coma decimal, también mientras se escriben', JSON.stringify(vnFmt));
  if (vnFmt.tabla != null) check(vnFmt.tabla && vnFmt.guarda, 'la tabla muestra los nominales con separador y los guarda bien', JSON.stringify(vnFmt));

  if (cartEst.sinPrecios) omitir('precios estables en la Cartera', 'sin precios de tasa fija o de Bonares');
  else {
    check(cartEst.estable && cartEst.sinPrecio, 'mientras se busca el cierre, la Cartera se queda con el último precio; sin cierre, sin precio', JSON.stringify(cartEst));
    check(cartEst.noRepinta && cartEst.repintaSiCambia, 'la Cartera no se repinta si nada cambió, y sí cuando cambia', JSON.stringify(cartEst));
  }

  // Serie histórica del BE de inflación, reconstruida rueda por rueda. Lo que hay
  // que cuidar es no usar CER que ese día no estaba publicado.
  console.log('\nSerie histórica del BE de inflación');
  const serieBE = await page.evaluate(async () => {
    const out = {};
    // El horizonte del CER: hasta el 15 del mes siguiente si la rueda es del 15
    // en adelante, y hasta el 15 del propio mes si es antes.
    out.horizontes = ['2026-09-17', '2026-09-05', '2026-03-31', '2026-03-01']
      .map(f => beHorizonteCer(f));
    // Y en ninguna fecha pasada se usa un CER posterior a su horizonte.
    out.sinFuturo = ['2026-01-20', '2026-05-06', '2026-08-31'].every(f => {
      const c = beCerConocidoAl(f);
      return c && c.fecha <= beHorizonteCer(f);
    });
    // Hoy no hay que adivinar: el horizonte llega a lo que ya publicó el BCRA.
    out.hoyLlega = beHorizonteCer(hoyAR()) >= CER_INDEX[CER_INDEX.length - 1].fecha;
    const guardado = [...(BE_BONOS || [])];
    const liq = G_LIQ || addHabiles(TODAY, 1);
    // Dos CER cero cupón con LECAP de su plazo. Con menos de tres meses por
    // delante el fixing puede haber pasado ya y no hay número con el que comparar.
    const cands = CER_BONDS.filter(b => b.tipo !== 'cupon' && b.vcto && b.precio > 0 && b.emision &&
      diasACT(liq, parseDate(b.vcto)) > 90 && beFindTF(b.vcto))
      .sort((a, b) => a.vcto.localeCompare(b.vcto)).map(b => b.ticker).slice(0, 2);
    if (!cands.length) return { ...out, sinBonos: true };
    BE_BONOS = cands;
    const hasta = fmtDate(TODAY);
    const d = parseDate(hasta); d.setMonth(d.getMonth() - 4);
    let serie = null, error = null;
    try { serie = await seriesTraerBEInfla(fmtDate(d), hasta); } catch (e) { error = e.message; }
    BE_BONOS = guardado; beSaveLs();
    if (!serie) return { ...out, error };
    const ipc = serie.porBono.get('IPC publicado');
    // Las líneas van por vencimiento, no por el orden en que se eligieron, y la
    // referencia al final. Se eligen al revés a propósito.
    BE_BONOS = [...cands].reverse();
    let inv = null;
    try { inv = await seriesTraerBEInfla(fmtDate(d), hasta); } catch (e) {}
    BE_BONOS = guardado; beSaveLs();
    out.orden = inv ? inv.orden.map(t => {
      const b = CER_BONDS.find(x => x.ticker === t);
      return b ? b.vcto : 'zzz';
    }) : null;
    const ult = t => { const m = serie.porBono.get(t); if (!m) return null;
      const k = [...m.keys()].sort(); return m.get(k[k.length - 1]); };
    // El último punto de cada bono contra la tabla de hoy: el precio de la rueda
    // archivada no es el de la pantalla, así que se compara con tolerancia.
    out.contraPanel = cands.map(t => {
      const p = beCalcular(t);
      return { t, serie: ult(t), panel: p && p.inflaBE };
    });
    // El IPC publicado tiene que coincidir con el último mes que el sendero marca
    // como publicado, que se detecta por otro camino.
    // Una rueda pasada sigue la convención del 15: del día en que sale el IPC
    // al 15, y mientras no haya rueda nueva (un fin de semana), la última de la
    // serie muestra todavía el IPC del mes anterior. Sólo la de hoy tiene que
    // coincidir con el último publicado.
    const pubs = [...PROJ_INFLACION].filter(r => r.tipo === 'publicado').map(r => r.infla);
    const pub = pubs.length ? { infla: pubs[pubs.length - 1] } : null;
    const mIpc = serie.porBono.get('IPC publicado');
    const ultF = mIpc ? [...mIpc.keys()].sort().pop() : null;
    out.ipc = { serie: ult('IPC publicado'), sendero: pub && pub.infla, anterior: pubs.length > 1 ? pubs[pubs.length - 2] : null,
                deHoy: !!ultF && ultF >= hoyAR() };
    out.series = [...serie.porBono.keys()];
    out.ruedas = serie.fechas.length;
    out.conIpc = !!ipc;
    out.nota = serie.nota;
    return out;
  });
  check(serieBE.horizontes[0] === '2026-10-15' && serieBE.horizontes[1] === '2026-09-15'
        && serieBE.horizontes[2] === '2026-04-15' && serieBE.horizontes[3] === '2026-03-15',
        'el horizonte del CER de cada rueda sigue la convención del 15',
        (serieBE.horizontes || []).join(' · '));
  check(serieBE.sinFuturo, 'ninguna rueda pasada usa un CER que todavía no estaba publicado');
  check(serieBE.hoyLlega, 'la rueda de hoy usa todo el CER publicado, aunque el IPC haya salido antes del 15');
  if (serieBE.sinBonos) omitir('la serie del BE de inflación', 'ningún CER cero cupón con LECAP de su plazo');
  else if (serieBE.error) omitir('la serie del BE de inflación', serieBE.error);
  else {
    check(serieBE.ruedas > 20 && serieBE.conIpc && /CER publicado/.test(serieBE.nota || ''),
          'la serie trae varias ruedas y el IPC publicado al lado',
          `${serieBE.ruedas} ruedas · ${serieBE.series.join(', ')}`);
    // La tabla usa el precio de pantalla y la serie el de la rueda archivada, así
    // que se comparan con tolerancia. Alcanza con que un bono se pueda comparar:
    // el otro puede no tener número hoy (sin LECAP del plazo, fixing pasado).
    const comparables = serieBE.contraPanel.filter(x => x.serie > 0 && x.panel > 0);
    const fmt = x => `${x.t} serie ${x.serie.toFixed(2)}% vs tabla ${x.panel.toFixed(2)}%`;
    if (!comparables.length) omitir('la serie contra la tabla', 'ningún bono con número en las dos');
    else check(comparables.every(x => x.serie > 0.3 && x.serie < 6 && Math.abs(x.serie - x.panel) < 0.5),
               'el último punto de la serie coincide con la tabla del Resumen',
               comparables.map(fmt).join(' · '));
    const cercaIpc = v => v != null && Math.abs(serieBE.ipc.serie - v) < 0.06;
    check(serieBE.ipc.sendero == null || cercaIpc(serieBE.ipc.sendero) || (!serieBE.ipc.deHoy && cercaIpc(serieBE.ipc.anterior)),
          'el IPC publicado de la serie es el último mes publicado (o el anterior, si la última rueda no es la de hoy)',
          `serie ${serieBE.ipc.serie} · sendero ${serieBE.ipc.sendero} · anterior ${serieBE.ipc.anterior} · rueda de hoy ${serieBE.ipc.deHoy}`);
    check(serieBE.orden && serieBE.orden.length > 1
          && serieBE.orden.every((v, i) => i === 0 || serieBE.orden[i - 1] <= v),
          'las líneas van por vencimiento aunque los bonos se elijan al revés',
          (serieBE.orden || []).join(' → '));
  }

  // Serie histórica de la TAMAR real, con el mismo núcleo que la tabla.
  console.log('\nSerie histórica de la TAMAR real');
  const serieTR = await page.evaluate(async () => {
    const out = {};
    const liq = G_LIQ || addHabiles(TODAY, 1);
    // La ventana de TAMAR sin corte tiene que dar lo mismo que la solapa TAMAR.
    // El bono es el que menos amplifica el precio, (devengados + a proyectar) /
    // a proyectar: con el primero que venciera, cerca del fixing, medio punto de
    // precio en la rueda movía la tabla cinco puntos y la comparación de abajo
    // contra el precio archivado fallaba según la hora. Sin duales: su precio
    // tiene la otra pata.
    const amplifica = b => { const v = betrVentanaTamar(b, null); return v && v.P > 0 ? (v.T + v.P) / v.P : Infinity; };
    const bono = TAMAR_BONDS.filter(b => b.vcto && b.emision && b.precio > 0 &&
      diasACT(liq, parseDate(b.vcto)) > 60 && tamarEnrich(b)._debug &&
      !CER_BONDS.some(c => c.ticker === b.ticker) && !DLK_BONDS.some(c => c.ticker === b.ticker))
      .sort((x, y) => amplifica(x) - amplifica(y))[0];
    if (!bono) return { sinBono: true };
    const d = tamarEnrich(bono)._debug;
    const v = betrVentanaTamar(bono, null);
    out.ventana = { ticker: bono.ticker, igualP: v.P === d.DIAS_TAMAR_PROYECTAR,
      igualT: v.T === d.DIAS_TAMAR_TRANSCURRIDOS,
      igualTem: Math.abs(v.tem * 100 - d.TAMAR_MARGEN_DIAS_TRANSCURRIDOS) < 1e-9,
      P: v.P, T: v.T };
    // Con un corte hacia atrás, queda menos devengado y más por proyectar.
    const atras = fmtDate(new Date(TODAY.getTime() - 60 * 86400000));
    const c = betrVentanaTamar(bono, atras);
    out.corte = c ? { P: c.P, T: c.T, ult: c.ult.fecha, respeta: c.ult.fecha <= atras,
      masProy: c.P > v.P, menosTransc: c.T < v.T } : null;
    // La serie, con un CER elegido para ese bono.
    const cerCand = CER_BONDS.filter(b => b.tipo !== 'cupon' && b.vcto && b.precio > 0 && b.emision &&
      diasACT(liq, parseDate(b.vcto)) > 60).sort((a, b) =>
        Math.abs(diasACT(parseDate(bono.vcto), parseDate(a.vcto))) - Math.abs(diasACT(parseDate(bono.vcto), parseDate(b.vcto))));
    if (!cerCand.length) return { ...out, sinCer: true };
    const guardado = JSON.parse(JSON.stringify(BETR_CER || {}));
    BETR_CER = { [bono.ticker]: [cerCand[0].ticker] };
    const hasta = fmtDate(TODAY);
    const dd = parseDate(hasta); dd.setMonth(dd.getMonth() - 4);
    let serie = null, error = null;
    try { serie = await seriesTraerTamarReal(fmtDate(dd), hasta); } catch (e) { error = e.message; }
    const panel = betrDe(bono.ticker, [cerCand[0].ticker]);
    BETR_CER = guardado; betrSaveLs();
    if (!serie) return { ...out, error };
    const m = serie.porBono.get(bono.ticker);
    const k = m ? [...m.keys()].sort() : [];
    out.serie = { ruedas: serie.fechas.length, series: [...serie.porBono.keys()],
      conObservada: serie.porBono.has('TAMAR real observada'), nota: serie.nota,
      ultimo: k.length ? m.get(k[k.length - 1]) : null,
      panel: panel && !panel.error ? panel.tnaAprox * 100 : null,
      finitos: k.every(f => isFinite(m.get(f))) };
    return out;
  });
  if (serieTR.sinBono) omitir('la serie de la TAMAR real', 'ningún bono TAMAR con datos');
  else {
    check(serieTR.ventana.igualP && serieTR.ventana.igualT && serieTR.ventana.igualTem,
          'la ventana de TAMAR sin corte da lo mismo que la solapa TAMAR',
          `${serieTR.ventana.ticker}: ${serieTR.ventana.T} devengados · ${serieTR.ventana.P} a proyectar`);
    check(serieTR.corte && serieTR.corte.respeta && serieTR.corte.masProy && serieTR.corte.menosTransc,
          'cortada a una fecha pasada, no usa TAMAR posterior y queda más por proyectar',
          serieTR.corte ? `hasta ${serieTR.corte.ult}: ${serieTR.corte.T} y ${serieTR.corte.P}` : '—');
    if (serieTR.sinCer) omitir('la serie de la TAMAR real', 'ningún CER con plazo para comparar');
    else if (serieTR.error) omitir('la serie de la TAMAR real', serieTR.error);
    else {
      check(serieTR.serie.ruedas > 20 && serieTR.serie.finitos && serieTR.serie.conObservada
            && /sin corrección/.test(serieTR.serie.nota || ''),
            'la serie trae varias ruedas, la TAMAR real observada y avisa por el margen',
            `${serieTR.serie.ruedas} ruedas · ${serieTR.serie.series.join(', ')}`);
      // El despeje amplifica el precio por (devengados + a proyectar) / a proyectar,
      // así que contra la tabla se compara con tolerancia ancha: la serie usa el
      // precio de la rueda archivada y la tabla el de pantalla.
      check(serieTR.serie.panel == null ||
            Math.abs(serieTR.serie.ultimo - serieTR.serie.panel) < 1.5,
            'el último punto de la serie acompaña a la tabla del Resumen',
            `serie ${serieTR.serie.ultimo.toFixed(2)}% vs tabla ${serieTR.serie.panel && serieTR.serie.panel.toFixed(2)}%`);
    }
  }

  // Paginado: sin él, un rango largo se cortaba en las primeras 1000 filas.
  const pagSeries = await page.evaluate(async () => {
    const hasta = fmtDate(TODAY);
    const d = parseDate(hasta); d.setMonth(d.getMonth() - 8);
    const s = await seriesTraerSector('CER', fmtDate(d), hasta);
    let filas = 0; for (const m of s.porBono.values()) filas += m.size;
    return { fechas: s.fechas.length, bonos: s.porBono.size, filas };
  });
  check(pagSeries.filas > 1000 && pagSeries.fechas > 100,
        'un rango largo trae todas las ruedas y no las primeras mil filas',
        `${pagSeries.fechas} ruedas · ${pagSeries.bonos} bonos · ${pagSeries.filas} puntos`);

  // Los dos selectores del Resumen son chips ordenados por vencimiento, y los
  // bonos vencidos no se ofrecen.
  console.log('\nResumen: chips para elegir bonos');
  const chips = await page.evaluate(() => {
    const liq = G_LIQ || addHabiles(TODAY, 1);
    const vencidos = lista => lista.filter(b => b.vcto && diasACT(liq, parseDate(b.vcto)) <= 0).map(b => b.ticker);
    beRenderChips(); beTamarRenderChips();
    const leer = id => [...document.querySelectorAll('#' + id + ' button')].map(b => b.textContent.trim());
    const cer = leer('be-chips'), tamar = leer('be-tamar-chips');
    const ordenado = (ch, lista) => {
      const v = ch.map(t => (lista.find(b => b.ticker === t) || {}).vcto || '');
      return v.length > 1 && v.every((x, i) => i === 0 || v[i - 1] <= x);
    };
    // Un clic agrega y otro saca.
    const antes = [...BE_BONOS];
    const tk = cer[0];
    beToggleBono(tk); const alta = BE_BONOS.includes(tk);
    beToggleBono(tk); const baja = !BE_BONOS.includes(tk);
    BE_BONOS = antes; beSaveLs(); beRecalc();
    return { cer, tamar, ordenCer: ordenado(cer, CER_BONDS), ordenTamar: ordenado(tamar, TAMAR_BONDS),
      vencidosOfrecidos: [...vencidos(CER_BONDS).filter(t => cer.includes(t)),
                          ...vencidos(TAMAR_BONDS).filter(t => tamar.includes(t))],
      nVencidos: vencidos(CER_BONDS).length + vencidos(TAMAR_BONDS).length,
      alta, baja, modalViejo: !!document.getElementById('be-modal') };
  });
  check(chips.cer.length > 0 && chips.ordenCer && chips.tamar.length > 0 && chips.ordenTamar,
        'los chips de CER y de TAMAR van ordenados por vencimiento',
        `${chips.cer.length} CER · ${chips.tamar.length} TAMAR`);
  if (!chips.nVencidos) omitir('los vencidos no se ofrecen', 'no hay bonos vencidos cargados');
  else check(!chips.vencidosOfrecidos.length, 'ningún bono vencido aparece como opción',
             `${chips.nVencidos} vencidos, ninguno ofrecido`);
  check(chips.alta && chips.baja, 'un clic en el chip agrega y otro saca');
  check(!chips.modalViejo, 'el modal viejo de BE · Inflación ya no existe');

  // BE · Inflación contra el REM: el breakeven solo no dice si el mercado pide
  // más o menos inflación que los analistas.
  console.log('\nBE · Inflación contra el REM');
  const beRem = await page.evaluate(() => {
    const out = {};
    // Con un REM inventado de 2% por mes, el promedio tiene que dar 2%, y si el
    // REM no cubre los meses pedidos no se compara.
    const guardado = REM_DATA;
    REM_DATA = { relevamiento: '2026-08-31', anclas: {},
      ipc: [{ mes: '2026-09', v: 2 }, { mes: '2026-10', v: 2 }, { mes: '2026-11', v: 2 }] };
    const tres = betrRemMensual('2026-09', '2026-11');
    out.promedio = tres && tres.mensual;
    out.meses = tres && tres.meses;
    out.fuera = betrRemMensual('2026-09', '2027-06');
    REM_DATA = guardado;
    // Y con el REM real, sobre los bonos CER que tengan LECAP de su plazo.
    const liq = G_LIQ || addHabiles(TODAY, 1);
    const candidatos = CER_BONDS.filter(b => b.tipo !== 'cupon' && b.vcto && b.precio > 0 &&
      diasACT(liq, parseDate(b.vcto)) > 0).map(b => b.ticker);
    const guardadoBonos = BE_BONOS;
    BE_BONOS = candidatos.slice(0, 4);
    beRecalc();
    out.filas = [...document.querySelectorAll('#be-tbody tr')].length;
    out.cuentas = BE_BONOS.map(t => beCalcular(t)).filter(x => x && !x.error && x.rem)
      .map(x => ({ ok: Math.abs(x.difRem - (x.inflaBE - x.rem.mensual)) < 1e-9,
                   cubre: !!(x.ventana && x.ventana.meses.length
                     && x.ventana.meses.reduce((t, m) => t + m.dias, 0) === x.diasRestantes) }));
    BE_BONOS = guardadoBonos;
    beRecalc();
    // La primera tabla de la columna es la de BE · Inflación.
    const thead = document.querySelector('#be-col1 table thead');
    out.encabezado = thead ? thead.textContent.replace(/\s+/g, ' ').trim() : '';
    // El color de la diferencia: ámbar arriba del REM, azul abajo, gris cuando
    // es chica, y sin REM no hay número.
    const rem = { mensual: 1.8, meses: 3, desde: '2026-09', hasta: '2026-11', conAncla: false, relevamiento: '2026-08-31' };
    const color = t => (t.match(/color:(var\(--[a-z0-9]+\))/) || [])[1];
    out.colores = {
      arriba: color(beCeldaRem({ difRef: 0.2, inflaBE: 2, ref: { ...rem, fuente: 'rem' } })),
      abajo: color(beCeldaRem({ difRef: -0.2, inflaBE: 1.6, ref: { ...rem, fuente: 'rem' } })),
      chica: color(beCeldaRem({ difRef: 0.01, inflaBE: 1.81, ref: { ...rem, fuente: 'rem' } })),
      sinRem: beCeldaRem({ difRef: null }).includes('—'),
    };
    return out;
  });
  check(Math.abs(beRem.promedio - 2) < 1e-9 && beRem.meses === 3 && beRem.fuera === null,
        'el promedio del REM son los meses del período, y sin cobertura no se compara',
        `${beRem.promedio} en ${beRem.meses} meses`);
  check(/vs REM/i.test(beRem.encabezado || ''), 'la tabla BE trae la columna contra el REM', beRem.encabezado);
  check(beRem.colores.arriba === 'var(--warn)' && beRem.colores.abajo === 'var(--info)'
        && beRem.colores.chica === 'var(--text3)' && beRem.colores.sinRem,
        'el color de la diferencia separa arriba, abajo y diferencia chica',
        `+0,20 ${beRem.colores.arriba} · −0,20 ${beRem.colores.abajo} · +0,01 ${beRem.colores.chica}`);
  if (!beRem.cuentas.length) omitir('la diferencia contra el REM', 'ningún bono CER con LECAP de su plazo y REM que cubra');
  else check(beRem.cuentas.every(c => c.ok && c.cubre),
             'la diferencia es el breakeven menos el REM de la misma ventana',
             `${beRem.cuentas.length} bono(s)`);

  // El precio al lado de la tasa, en el globo de cada gráfico de tasa. Mostrarlo
  // es fácil; lo que hay que sostener es que salga de la misma fila que la tasa
  // —un precio de otra rueda junto a la tasa de hoy no se nota mirando— y que
  // lleve el símbolo de su moneda: los sectores USD guardan el precio MEP.
  console.log('\nPrecio junto a la tasa');
  const pxFmt = await page.evaluate(() => ({
    chico: fmtPrecio(72.35),
    medio: fmtPrecio(980.25),
    centavos: fmtPrecio(0.0958, 'US$'),
    grande: fmtPrecio(132480.17),
    vacio: fmtPrecio(null),
    usd: fmtPrecio(72.35, 'US$'),
    tip: curvasPxTip({ precio: 980.25 }, '$'),
    tipUsd: curvasPxTip({ precio: 72.35 }, 'US$'),
    tipSin: curvasPxTip({}, '$'),
  }));
  check(pxFmt.chico === '$72,35' && pxFmt.medio === '$980,25' && pxFmt.grande === '$132.480'
        && pxFmt.vacio === '—' && pxFmt.usd === 'US$72,35' && pxFmt.centavos === 'US$0,0958',
        'el precio se escribe como en las tablas, con más decimales abajo de un peso',
        JSON.stringify(pxFmt));
  check(/\$980,25$/.test(pxFmt.tip) && /US\$72,35$/.test(pxFmt.tipUsd) && pxFmt.tipSin === '',
        'las curvas lo agregan con el símbolo de su moneda, y un punto sin precio no agrega nada',
        JSON.stringify([pxFmt.tip, pxFmt.tipUsd, pxFmt.tipSin]));

  const pxScatter = await page.evaluate(() => {
    switchSection('pesos'); switchTab('cer');
    cerRenderTabChart();
    if (!cerTabChart) return { sinChart: true };
    const lab = cerTabChart.options.plugins.tooltip.callbacks.label;
    const con = lab({ raw: { x: 512, y: 9.84, precio: 1284.5 } });
    const sin = lab({ raw: { x: 512, y: 9.84, precio: null } });
    // El punto tiene que traer el precio de SU bono, no el de otro.
    const pts = cerTabChart.data.datasets[1].data;
    const p = pts[0] || {};
    const bono = CER_BONDS.find(b => b.ticker === p.ticker);
    return { con, sin, n: pts.length, ticker: p.ticker,
             precio: p.precio, delBono: bono ? bono.precio : null };
  });
  if (pxScatter.sinChart) omitir('el globo de los scatter de tasa', 'sin índice CER: no se dibujó la curva');
  else {
    check(Array.isArray(pxScatter.con) && pxScatter.con.length === 2 && /^Precio \$1\.285$/.test(pxScatter.con[1]),
          'el globo de la curva CER suma una línea con el precio', JSON.stringify(pxScatter.con));
    check(Array.isArray(pxScatter.sin) && pxScatter.sin.length === 1,
          'sin precio queda sólo la tasa: la caución y los sintéticos no tienen precio',
          JSON.stringify(pxScatter.sin));
    check(pxScatter.precio != null && pxScatter.precio === pxScatter.delBono,
          'el punto lleva el precio de ese bono',
          `${pxScatter.ticker}: ${pxScatter.precio} vs ${pxScatter.delBono}`);
  }

  const pxUsd = await page.evaluate(() => {
    switchSection('usd'); switchUsdTab('usd-bonares');
    usdFamChartRender(USD_FAM.bon);
    const out = { moneda: usdCurrency, simbolo: usdSimbolo() };
    const ch = USD_FAM.bon.chart;
    if (ch && ch.data.datasets[0].data.length) {
      const p = ch.data.datasets[0].data[0];
      const b = BON_BONDS.find(x => x.ticker === p.ticker);
      out.fam = ch.options.plugins.tooltip.callbacks.label({ datasetIndex: 0, dataIndex: 0 });
      out.famPrecio = p.precio;
      out.famDelBono = b ? (b.lastPrecioDisplay ?? b.lastPrecio) : null;
    }
    // Resumen: el globo es HTML propio, así que se lee el nodo que escribe. El
    // gráfico dibuja los bonos que el usuario haya elegido; si no eligió
    // ninguno se le prestan tres y se le devuelve la selección.
    switchUsdTab('usd-resumen');
    const elegidos = [...usdResState.chartBonds];
    if (!BON_BONDS.length) bonLoad();
    if (!elegidos.length) usdResState.chartBonds = BON_BONDS.slice(0, 3).map(b => b.ticker);
    usdResChartRenderIndep();
    if (usdResChart) {
      const ds = usdResChart.data.datasets.findIndex(d => d.showLine === false);
      if (ds >= 0 && usdResChart.data.datasets[ds].data.length) {
        usdResChart.options.plugins.tooltip.external({
          chart: usdResChart,
          tooltip: { opacity: 1, caretX: 0, caretY: 0,
                     dataPoints: [{ datasetIndex: ds, dataIndex: 0, raw: usdResChart.data.datasets[ds].data[0] }] },
        });
        const el = document.getElementById('ures-chart-tooltip');
        out.res = el ? el.textContent : '';
      }
    }
    usdResState.chartBonds = elegidos;
    usdResChartRenderIndep();
    return out;
  });
  if (pxUsd.famDelBono == null) omitir('el globo de los Bonares', 'sin precios en vivo');
  else {
    // Sin precio de hoy el globo agrega "(cierre dd/mm)": es el precio igual.
    check(/TIR .*% · MD .*· (US\$|\$)[\d.,]+( \(cierre (\d{2}\/\d{2}|ant\.)\))?$/.test(pxUsd.fam || ''),
          'el globo de los Bonares cierra con el precio', pxUsd.fam);
    check(pxUsd.famPrecio === pxUsd.famDelBono,
          'y es el precio que muestra la tabla, en la moneda del selector',
          `${pxUsd.famPrecio} vs ${pxUsd.famDelBono} (${pxUsd.moneda})`);
  }
  if (!pxUsd.res) omitir('el globo del Resumen USD', 'sin precios en vivo');
  else check(/MD .*TIR .*% · (US\$|\$)[\d.,]+( \(cierre (\d{2}\/\d{2}|ant\.)\))?$/.test(pxUsd.res),
             'el globo del Resumen USD cierra con el precio', pxUsd.res);

  // En Series el precio no sale del bono en memoria sino del snapshot de esa
  // rueda: es el único lugar donde la tasa y el precio podrían terminar siendo
  // de días distintos.
  for (const [sec, tab, ir, sector, simb] of [
    ['ars', 'series-ars', 'switchTab', 'CER', '$'],
    ['usd', 'usd-series', 'switchUsdTab', 'BON', 'US$'],
  ]) {
    const r = await page.evaluate(async ([s, t, fn, sector, simb]) => {
      if (fn === 'switchTab') { switchSection('pesos'); switchTab(t); }
      else { switchSection('usd'); switchUsdTab(t); }
      seriesSetSector(s, sector);
      await new Promise(r => setTimeout(r, 4000));
      const st = seriesEstado[s];
      if (!st.chart || !st.cache.precios || !st.cache.precios.size) return { sinDatos: true };
      const tk = [...st.cache.precios.keys()][0];
      const serie = st.cache.precios.get(tk);
      const idx = st.cache.fechas.findIndex(f => serie.has(f));
      if (idx < 0) return { sinDatos: true };
      const lab = st.chart.options.plugins.tooltip.callbacks.label;
      const out = lab({ parsed: { y: 12.34 }, raw: 12.34, dataset: { label: tk }, dataIndex: idx });
      // Una serie sin precio guardado no puede inventar uno.
      const vacio = lab({ parsed: { y: 12.34 }, raw: 12.34, dataset: { label: '__no_existe__' }, dataIndex: idx });
      const fecha = st.cache.fechas[idx];
      return { tk, fecha, out, vacio, esperado: `Precio ${fmtPrecio(serie.get(fecha), simb)}` };
    }, [sec, tab, ir, sector, simb]);
    if (r.sinDatos) { omitir(`${sec}: el globo de la serie trae el precio`, 'sin ruedas con precio guardado'); continue; }
    check(Array.isArray(r.out) && r.out.length === 2 && r.out[1] === r.esperado,
          `${sec}: el globo de la serie trae el precio de esa rueda`,
          `${r.tk} ${r.fecha} → ${JSON.stringify(r.out)}`);
    check(typeof r.vacio === 'string',
          `${sec}: una serie sin precio guardado muestra sólo la tasa`, JSON.stringify(r.vacio));
  }

  // La barra de solapas, agrupada: Resumen, Análisis, Calculadoras, Gráficos,
  // Fondos, Proyecciones, Riesgo y Comentario. Proyecciones y Calendario, también
  // en ONs y en Crédito $.
  console.log('\nBarra de solapas agrupada');
  const nav = await page.evaluate(async () => {
    const out = {};
    const nombre = el => el.textContent.replace(/\s+/g, ' ').replace(/ ·.*$/, '').replace(/▾/, '').trim();
    const tope = id => [...document.querySelectorAll(`#${id} > .nav-tab, #${id} > .nav-grupo > .nav-grupo-btn`)].map(nombre);
    out.pesos = tope('nav-pesos').join('|');
    out.usd = tope('nav-usd').join('|');
    out.ons = tope('nav-ons').join('|');
    out.menus = [...document.querySelectorAll('.nav-grupo')].map(g => g.closest('nav').id + ':' + nombre(g.querySelector('.nav-grupo-btn')) + '='
      + [...g.querySelectorAll('.nav-menu .nav-tab[id]')].map(b => b.id.replace('nav-', '')).join(','));
    switchSection('pesos'); switchTab('breakeven');
    const g = document.getElementById('nav-retornos').closest('.nav-grupo'), btn = g.querySelector('.nav-grupo-btn');
    navMenuCerrar(); NAV_MENU_TS = 0;
    btn.click();
    const menu = g.querySelector('.nav-menu'), r = menu.getBoundingClientRect();
    out.abre = g.classList.contains('abierto') && getComputedStyle(menu).position === 'fixed' && r.height > 0 && r.left >= 0 && r.right <= innerWidth;
    document.getElementById('nav-retornos').click();
    await new Promise(res => setTimeout(res, 300));
    out.navega = currentTab === 'retornos' && !g.classList.contains('abierto') && btn.classList.contains('active') && /Retornos/i.test(btn.textContent);
    btn.click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    out.escape = !g.classList.contains('abierto');
    NAV_MENU_TS = 0; btn.click(); document.body.click();
    out.afuera = !g.classList.contains('abierto');
    switchTab('lecap');
    const gCalc = document.getElementById('nav-lecap').closest('.nav-grupo').querySelector('.nav-grupo-btn');
    out.cambia = !btn.classList.contains('active') && !/Retornos/i.test(btn.textContent) && gCalc.classList.contains('active');
    switchSection('usd'); switchUsdTab('usd-curvas');
    const gUsd = document.getElementById('nav-usd-curvas').closest('.nav-grupo').querySelector('.nav-grupo-btn');
    out.usdActivo = gUsd.classList.contains('active') && /Curvas/i.test(gUsd.textContent);
    switchSection('pesos'); switchTab('breakeven');
    // Escenarios (el mapa de qué paga más) compara bonos en pesos: va sólo en Análisis de pesos.
    out.escPesos = !!document.querySelector('#nav-pesos .nav-menu #nav-escenarios') && !document.querySelector('#nav-usd [onclick*="escenarios"]');
    out.valorPesos = !!document.querySelector('#nav-pesos .nav-menu #nav-valor') && !document.querySelector('#nav-usd [onclick*="valor"]');
    return out;
  });
  check(nav.pesos === 'Resumen|Análisis|Calculadoras|Gráficos|Fondos|Proyecciones|Riesgo|Comentario|Calendario'
        && nav.usd === nav.pesos.replace('Resumen|', 'Resumen|Monitor NY|') && nav.ons === 'Calculadoras|Operaciones|Licitaciones|Equivalencias|Fondos|Proyecciones|Herramientas|Calendario',
        'la barra va agrupada: Resumen, Análisis, Calculadoras, Gráficos, Fondos, Proyecciones, Riesgo y Comentario (en dólares, también el Monitor NY)', `${nav.pesos} · ${nav.usd} · ${nav.ons}`);
  check(nav.menus.join(' ') === ['nav-pesos:Análisis=forwards,valor,retornos,cartera,dual,escenarios,licitaciones,futuros,liquidez', 'nav-pesos:Calculadoras=lecap,cer,tamar,dlk,sintetico,sintusd,run,pxcierre,descuento,fx',
        'nav-pesos:Gráficos=curvas-ars,series-ars', 'nav-pesos:Calendario=calendario,feriados',
        'nav-usd:Análisis=usd-forwards,usd-retornos,usd-cartera,usd-spreadleg,usd-licitaciones,usd-futuros,usd-liquidez,usd-riesgo', 'nav-usd:Calculadoras=usd-bonares,usd-globales,usd-bopreales,usd-equiv,usd-sintusd,usd-descuento,usd-fx',
        'nav-usd:Gráficos=usd-curvas,usd-series', 'nav-usd:Calendario=usd-calendario,usd-feriados',
        'nav-ons:Herramientas=', 'nav-ons:Calendario=ons-calendario,ons-feriados',
        'nav-credito:Calendario=credito-calendario,credito-feriados'].join(' '),
        'cada lista desplegable tiene sus solapas', nav.menus.join(' · '));
  check(nav.abre && nav.navega && nav.escape && nav.afuera,
        'la lista se abre sin que la barra la corte, elegir navega y la cierra, y Escape o un clic afuera también', JSON.stringify(nav));
  check(nav.cambia && nav.usdActivo, 'el grupo de la solapa abierta queda marcado y dice cuál es, en pesos y en dólares');
  check(nav.escPesos, 'Escenarios va en Análisis de pesos y no en dólares: compara bonos en pesos');
  check(nav.valorPesos, 'Valor relativo va en Análisis de pesos y no en dólares: en dólares el backtest no encontró señal');

  // Crédito $: la barra de Crédito USD, PROV y ON que se eligen juntos, sector y
  // rating sin conteos, el archivo de Operaciones legible sin sesión y Fondos, la
  // misma solapa de la página de ONs, desde pesos, dólares y las dos de crédito.
  console.log('\nCrédito $');
  const cr = await page.evaluate(async () => {
    const out = {};
    out.barra = [...document.querySelectorAll('#nav-credito > .nav-tab, #nav-credito > .nav-grupo > .nav-grupo-btn')]
      .map(e => e.textContent.replace(/\s+/g, ' ').replace(/▾/, '').trim()).join('|');
    switchSection('credito'); switchCreditoTab('calc');
    for (let k = 0; k < 120 && !(CP_DOC && CP_DATA.length); k++) await new Promise(r => setTimeout(r, 250));
    out.bonos = CP_DATA.length;
    CR.tipos = ['PROV']; crSetTipo('ON');
    out.ambos = CR.tipos.join('+');
    crSetTipo('PROV'); crSetTipo('ON');
    out.ultimo = CR.tipos.join('+');
    crSetTipo('PROV');
    out.filtros = ['sector', 'rating'].every(k => !document.getElementById('cr-fr-' + k).hidden
      && document.querySelectorAll('#cr-fr-' + k + ' .cr-b').length > 1);
    out.conteos = document.querySelectorAll('#cr-filtros .cr-ops .n, #cr-familias .n, #cr-emi-ops .n').length;
    try { out.archivo = (await croDbLeer('fecha')).length; } catch (e) { out.archivo = 'error: ' + (e.message || e); }
    const pedido = () => { const p = marcoPedido(); return p ? p.vista + '|' + p.moneda : '-'; };
    switchCreditoTab('fci'); out.fondos = [pedido()];
    switchCreditoTab('lic'); out.lic = pedido();
    switchSection('pesos'); switchTab('fondos'); out.fondos.push(pedido());
    switchSection('usd'); switchUsdTab('usd-fondos'); out.fondos.push(pedido());
    switchSection('ons'); switchOnsTab('fci'); out.fondos.push(pedido());
    switchSection('pesos'); switchTab('breakeven');
    out.sale = pedido();
    return out;
  });
  check(cr.barra === 'Calculadoras|Operaciones|Licitaciones|Fondos|Proyecciones|Calendario',
        'Crédito $ tiene Calculadoras, Operaciones, Licitaciones, Fondos, Proyecciones y Calendario', cr.barra);
  check(cr.bonos > 50 && cr.ambos === 'PROV+ON' && cr.ultimo === 'ON',
        'Crédito $: PROV y ON se eligen juntos, y siempre queda uno', JSON.stringify(cr));
  check(cr.filtros && cr.conteos === 0, 'Crédito $: filtros de sector y rating, sin conteos de bonos', JSON.stringify(cr));
  check(typeof cr.archivo === 'number', 'Crédito $: el archivo de ruedas de Operaciones se lee sin sesión', String(cr.archivo));
  check(cr.fondos.join(' ') === 'fci|ARS fci|ARS fci|USD fci|USD' && cr.lic === 'lic|ARS' && cr.sale === '-',
        'Fondos es la misma solapa desde las cuatro secciones; Licitaciones de Crédito $ va en pesos', JSON.stringify(cr));

  // Crédito $ · TAMAR y BADLAR se miden por el margen (con el índice constante) contra
  // los TAMAR soberanos sin duales, y la calculadora del costado tiene el formato de la
  // de ONs: lo que se escribe ahí es un "qué pasa si" que no cambia la tabla.
  const crt = await page.evaluate(async () => {
    const out = {};
    const th = () => [...document.querySelectorAll('#cp-thead th')].map(t => t.textContent.replace(/[↑↓]/g, '').trim());
    switchSection('credito'); switchCreditoTab('calc');
    for (let k = 0; k < 80 && !CP_PX.size; k++) await new Promise(r => setTimeout(r, 250));
    CR.tipos = ['PROV', 'ON']; crLimpiar(); crSetFam('TAMAR');
    out.th = th();
    out.tit = document.getElementById('cr-tit').textContent;
    const ctx = cpContexto(), du = dualCombos('TAMAR');
    out.sob = ctx.curvaTam.length;
    out.sobDuales = ctx.curvaTam.filter(p => du.has(p[2])).length;
    out.tamarConPrecio = TAMAR_BONDS.filter(b => b.precio > 0 && !du.has(b.ticker)).length;
    const r = CR_FILAS.find(x => x.precio > 0 && x.margen != null && isFinite(x.margen) && !crDudosa(x));
    out.conMargen = !!r;
    if (r) {
      out.tk = r.ticker;
      out.idaMargen = Math.abs(cpPrecioDeMargen(r, r.margen) - r.precio);
      out.idaTir = Math.abs(cpPrecioDeTir(r, r.tir) - r.precio);
      crAbrir(r.ticker);
      out.secs = [...document.querySelectorAll('#crc-pane-calc .crc-st')].map(x => x.textContent).join('|');
      out.res = document.querySelectorAll('#crc-res .crc-ri').length;
      out.campos = ['crc-precio', 'crc-margen', 'crc-tir', 'crc-tna'].every(id => document.getElementById(id));
      document.getElementById('crc-margen').value = String((r.margen + 1).toFixed(2)).replace('.', ',');
      crcEditar('crc-margen');
      out.whatIf = CRC.precio != null && CRC.precio < r.precio && CP_DATA.find(x => x.ticker === r.ticker).precio === r.precio;
      crcMercado(); crcTab('fer');
      out.feriados = document.querySelectorAll('#crc-pane-fer .crc-fer span').length;
      crcTab('calc'); crCerrarLado();
    }
    crSetFam('Fija');
    out.thFija = th().includes('TIR') && !th().includes('Margen');
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(crt.th.indexOf('Margen') >= 0 && crt.th.indexOf('TIR proy.') > crt.th.indexOf('Margen')
        && crt.tit.startsWith('Curva de márgenes') && crt.thFija,
        'Crédito $: TAMAR y BADLAR se miden por el margen, con la TIR proyectada después; tasa fija sigue en TIR', JSON.stringify(crt));
  check(crt.sobDuales === 0 && (crt.tamarConPrecio < 3 || crt.sob >= 3),
        'Crédito $: el spread de TAMAR y BADLAR es contra los TAMAR soberanos, sin los duales', JSON.stringify(crt));
  check(!crt.conMargen || (crt.idaMargen < 0.01 && crt.idaTir < 0.01 && crt.whatIf),
        'Crédito $: margen y TIR vuelven al precio, y la calculadora no cambia la tabla', JSON.stringify(crt));
  check(!crt.conMargen || (crt.secs === 'Precio y tasa|Datos del bono|Cupón e intereses|Amortizaciones|Resultados|Flujos de caja'
        && crt.res === 10 && crt.campos && crt.feriados > 5),
        'Crédito $: la calculadora del costado tiene el formato de la de ONs, con feriados', JSON.stringify(crt));

  // Crédito $ · Operaciones: TAMAR y BADLAR también por margen, cada rueda con los
  // índices que se conocían antes de ella; tasa fija, CER y UVA siguen en TIR.
  const cro = await page.evaluate(async () => {
    const out = {};
    switchSection('credito'); switchCreditoTab('ops');
    for (let k = 0; k < 360 && !(CRO_FILAS && CRO_FILAS.length); k++) await new Promise(r => setTimeout(r, 250));
    out.filas = CRO_FILAS ? CRO_FILAS.length : 0;
    if (!out.filas) { switchSection('pesos'); switchTab('breakeven'); return out; }
    const flot = CRO_FILAS.filter(f => f.indice === 'TAMAR' || f.indice === 'BADLAR');
    out.flot = flot.length;
    out.flotConMargen = flot.filter(f => f.tir != null).every(f => f.margen != null);
    out.otrasSinMargen = CRO_FILAS.filter(f => !(f.indice === 'TAMAR' || f.indice === 'BADLAR')).every(f => f.margen == null);
    // El índice de una rueda vieja: los 5 publicados antes de esa fecha.
    const base = cpContexto(), fecha = [...new Set(CRO_FILAS.map(f => f.fecha))].sort()[0];
    const al = croIndicesAl(base, fecha), fs = cpFechas(base.tam).filter(x => x < fecha).slice(-5);
    out.al = al.ultTam < fecha && fs.length === 5 && Math.abs(al.refTam - fs.reduce((s, x) => s + base.tam.get(x), 0) / 5) < 1e-9;
    CRO.tab = 'main'; CRO.cuadro = 'TAMAR'; CRO.resTab = 'TAMAR'; croRender();
    const bot = () => [...document.querySelectorAll('#cro-m-margen,#cro-m-tir,#cro-m-tna')]
      .map(b => (b.hidden ? '-' : '') + b.textContent + (b.classList.contains('on') ? '*' : '')).join('|');
    out.botTamar = bot();
    out.eje = CRO_CHART ? CRO_CHART.options.scales.y.title.text : '(sin gráfico)';
    const nota = document.querySelector('#cro-resumen .cp-nota');
    out.nota = nota ? nota.textContent.slice(0, 20) : '';
    CRO.cuadro = 'Fija'; croRender();
    out.botFija = bot();
    CRO.tab = 'list'; croRender();
    const th = [...document.querySelectorAll('#cro-thead th')].map(t => t.textContent.replace(/[↑↓]/g, '').trim());
    out.thLista = th.indexOf('Margen') >= 0 && th.indexOf('TIR') > th.indexOf('Margen');
    CRO.tab = 'main'; CRO.cuadro = 'TAMAR'; croRender();
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(cro.filas > 0 && (cro.flot === 0 || (cro.flotConMargen && cro.otrasSinMargen)) && cro.al,
        'Crédito $ · Operaciones: TAMAR y BADLAR con margen, con los índices que se conocían antes de cada rueda', JSON.stringify(cro));
  check(cro.filas > 0 && cro.botTamar === 'Margen*|TIR proy.|TNA proy.' && (cro.eje === '(sin gráfico)' || cro.eje.startsWith('Margen sobre TAMAR'))
        && cro.nota.startsWith('Margen sobre') && cro.botFija === '-Margen|TIR*|TNA' && cro.thLista,
        'Crédito $ · Operaciones: la serie, el resumen y la lista de TAMAR van en margen; tasa fija sigue en TIR', JSON.stringify(cro));

  // Crédito $ · + Nuevo bono: sólo para el admin; arma las fechas de pago como las de la
  // lista, y un bono cargado con las condiciones de PBA27 da lo mismo que PBA27. Todo en
  // memoria: sin sesión no se escribe nada en la base.
  const cpa = await page.evaluate(async () => {
    const out = {};
    switchSection('credito'); switchCreditoTab('calc');
    for (let k = 0; k < 120 && !(CP_DOC && CP_DATA.length); k++) await new Promise(r => setTimeout(r, 250));
    out.boton = !!document.getElementById('cpa-btn') && getComputedStyle(document.getElementById('cpa-btn')).display === 'none';
    out.leidas = Array.isArray(CPA_ALTAS);
    const j = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    out.atras = j(cpaPagos('2026-04-30', '2027-04-30', 3), ['2026-07-30', '2026-10-30', '2027-01-30', '2027-04-30']);
    out.adelante = j(cpaPagos('2026-04-30', '2028-04-28', 6, '2026-10-30'), ['2026-10-30', '2027-04-30', '2027-10-30', '2028-04-28']);
    out.finDeMes = j(cpaPagos('2026-03-31', '2027-03-31', 3), ['2026-06-30', '2026-09-30', '2026-12-31', '2027-03-31']);
    out.cuotas = j(cpaCuotas(['a', 'b', 'c', 'd'], 3), [['b', 33.33], ['c', 33.33], ['d', 33.34]]);
    const orig = CP_DOC.bonos.find(b => b.ticker === 'PBA27');
    if (orig) {
      cpaFormPoner({ ...orig, ticker: 'ZZPRUEBA', simbolos: ['ZZPRUEBA'] });
      const f = cpaLeerForm();
      out.errores = f.E;
      out.igual = ['emision', 'vto', 'indice', 'tasa', 'rezago', 'base', 'tipo', 'emisor'].every(k => f.b[k] === orig[k])
        && j(f.b.pagos, orig.pagos) && j(f.b.amort, orig.amort.map(([d, p]) => [d, +p]));
      const ctx = cpContexto(), px = { precio: 104, fuente: 'prueba' };
      const a = cpCalcular(f.b, ctx, px), o = cpCalcular(orig, ctx, px);
      out.mismoMargen = a.margen != null && Math.abs(a.margen - o.margen) < 1e-9;
      cpaPon('cpa-ticker', 'PBA27');
      out.repetido = cpaLeerForm().E.some(e => e.includes('ya está en la lista'));
      const antes = CPA_ALTAS;
      CPA_ALTAS = [f.b]; cpaAplicar(); cpRender();
      out.sumado = CP_DATA.some(r => r.ticker === 'ZZPRUEBA') && CP_DOC.bonos.length === CP_DOC.base.length + 1;
      CPA_ALTAS = antes; cpaAplicar(); cpRender();
      out.vuelve = !CP_DATA.some(r => r.ticker === 'ZZPRUEBA');
      cpaFormPoner(null);
    }
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(cpa.boton && cpa.leidas && cpa.atras && cpa.adelante && cpa.finDeMes && cpa.cuotas,
        'Crédito $ · + Nuevo bono: sólo para el admin, y arma las fechas de pago y las cuotas', JSON.stringify(cpa));
  check(cpa.errores && !cpa.errores.length && cpa.igual && cpa.mismoMargen && cpa.repetido && cpa.sumado && cpa.vuelve,
        'Crédito $ · + Nuevo bono: cargado con las condiciones de PBA27 da lo mismo, y no pisa uno de la lista', JSON.stringify(cpa));

  // Crédito $ · Dollar linked: las ONs DL y las provincias pagaderas en pesos que vinieron de
  // Crédito USD, con el precio en dólares al A3500 y la TIR en dólares. Y las bajas: un bono del
  // json se saca de la lista y vuelve. Todo en memoria: sin sesión no se escribe nada.
  const cdl = await page.evaluate(async () => {
    const out = {};
    switchSection('credito'); switchCreditoTab('calc');
    for (let k = 0; k < 120 && !(CP_DOC && CP_DATA.length); k++) await new Promise(r => setTimeout(r, 250));
    out.familia = CR_FAMS.some(f => f[0] === 'DL') && CP_GRUPOS.includes('DL');
    const dl = CP_DOC.bonos.filter(b => b.indice === 'DL');
    out.n = dl.length;
    out.prov = dl.filter(b => b.tipo === 'Provincia').map(b => b.ticker).sort().join(',');
    const ctx = cpContexto(), tc = cpA3500(hoyAR());
    out.tc = tc;
    const b = dl.find(x => x.ticker === 'MGCEO') || dl.find(x => x.vto > hoyAR());
    if (b && tc) {
      const o = cpCalcular(b, ctx, { precio: tc * 95, fuente: 'prueba' });
      out.precioU = o.precioU; out.tir = o.tir;
      out.enDolares = o.unidad === tc && Math.abs(o.precioU - 95) < 1e-9 && isFinite(o.tir);
      out.vuelta = isFinite(o.tir) && Math.abs(cpPrecioDeTir(o, o.tir) / tc - 95) < 0.01;
      out.spread = o.spreadContra || (ctx.curvaDl.length < 2 ? 'sin curva DLK' : null);
    }
    // Operaciones: un pago ya cobrado se lleva a pesos al dólar que fijó (deshace el ajuste de
    // BYMA): el promedio del A3500 de los días de su regla. PNJCO promedia tres.
    const atras = (f, n) => { const d = parseDate(f); while (n) { d.setDate(d.getDate() - 1); if (esHabil(d)) n--; } return fmtDate(d); };
    const c = dl.find(x => x.ticker === 'PNJCO' && (x.pagos || []).some(f => f < hoyAR() && f > x.emision))
      || dl.find(x => x.tasa > 0 && (x.pagos || []).some(f => f < hoyAR() && f > x.emision));
    if (c) {
      // El de agosto: en el de noviembre, el 6, el 9 y el 10 no hubo A3500 y los tres días darían el mismo.
      const f = c.ticker === 'PNJCO' && c.pagos.includes('2026-08-07') ? '2026-08-07' : c.pagos.filter(x => x < hoyAR() && x > c.emision).pop();
      const [n, k] = DL_FIJACION[c.ticker] || [3, 3];
      const fl = cpFlujos(c, { ...ctx, liq: new Date(parseDate(f).getTime() - 864e5) }).flujos.find(y => y.f === f);
      const ds = Array.from({ length: k }, (_, j) => atras(f, n + j)), a = ds.reduce((s, x) => s + cpA3500(x), 0) / k;
      const D = croPagoEn(c, f, ctx);
      out.pago = { tk: c.ticker, f, ds, ok: !!(fl && a && Math.abs(D - fl.total * a) < 1e-6 && (k === 1 || Math.abs(a - cpA3500(ds[0])) > 1e-9)) };
    }
    // Toda DL de la lista tiene su regla revisada, y la calculadora la muestra.
    out.sinRegla = dl.filter(b => !b.alta && !DL_FIJACION[b.ticker]).map(b => b.ticker);
    const rp = CP_DATA.find(x => x.ticker === 'PNJCO');
    // El renglón: la regla en el texto y la fuente en el title, que en el HTML va antes.
    const fila = rp && (crcEstructura(rp, ctx).match(/<div class="crc-fg"><span class="crc-fl">Dólar de pago<\/span>.*?<\/div><\/div>/) || [''])[0];
    out.fila = !!fila && />Promedio A3500, 3 hábiles hasta 2 antes del pago</.test(fila) && /title="[^"]*Fuente: Suplemento del 01\/02\/2022/.test(fila);
    const fam = CR.fam, tipos = CR.tipos;
    CR.tipos = ['PROV', 'ON']; crSetFam('DL');
    out.th = [...document.querySelectorAll('#cp-thead th')].map(t => t.textContent.replace(/ [↑↓]$/, '')).filter(t => /^TIR|^Spread/.test(t)).join('|');
    out.sinBorrar = !document.querySelector('#cp-tbody .cp-del');
    CR.tipos = tipos; crSetFam(fam);
    // Bajas
    const antes = CPA_BAJAS, tk = CP_DOC.base[0].ticker;
    CPA_BAJAS = [{ ticker: tk, fecha: hoyAR() }]; cpaAplicar(); cpRender();
    out.sacado = !CP_DOC.bonos.some(x => x.ticker === tk) && !CP_DATA.some(r => r.ticker === tk);
    CPA_BAJAS = antes; cpaAplicar(); cpRender();
    out.vuelve = CP_DOC.bonos.some(x => x.ticker === tk);
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(cdl.familia && cdl.n >= 40 && cdl.prov === 'PBN27,PBN28,PBN29,PBN30,PU2N0,PUN30' && cdl.enDolares && cdl.vuelta
        && cdl.spread && cdl.th === 'TIR US$|Spread sob.' && cdl.pago && cdl.pago.ok,
        'Crédito $ · Dollar linked: las ONs y provincias DL, con precio al A3500 y TIR en dólares; Operaciones pasa sus pagos a pesos al dólar que fijaron', JSON.stringify(cdl));
  check(cdl.sinRegla && !cdl.sinRegla.length && cdl.fila,
        'Crédito $ · cada dollar linked tiene la regla de fijación de su suplemento, y la calculadora la muestra con la fuente', JSON.stringify({ sinRegla: cdl.sinRegla, fila: cdl.fila }));
  check(cdl.sinBorrar && cdl.sacado && cdl.vuelve,
        'Crédito $ · un bono de la lista se saca (sólo el admin) y se vuelve a poner', JSON.stringify(cdl));

  // Equivalencias cubre todos los bonos en dólares: las filas de Crédito USD que no están
  // guardadas se ven con la regla en gris, una sola fila por ticker; escribir un ticker guarda
  // la fila con ese campo y va a Crédito USD. Todo en memoria: sin sesión no se escribe la base.
  const eqv = await page.evaluate(async () => {
    const out = {};
    switchSection('usd'); switchUsdTab('usd-equiv');
    await new Promise(r => setTimeout(r, 300));
    const antes = JSON.stringify(EQUIV_DATA), credAntes = EQUIV_CRED;
    EQUIV_CRED = [{ ticker: 'ZZ35P', tipo: 'PROV', emisor: 'Provincia de prueba', regla: { ars: 'ZZ35P', mep: 'ZZ5DD', cable: 'ZZ5DC' } },
                  { ticker: 'GD30', tipo: 'SOB', emisor: 'Tesoro Nacional', regla: { ars: 'GD30', mep: 'GD30D', cable: 'GD30C' } }];
    equivRender();
    const filas = equivFilas(), de = tk => filas.filter(f => (f.r || f.c).ticker === tk);
    out.unaPorTicker = de('GD30').length === 1 && de('GD30')[0].tipo === 'Global';
    out.provAuto = de('ZZ35P').length === 1 && de('ZZ35P')[0].i == null && de('ZZ35P')[0].tipo === 'Provincia';
    const inp = [...document.querySelectorAll('#equiv-tbody input')].find(i => i.getAttribute('aria-label') === 'ZZ35P mep');
    out.gris = inp ? inp.placeholder === 'ZZ5DD' && inp.value === '' : false;
    equivFiltro('prov');
    out.filtro = [...document.querySelectorAll('#equiv-tbody tr')].every(tr => tr.textContent.includes('Provincia'));
    equivFiltro('todos');
    const n = EQUIV_DATA.length;
    equivCambiarCred('ZZ35P', 'mep', 'zz5xd');
    const g = EQUIV_DATA.find(r => r.ticker === 'ZZ35P');
    out.guardada = EQUIV_DATA.length === n + 1 && !!g && g.mep === 'ZZ5XD' && g.ars === '';
    out.aOns = equivParaOns().some(r => r.ticker === 'ZZ35P' && r.mep === 'ZZ5XD');
    EQUIV_DATA = JSON.parse(antes); _origSetItem(EQUIV_LS_KEY, antes); EQUIV_CRED = credAntes; equivRender();
    // También desde Crédito USD: la misma página, sin el marco ni las calculadoras de dólares
    switchSection('ons'); switchOnsTab('equiv');
    const pg = document.getElementById('page-usd-equiv'), nav = pg.querySelector('.calc-nav');
    const titulos = () => [...pg.querySelectorAll('span')].filter(x => x.textContent === 'Equivalencias de Tickers' && getComputedStyle(x).display !== 'none').length;
    out.enCredito = pg.style.display === 'block' && !document.body.classList.contains('en-ons')
      && document.getElementById('nav-ons-equiv').classList.contains('active')
      && (!nav || getComputedStyle(nav).display === 'none') && titulos() === 1;
    switchSection('usd'); switchUsdTab('usd-equiv');
    await new Promise(r => setTimeout(r, 200));
    out.vuelveUsd = !pg.classList.contains('en-credito') && !!pg.querySelector('.calc-nav') && titulos() === 0;
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(eqv.unaPorTicker && eqv.provAuto && eqv.gris && eqv.filtro && eqv.guardada && eqv.aOns,
        'Equivalencias: todos los bonos en dólares, la regla en gris y lo cargado va a Crédito USD', JSON.stringify(eqv));
  check(eqv.enCredito && eqv.vuelveUsd,
        'Equivalencias también en Crédito USD: la misma página, sin el marco ni las calculadoras de dólares', JSON.stringify(eqv));

  // Valor relativo: la curva con recorte de atípicos, la banda de cada bono
  // contra su historia, y la página con el gráfico y el ciclo de la licitación.
  console.log('\nValor relativo');
  const vr = await page.evaluate(async () => {
    const out = {};
    // Seis bonos sobre 25 + 3·ln(x) y uno 5 puntos arriba: el ajuste lo recorta.
    const pts = [0.1, 0.2, 0.4, 0.6, 0.9, 1.3].map((x, i) => ({ x, y: 25 + 3 * Math.log(x) + (i === 3 ? 5 : 0), dias: Math.round(x * 365) }));
    const reg = vrAjuste(pts);
    out.ajuste = !!reg && Math.abs(reg.a - 25) < 1e-6 && Math.abs(reg.b - 3) < 1e-6;
    const B = vrBanda(Array.from({ length: 60 }, (_, i) => (i % 2 ? 10 : 20)));
    out.banda = !!B && B.med === 15 && Math.abs(B.mad - 5 * 1.4826) < 1e-9 && vrBanda([1, 2, 3]) === null;
    out.camino = vrNuevaRef(0) === 54.6 && Math.abs(vrNuevaRef(15) - (-1.1 + (-18.7 + 1.1) / 2)) < 1e-9;
    switchSection('pesos'); switchTab('valor');
    for (let k = 0; k < 60 && VR.pidiendo; k++) await new Promise(r => setTimeout(r, 250));
    await new Promise(r => setTimeout(r, 300));
    vrRender(true);
    out.pagina = getComputedStyle(document.getElementById('page-valor')).display !== 'none' && !!document.getElementById('vr-g-desvios');
    out.hist = VR.hist ? VR.hist.size : 0;
    const C = vrCalcular();
    out.bonos = C.filas.length; out.conBanda = C.filas.filter(f => f.banda).length;
    // Tiene banda el que junta la historia que pide la app, y sólo ése. Cuántos son depende de qué
    // licitó el Tesoro y de cuáles están por vencer: el 16/12/2026 eran 4 de 10 y todo andaba bien.
    out.malBanda = C.filas.filter(f => !!f.banda !== (f.nHist >= VR_MIN)).map(f => `${f.ticker} ${f.nHist} ruedas ${f.banda ? 'con' : 'sin'} banda`);
    out.grafico = !!VR.chart && VR.chart.data.labels.length === C.filas.length;
    out.ciclo = /Ciclo de la licitación/.test(document.getElementById('vr-ciclo').textContent);
    out.aviso = /no recomendaciones/.test(document.getElementById('page-valor').textContent);
    switchTab('breakeven');
    return out;
  });
  check(vr.ajuste && vr.banda && vr.camino, 'la curva recorta los atípicos, la banda es mediana ± desvío absoluto mediano, y el camino de las nuevas se interpola', JSON.stringify({ ajuste: vr.ajuste, banda: vr.banda, camino: vr.camino }));
  if (!vr.hist) omitir('valor relativo: la banda contra la historia', 'sin historia de la curva');
  else if (!vr.bonos) omitir('valor relativo: el gráfico', 'sin precios de tasa fija');
  else check(vr.pagina && vr.hist >= 10 && vr.conBanda >= 1 && !vr.malBanda.length && vr.grafico && vr.ciclo && vr.aviso,
             'la solapa muestra cada LECAP y BONCAP contra su banda, el ciclo de la licitación y que no son recomendaciones', JSON.stringify(vr));

  console.log('\nSolapas en desarrollo: sólo para admins');
  const dev = await page.evaluate(() => {
    const vis = id => { const el = document.getElementById(id); return !!el && getComputedStyle(el).display !== 'none'; };
    const ids = ['nav-comentario', 'nav-usd-comentario', 'nav-mesa', 'nav-usd-mesa'];
    const sinSesion = ids.map(vis);
    // Admin simulado, sincrónico y restaurado en la misma llamada: nada escribe
    // localStorage en el medio, así que la sincronización con Supabase no se entera.
    const antes = SUPA_USER;
    SUPA_USER = { email: ADMIN_EMAIL };
    authUpdateAdminUI();
    const conAdmin = ids.map(vis);
    SUPA_USER = antes;
    authUpdateAdminUI();
    const restaurado = ids.map(vis);
    // Un no-admin parado en una solapa en desarrollo vuelve al Resumen.
    switchSection('pesos'); switchTab('comentario');
    devSacarSiNoAdmin();
    const trasPesos = currentTab;
    switchSection('usd'); switchUsdTab('usd-comentario');
    devSacarSiNoAdmin();
    const trasUsd = currentUsdTab;
    switchSection('pesos');
    const otros = ['nav-breakeven', 'nav-proyecciones', 'nav-series-ars', 'nav-usd-series', 'nav-cartera', 'nav-usd-cartera'].map(vis);
    return { sinSesion, conAdmin, restaurado, trasPesos, trasUsd, otros, admin: !!isAdmin() };
  });
  check(dev.sinSesion.every(v => !v), 'sin sesión no se ven Comentario ni Riesgo; la Cartera sí', JSON.stringify(dev.sinSesion));
  check(dev.conAdmin.every(v => v), 'el admin sí las ve', JSON.stringify(dev.conAdmin));
  check(dev.restaurado.every(v => !v) && !dev.admin, 'al dejar de ser admin se vuelven a ocultar', JSON.stringify(dev.restaurado));
  check(dev.trasPesos === 'breakeven' && dev.trasUsd === 'usd-resumen',
        'un no-admin parado en una solapa en desarrollo vuelve al Resumen', `${dev.trasPesos} · ${dev.trasUsd}`);
  check(dev.otros.every(v => v), 'el resto de la navegación sigue a la vista', JSON.stringify(dev.otros));

  console.log('\nProyecciones: los ajustes manuales sobreviven a la recarga');
  const puesto = await page.evaluate(async () => {
    // Con sesión, como un usuario que guarda: sin sesión no se guarda nada
    // personal. La escritura a la cuenta se anula; el smoke no toca Supabase.
    supaSaveUserKey = async () => {};
    SUPA_USER = { id: 'smoke-sesion', email: 'smoke@bonosar.test' };
    const mes = proyMesAdd(proyMesHoy(), 3);
    switchSection('pesos'); switchTab('proyecciones');
    // La inflación primero: editarla ajusta la TAMAR de ese mes para mantener
    // la tasa real, y el 77,7 tiene que ser lo último que se escribió.
    proySubtabGo('infla'); projSetInfla(mes, '8.88');
    proySubtabGo('tamar'); proySetValor('tamar', mes, '77.7');
    await new Promise(r => setTimeout(r, 800));
    return { mes,
      tamar: (PROJ_TAMAR.find(o => o.mes === mes) || {}).v,
      infla: (PROJ_INFLA_MANUAL.find(o => o.mes === mes) || {}).v };
  });
  check(puesto.tamar === 77.7 && puesto.infla === 8.88,
        'el ajuste manual entra en su almacén', JSON.stringify(puesto));

  // La recarga se hace como la de un usuario: con precios en caché y una lista
  // guardada en la tabla del Resumen, que beInit pinta durante la carga. Con la
  // tabla vacía, una const del módulo leída antes de su declaración pasaba sin
  // verse y en producción cortaba el script entero (08/10/2026).
  const cpGuardada = await page.evaluate(() => {
    const liq = G_LIQ || addHabiles(TODAY, 1);
    const vivo = b => b.precio > 0 && b.vcto && diasACT(liq, parseDate(b.vcto)) > 0;
    const cp = [...LECAPS.filter(vivo).slice(0, 3).map(b => ({ ticker: b.ticker, tipo: 'tf' })),
                ...CER_BONDS.filter(vivo).slice(0, 2).map(b => ({ ticker: b.ticker, tipo: 'cer' })),
                ...TAMAR_BONDS.filter(vivo).slice(0, 2).map(b => ({ ticker: b.ticker, tipo: 'tamar' })),
                ...DLK_BONDS.filter(vivo).slice(0, 2).map(b => ({ ticker: b.ticker, tipo: 'dlk' }))];
    localStorage.setItem(LS_CP, JSON.stringify(cp));
    SUPA_USER = null;
    return cp.length;
  });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof proySetValor === 'function', null, { timeout: 60000 });
  await page.waitForTimeout(16000);
  const tras = await page.evaluate(mes => ({
    tamar: (PROJ_TAMAR.find(o => o.mes === mes) || {}).v,
    infla: (PROJ_INFLA_MANUAL.find(o => o.mes === mes) || {}).v,
    // Guardado no alcanza: tiene que estar aplicado en el sendero que se usa.
    senderoTamar: (tamarSendero().mapa.get(mes) || {}).v,
    senderoInfla: (PROJ_INFLACION.find(r => r.mes === mes) || {}).infla,
    fuentes: { infla: PROJ_FUENTE.infla, tamar: PROJ_FUENTE.tamar },
  }), puesto.mes);
  check(tras.tamar === 77.7 && tras.infla === 8.88,
        'el ajuste manual sigue guardado tras recargar', JSON.stringify(tras));
  check(tras.senderoTamar === 77.7 && tras.senderoInfla === 8.88,
        'y queda aplicado en el sendero, no sólo guardado', JSON.stringify(tras));
  check(tras.fuentes.infla === 'manual' && tras.fuentes.tamar === 'manual',
        'la fuente elegida también sobrevive', JSON.stringify(tras.fuentes));
  // El script cargó entero: lo declarado al final existe y la tabla tiene filas.
  const entero = await page.evaluate(() => {
    const def = n => { try { return eval(`typeof ${n}`) !== 'undefined' && eval(n) != null; } catch (e) { return false; } };
    return { finales: ['DLK_BONDS', 'ALTO_COMPLETO', 'DUAL_TIPOS', 'CURVA_MODELOS'].filter(n => !def(n)),
             filas: document.querySelectorAll('#be-cp-tbody tr').length };
  });
  check(cpGuardada > 0 && entero.finales.length === 0 && entero.filas > 0,
        'con una lista guardada en el Resumen la app carga entera',
        `${cpGuardada} guardados, ${entero.filas} filas · sin definir: ${entero.finales.join(', ')}`);
  await page.evaluate(() => { CP_BONDS = []; beCPSaveLs(); });

  // Sesión: sin sesión lo personal se usa pero no se guarda, y lo guardado por
  // otra cuenta no se mezcla con la que entra.
  console.log('\nSesión: qué se guarda y dónde');
  const ses = await page.evaluate(async mes => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    for (let k = 0; k < 40 && SESION_ESTADO === 'pendiente'; k++) await espera(250);
    const out = { estado: SESION_ESTADO, aviso: getComputedStyle(document.getElementById('sesion-aviso')).display !== 'none' };
    // Un cambio sin sesión se ve en la app pero no queda en el navegador.
    const k = 'bonosAR_proy_tamar_v1', antes = _origGetItem(k);
    proySetValor('tamar', mes, '55.5');
    await espera(300);
    out.enApp = (PROJ_TAMAR.find(o => o.mes === mes) || {}).v === 55.5;
    out.noGuarda = _origGetItem(k) === antes && /77\.7/.test(antes || '');
    out.seLee = /55\.5/.test(localStorage.getItem(k) || '');
    // Lo que no es personal —el tema— se sigue guardando.
    const tema = _origGetItem('bonosAR_theme');
    localStorage.setItem('bonosAR_theme', 'claro-smoke');
    out.tema = _origGetItem('bonosAR_theme') === 'claro-smoke';
    if (tema == null) _origRemoveItem('bonosAR_theme'); else _origSetItem('bonosAR_theme', tema);
    // Otra cuenta en el mismo navegador: lo guardado por la anterior se borra.
    _origSetItem(SESION_DUENO_LS, 'cuenta-a');
    _origSetItem('bonosAR_tablero_v1', JSON.stringify({ smoke: 1 }));
    out.mismaCuenta = sesionPreparar('cuenta-a') === false && _origGetItem('bonosAR_tablero_v1') != null && !_personal.size;
    out.otraCuenta = sesionPreparar('cuenta-b') === true && SUPA_USER_KEYS.every(c => _origGetItem(c) == null);
    _origRemoveItem(SESION_DUENO_LS);
    return out;
  }, puesto.mes);
  check(ses.estado === 'anonimo' && ses.aviso, 'sin sesión, el aviso de que no se guarda está a la vista', JSON.stringify(ses));
  check(ses.enApp && ses.noGuarda && ses.seLee, 'sin sesión, un cambio se usa en la app pero no queda guardado en el navegador',
        JSON.stringify({ enApp: ses.enApp, noGuarda: ses.noGuarda, seLee: ses.seLee }));
  check(ses.tema, 'lo que no es personal, como el tema, se sigue guardando');
  check(ses.mismaCuenta && ses.otraCuenta, 'la misma cuenta conserva lo suyo; otra cuenta en el navegador no ve lo de la anterior',
        JSON.stringify({ misma: ses.mismaCuenta, otra: ses.otraCuenta }));

  // ── Arreglos de la auditoría del 14/11/2026 ───────────────────────────────
  // 1. Un dual paga la mejor de dos patas: medido como CER, como dólar linked o
  //    como TAMAR no se compara con un bono puro, así que se ve pero no entra al
  //    ajuste de esas curvas. Los de una misma combinación tienen su curva.
  console.log('\nDuales fuera del ajuste, con su curva por combinación');
  const audDuales = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    // Los conocidos están siempre; el resto tiene que estar hoy en TAMAR y en la
    // otra lista (un dual nuevo entra solo, sin tocar esta prueba).
    const enDos = (t, lista) => TAMAR_BONDS.some(b => b.ticker === t) && lista.some(b => b.ticker === t);
    const cer = dualesDe('CER'), dlk = dualesDe('DLK');
    out.cer = [...cer].sort().join();
    out.dlk = [...dlk].sort().join();
    out.conocidos = ['TXMJ8', 'TXMJ9', 'TXMD8', 'TXMD9', 'TXMJ0'].every(t => cer.has(t)) && dlk.has('TMVE8')
      && [...cer].every(t => DUALES_CONOCIDOS.CER.includes(t) || enDos(t, CER_BONDS))
      && [...dlk].every(t => DUALES_CONOCIDOS.DLK.includes(t) || enDos(t, DLK_BONDS));
    out.otros = dualesDe('TF').size + dualesDe('BON').size;
    // En TAMAR están todos, cada uno con su combinación.
    const ta = dualCombos('TAMAR');
    out.tamar = ta.get('TXMJ8') === 'cer' && ta.get('TMVE8') === 'dlk' && ta.get('TTD26') === 'tf'
      && [...cer].every(t => ta.get(t) === 'cer') && [...dlk].every(t => ta.get(t) === 'dlk');
    // Por las filas de una rueda: el ticker que está en CER y también en TAMAR.
    out.porFilas = dualesDe('CER', [{ sector: 'CER', ticker: 'ZZDUAL' }, { sector: 'TAMAR', ticker: 'ZZDUAL' }, { sector: 'CER', ticker: 'ZZPURO' }]).has('ZZDUAL')
      && !dualesDe('CER', [{ sector: 'CER', ticker: 'ZZPURO' }]).has('ZZPURO');
    const fc = dualCombos('TAMAR', [{ sector: 'CER', ticker: 'ZZ1' }, { sector: 'TAMAR', ticker: 'ZZ1' }, { sector: 'DLK', ticker: 'ZZ2' }, { sector: 'TAMAR', ticker: 'ZZ2' }]);
    out.porFilasCombo = fc.get('ZZ1') === 'cer' && fc.get('ZZ2') === 'dlk';
    // El desvío: seis bonos sobre una recta y dos, fuera del ajuste, lejos de ella.
    const filas = [100, 200, 300, 400, 500, 600].map((d, i) => ({ ticker: 'P' + i, tir: 5 + d / 100, dias: d }))
      .concat([{ ticker: 'D1', tir: 1, dias: 250 }, { ticker: 'D2', tir: 2, dias: 450 }]);
    const con = desvDeRueda(filas, 'dias', 'lineal'), sin = desvDeRueda(filas, 'dias', 'lineal', new Set(['D1', 'D2']));
    const maxPuros = m => Math.max(...[0, 1, 2, 3, 4, 5].map(i => Math.abs(m.get('P' + i).d)));
    out.desvio = { sin: +maxPuros(sin).toFixed(3), con: +maxPuros(con).toFixed(1), d1: Math.round(sin.get('D1').d) };
    // Con su combinación: cuatro TAMAR/CER sobre su propia recta se miden contra
    // ella; el TAMAR/tasa fija, solo, contra la de los puros; con tres TAMAR/CER
    // no alcanza para su curva y esa rueda no se miden.
    const cerD = [150, 250, 350, 450].map((d, i) => ({ ticker: 'C' + i, tir: 1 + d / 200, dias: d }));
    const base6 = filas.slice(0, 6), comb = new Map([['C0', 'cer'], ['C1', 'cer'], ['C2', 'cer'], ['C3', 'cer'], ['T1', 'tf']]);
    const pr = desvDeRueda(base6.concat(cerD, [{ ticker: 'T1', tir: 2, dias: 300 }]), 'dias', 'lineal', comb, new Set(['cer']));
    const pr3 = desvDeRueda(base6.concat(cerD.slice(0, 3)), 'dias', 'lineal', comb, new Set(['cer']));
    out.propia = {
      cer: +Math.max(...[0, 1, 2, 3].map(i => Math.abs(pr.get('C' + i).d))).toFixed(3),
      vs: [0, 1, 2, 3].every(i => pr.get('C' + i).vs === 'propia'),
      tf: pr.get('T1').vs + ' ' + Math.round(pr.get('T1').d),
      puros: +maxPuros(pr).toFixed(3),
      tres: !pr3.has('C0') && pr3.has('P0'),
    };
    // La curva de Licitaciones, con una rueda armada a mano.
    const ref = { fecha: '2099-01-01', vivo: true, filas: [100, 200, 300, 400, 500].map((d, i) => ({ sector: 'CER', ticker: 'C' + i, tir: 8, dias: d }))
      .concat([{ sector: 'CER', ticker: 'ZZDUAL', tir: 3, dias: 350 }, { sector: 'TAMAR', ticker: 'ZZDUAL', tir: 5, dias: 350 }]) };
    const cu = licCurva(ref, 'CER', false);
    out.lic = !!cu && cu.pts.length === 5 && !cu.pts.some(q => q.ticker === 'ZZDUAL') && Math.abs(cu.aj.f(350) - 8) < 0.01;
    // En TAMAR, la curva de los puros y la de cada combinación por separado.
    const ref2 = { fecha: '2099-01-02', vivo: true, filas: [100, 200, 300, 400, 500].map((d, i) => ({ sector: 'TAMAR', ticker: 'M' + i, tir: 6, dias: d }))
      .concat([150, 250, 350, 450].map((d, i) => ({ sector: 'TAMAR', ticker: 'ZC' + i, tir: 9, dias: d })),
              [150, 250, 350, 450].map((d, i) => ({ sector: 'CER', ticker: 'ZC' + i, tir: 3, dias: d }))) };
    const lp = licCurva(ref2, 'TAMAR', null), lc = licCurva(ref2, 'TAMAR', 'cer');
    out.licCombo = {
      puros: lp ? lp.pts.map(q => q.ticker).join() : null,
      cer: lc ? lc.pts.map(q => q.ticker).join() + ' ' + lc.aj.f(300).toFixed(2) : null,
      dlk: licCurva(ref2, 'TAMAR', 'dlk'),
      combo: [licCombo({ clase: 'dual', dual: 'cer' }), licCombo({ clase: 'dual', dual: 'dl' }), licCombo({ clase: 'dual', dual: 'fija' }), licCombo({ clase: 'fija' })].join(),
    };
    // En la calculadora de CER: huecos, fuera del ajuste y en su propio grupo.
    switchSection('pesos'); switchTab('cer');
    await espera(1500);
    if (!cerTabChart) return { ...out, sinGrafico: true };
    const ds = cerTabChart.data.datasets, pts = ds[1].data, du = dualesDe('CER');
    const huecos = pts.filter((q, i) => ds[1].pointBackgroundColor[i] === 'transparent').map(q => q.ticker);
    const puros = pts.filter(q => !du.has(q.ticker));
    const aj = curvaAjustar(puros.map(q => ({ x: q.x, y: q.y })));
    const linea = ds[0].data, fin = linea[linea.length - 1];
    // La curva de los duales: la de los TAMAR/CER, ajustada sólo con ellos.
    const enCurva = pts.filter(q => du.has(q.ticker));
    const dc = ds.find(d => d.dualCombo === 'cer'), dfin = dc && dc.data[dc.data.length - 1];
    const ajD = enCurva.length >= DUAL_CURVA_MIN ? curvaAjustar(enCurva.map(q => ({ x: q.x, y: q.y }))) : null;
    out.calc = { duales: enCurva.length, huecos: huecos.length, soloDuales: huecos.every(t => du.has(t)),
      ajuste: !!(aj && fin) && Math.abs(aj.f(fin.x) - fin.y) < 0.01 && Math.abs(fin.x - Math.max(...puros.map(q => q.x))) < 1,
      grupos: document.querySelectorAll('#calc-bonos-cer .msel-grupo').length,
      curvaDual: enCurva.length < DUAL_CURVA_MIN ? !dc : !!(ajD && dfin) && Math.abs(ajD.f(dfin.x) - dfin.y) < 0.01,
      otrasCurvas: ds.filter(d => d.dualCombo && d.dualCombo !== 'cer').length };
    // En la calculadora de TAMAR van huecos todos los duales, de las tres combinaciones.
    switchTab('tamar');
    await espera(1500);
    if (tamarTabChart) {
      const dt = tamarTabChart.data.datasets, pt = dt[1].data, dut = dualCombos('TAMAR');
      const hu = pt.filter((q, i) => dt[1].pointBackgroundColor[i] === 'transparent').map(q => q.ticker);
      const pu = pt.filter(q => !dut.has(q.ticker)), ajT = curvaAjustar(pu.map(q => ({ x: q.x, y: q.y })));
      const lt = dt[0].data, ft = lt[lt.length - 1];
      const porCombo = {}; pt.filter(q => dut.has(q.ticker)).forEach(q => { const k = dut.get(q.ticker); porCombo[k] = (porCombo[k] || 0) + 1; });
      out.tamarCalc = { duales: pt.filter(q => dut.has(q.ticker)).length, huecos: hu.length, soloDuales: hu.every(t => dut.has(t)),
        ajuste: !!(ajT && ft) && Math.abs(ajT.f(ft.x) - ft.y) < 0.01,
        curvas: dt.filter(d => d.dualCombo).map(d => d.dualCombo).sort().join(),
        esperadas: Object.keys(porCombo).filter(k => porCombo[k] >= DUAL_CURVA_MIN).sort().join() };
    }
    // La solapa Duales: una curva por combinación con DUAL_CURVA_MIN bonos.
    switchTab('dual');
    await espera(2000);
    if (dualChart) {
      const tea = DUAL_PREF.metrica === 'tea', tope = +DUAL_PREF.plazoMax || 0, cuenta = {};
      DUAL_DATA.filter(r => !r.error && r.dias > 0 && (!tope || r.dias <= tope)).forEach(r => {
        const y = tea ? r.tea : r.margenTNA;
        if (y != null && isFinite(y)) cuenta[r.tipo] = (cuenta[r.tipo] || 0) + 1;
      });
      out.solapa = { esperadas: Object.keys(cuenta).filter(k => cuenta[k] >= DUAL_CURVA_MIN).sort().join(),
        dibujadas: dualChart.data.datasets.filter(d => /^Tendencia /.test(d.label)).map(d => d.label.slice(10)).sort().join() };
    }
    switchTab('breakeven');
    return out;
  });
  check(audDuales.conocidos && audDuales.otros === 0 && audDuales.porFilas && audDuales.tamar && audDuales.porFilasCombo,
        'los duales se reconocen con su combinación por las listas, por las filas de la rueda y por los conocidos; en TAMAR, los de las tres',
        JSON.stringify({ cer: audDuales.cer, dlk: audDuales.dlk, otros: audDuales.otros, porFilas: audDuales.porFilas, tamar: audDuales.tamar, porFilasCombo: audDuales.porFilasCombo }));
  check(audDuales.desvio.sin < 0.01 && audDuales.desvio.con > 5 && audDuales.desvio.d1 === -650 && audDuales.lic,
        'la curva se ajusta sin los duales —en el desvío histórico y en Licitaciones— y el dual se mide contra ella',
        JSON.stringify({ ...audDuales.desvio, lic: audDuales.lic }));
  const audPr = audDuales.propia;
  check(audPr.cer < 0.01 && audPr.vs && audPr.tf === 'familia -600' && audPr.puros < 0.01 && audPr.tres,
        'en el desvío, los duales de una combinación con curva se miden contra la suya, y el que está solo, contra la de los puros',
        JSON.stringify(audPr));
  const audLc = audDuales.licCombo;
  check(audLc.puros === 'M0,M1,M2,M3,M4' && audLc.cer === 'ZC0,ZC1,ZC2,ZC3 9.00' && audLc.dlk === null && audLc.combo === 'cer,dlk,tf,',
        'en Licitaciones, TAMAR tiene la curva de los puros y una por combinación de duales', JSON.stringify(audLc));
  if (audDuales.sinGrafico) omitir('los duales en la calculadora de CER', 'el gráfico de CER no se dibujó (sin índice o sin precios)');
  else check(audDuales.calc.huecos === audDuales.calc.duales && audDuales.calc.soloDuales && audDuales.calc.ajuste && audDuales.calc.grupos === (audDuales.calc.duales ? 2 : 1)
             && audDuales.calc.curvaDual && audDuales.calc.otrasCurvas === 0,
             'en la calculadora de CER los duales van huecos, fuera del ajuste, en su propio grupo del selector y con su curva', JSON.stringify(audDuales.calc));
  const audTc = audDuales.tamarCalc;
  if (!audTc) omitir('los duales en la calculadora de TAMAR', 'el gráfico de TAMAR no se dibujó');
  else check(audTc.huecos === audTc.duales && audTc.soloDuales && audTc.ajuste && audTc.curvas === audTc.esperadas,
             'en la calculadora de TAMAR los duales van huecos, fuera del ajuste, y cada combinación con bonos suficientes tiene su curva', JSON.stringify(audTc));
  if (!audDuales.solapa) omitir('las curvas de la solapa Duales', 'el gráfico de Duales no se dibujó');
  else check(audDuales.solapa.esperadas === audDuales.solapa.dibujadas && audDuales.solapa.dibujadas.length > 0,
             'en la solapa Duales hay una curva por combinación', JSON.stringify(audDuales.solapa));

  // 2. Tema claro: los gráficos van con un filtro de CSS que los oscurece, así
  //    que el borde claro de las etiquetas salía como una mancha y la grilla,
  //    casi negra; y los colores vivos usados como texto quedaban pálidos.
  console.log('\nTema claro');
  const audTema = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const guardado = localStorage.getItem('bonosAR_theme');
    const out = {};
    switchSection('pesos'); switchTab('lecap');
    await espera(1200);
    if (!curveChart) return { sinGrafico: true };
    const halo = () => curveChart.data.datasets[0].datalabels.textStrokeWidth;
    const grilla = () => curveChart.options.scales.x.grid.color;
    const ticks = () => curveChart.options.scales.x.ticks.color;
    const colorDe = c => { const s = document.createElement('span'); s.style.color = colVar(c); document.body.appendChild(s); const v = getComputedStyle(s).color; s.remove(); return v; };
    try {
      setTheme('dark'); renderChart(); await espera(300);
      out.oscuro = { halo: halo(), grilla: grilla(), verde: colorDe('#4ade80'), ticks: ticks() };
      setTheme('light'); await espera(300);
      out.alCambiar = { halo: halo(), ticks: ticks() };   // sin volver a dibujar
      renderChart(); await espera(300);
      out.claro = { halo: halo(), grilla: grilla(), verde: colorDe('#4ade80'), ticks: ticks() };
      out.semaforo = /var\(--v-4ade80/.test(libroMontoHTML(5e9)) && /var\(--v-f87171/.test(libroMontoHTML(1e6));
      out.sinVariable = colVar('var(--accent)') === 'var(--accent)' && colVar(null) === null;
    } finally {
      setTheme(guardado === 'mid' || guardado === 'light' ? guardado : 'dark');
      if (guardado == null) localStorage.removeItem('bonosAR_theme');
      renderChart();
      switchTab('breakeven');
    }
    return out;
  });
  if (audTema.sinGrafico) omitir('el tema claro en los gráficos', 'el gráfico de tasa fija no se dibujó');
  else {
    check(audTema.oscuro.halo === 3 && audTema.claro.halo === 0 && audTema.alCambiar.halo === 0,
          'las etiquetas de los gráficos llevan borde en el tema oscuro y van sin borde en el claro, también al cambiar de tema',
          JSON.stringify({ oscuro: audTema.oscuro.halo, alCambiar: audTema.alCambiar.halo, claro: audTema.claro.halo }));
    check(/^rgba\(128,128,128/.test(audTema.claro.grilla) && audTema.claro.grilla === audTema.oscuro.grilla
          && audTema.alCambiar.ticks === audTema.claro.ticks && audTema.claro.ticks !== audTema.oscuro.ticks,
          'la grilla es un gris neutro en los dos temas, y los ejes ya dibujados toman el color del tema nuevo',
          JSON.stringify({ grilla: audTema.claro.grilla, ticks: [audTema.oscuro.ticks, audTema.alCambiar.ticks, audTema.claro.ticks] }));
    check(audTema.oscuro.verde === 'rgb(74, 222, 128)' && audTema.claro.verde === 'rgb(22, 101, 52)' && audTema.semaforo && audTema.sinVariable,
          'los colores vivos usados como texto (el semáforo de Spread y Monto, los chips) tienen su versión oscura en el tema claro',
          JSON.stringify({ oscuro: audTema.oscuro.verde, claro: audTema.claro.verde, semaforo: audTema.semaforo }));
  }

  // 3. Al abrir, cada calculadora y la barra de dólares pedían los precios por
  //    separado: 11 pedidos a data912. Ahora comparten una tanda.
  console.log('\nLos precios se piden una vez por tanda');
  const audTanda = await page.evaluate(async () => {
    try { await fetchData912('arg_bonds', true); } catch (e) { return { sinRed: e.message }; }
    const real = window.fetch; let n = 0;
    window.fetch = (u, o) => { if (/data912\.com\/live\//.test(String(u))) n++; return real(u, o); };
    const out = {};
    try {
      await fetchAllPrices();                     // el botón ↻ Precios: pide de nuevo
      out.boton = n; n = 0;
      await Promise.all([fetchPrices(), cerFetchPrices(), tamarFetchPrices(), dlkFetchPrices(), usdFetch()]);
      out.juntos = n; n = 0;
      await usdFetch(true);                       // el ↻ de la barra de dólares
      out.barra = n; n = 0;
      const a = await fetchData912('arg_bonds'), b = await fetchData912('arg_bonds');
      const sym = b[0] && b[0].symbol;
      if (a[0]) a[0].symbol = 'ROTO';
      out.copias = a !== b && (!b[0] || b[0].symbol === sym) && n === 0;
    } catch (e) { out.error = e.message; }
    finally { window.fetch = real; }
    return out;
  });
  if (audTanda.sinRed) omitir('la tanda de precios', 'data912 no responde: ' + audTanda.sinRed);
  else check(!audTanda.error && audTanda.boton === 2 && audTanda.juntos <= 2 && audTanda.barra === 1 && audTanda.copias,
             'el botón pide las dos listas de nuevo, cinco pedidos juntos comparten una tanda y cada uno recibe su copia',
             JSON.stringify(audTanda));

  // 4. Las librerías externas, con versión exacta y huella. 5. El panel del
  //    calendario escribe como texto lo que viene de afuera.
  console.log('\nLibrerías con huella y texto de afuera sin ejecutar');
  const audSeg = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    out.scripts = [...document.querySelectorAll('script[src]')].map(s => {
      const src = s.getAttribute('src');
      return { src: src.replace(/^https:\/\/[^/]+\//, '').slice(0, 44), huella: /^sha(384|512)-/.test(s.integrity || '') && s.crossOrigin === 'anonymous',
               fija: /\d+\.\d+\.\d+/.test(src) && !/@\d+\//.test(src) };
    });
    switchSection('pesos'); switchTab('calendario');
    await espera(1500);
    const eventos = CAL_EVENTOS_ADMIN.slice(), mes = CAL_MES, hoy = hoyAR();
    try {
      CAL_MES = new Date(+hoy.slice(0, 4), +hoy.slice(5, 7) - 1, 1);
      CAL_EVENTOS_ADMIN = eventos.concat([{ id: 'smoke_x', fecha: hoy, tipo: 'custom', titulo: '<img src=x onerror="window.__smokeXss=1"><b>negrita</b>', desc: '<i>cursiva</i>' }]);
      calRender(); await espera(500);
      const side = document.getElementById('cal-side');
      out.cal = { ejecutado: !!window.__smokeXss, img: side.querySelectorAll('img').length, b: side.querySelectorAll('b').length,
                  texto: side.textContent.includes('<b>negrita</b>') && side.textContent.includes('<i>cursiva</i>') };
    } finally { CAL_EVENTOS_ADMIN = eventos; CAL_MES = mes; calRender(); switchTab('breakeven'); }
    return out;
  });
  check(audSeg.scripts.length >= 4 && audSeg.scripts.every(s => s.huella && s.fija),
        'las librerías externas se cargan con versión exacta y huella', JSON.stringify(audSeg.scripts.filter(s => !(s.huella && s.fija))));
  check(!audSeg.cal.ejecutado && audSeg.cal.img === 0 && audSeg.cal.b === 0 && audSeg.cal.texto,
        'el panel del calendario escribe títulos y descripciones como texto, no como HTML', JSON.stringify(audSeg.cal));

  // ── Escenarios ────────────────────────────────────────────────────────────
  // Cada bono del mes se valúa con la cuenta de su calculadora y sólo cambia el
  // sendero: el cruce de los dos senderos tiene que dar lo mismo que las
  // calculadoras, y lo de afuera de la solapa no puede enterarse del escenario.
  console.log('\nEscenarios');
  const escn = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    if (!CER_PROJ.size && PROJ_INFLACION.length) projCalcularCER();
    // El CER rápido es el de projCalcularCER.
    const sv = { infl: PROJ_INFLACION, cer: CER_PROJ, ft: PROJ_FUENTE.tamar, st: _proySendero.tamar };
    PROJ_INFLACION = sv.infl.map(r => r.tipo === 'publicado' ? r : { ...r, infla: 2.5 });
    projCalcularCER();
    const ref = CER_PROJ;
    PROJ_INFLACION = sv.infl; CER_PROJ = sv.cer;
    const rap = escCerProj(2.5);
    let maxRel = 0, faltan = 0;
    ref.forEach((v, f) => { const w = rap.get(f); if (w == null) faltan++; else maxRel = Math.max(maxRel, Math.abs(w / v - 1)); });
    out.cer = { n: ref.size, faltan, maxRel, conDatos: ref.size > 0 };
    // escCon deja todo como estaba, aunque la cuenta falle.
    try { escCon({ ipc: 3, tamar: 40 }, () => { throw new Error('a propósito'); }); } catch (e) {}
    out.restaura = CER_PROJ === sv.cer && PROJ_INFLACION === sv.infl && PROJ_FUENTE.tamar === sv.ft && _proySendero.tamar === sv.st;
    const c = escCalcular();
    out.restaura = out.restaura && CER_PROJ === sv.cer && PROJ_INFLACION === sv.infl && PROJ_FUENTE.tamar === sv.ft && _proySendero.tamar === sv.st;
    out.n = c.ins.length;
    // Un dual va una sola vez, como dual.
    const tk = c.ins.map(x => x.ticker);
    out.repetidos = tk.filter((t, i) => tk.indexOf(t) !== i);
    out.dualesFuera = c.ins.filter(x => x.fam !== 'dual' && dualCombos('TAMAR').has(x.ticker)).map(x => x.ticker);
    // El cruce de los senderos contra las calculadoras.
    const nI = c.ejes.ipc.length - 1, nT = c.ejes.tamar.length - 1;
    out.distintos = []; out.comparados = 0;
    c.ins.forEach((x, k) => {
      const r = c.v[nI][nT][k];
      let calc = null;
      if (x.fam === 'tf') calc = x.b.tem;
      if (x.fam === 'cer') calc = cerEnrich(x.b).temProy;
      if (x.fam === 'tamar') calc = tamarVista(tamarEnrich(x.b)).tem;
      if (x.fam === 'dual') { const d = dualCalcular(x.b); calc = d.tea != null ? calcTEM(d.tea) : null; }
      if (x.fam === 'dlk') { const e = dlkEnrich(x.b); calc = e.tirPesos != null ? calcTEM(e.tirPesos) : null; }
      if (calc == null || !isFinite(calc)) return;
      out.comparados++;
      if (!r || Math.abs(r.tem - calc) > 1e-6) out.distintos.push(`${x.ticker}: ${r ? r.tem : null} vs ${calc}`);
    });
    // Fuera del sendero: un CER con 3% mensual contra projCalcularCER con 3%, y
    // un dual contra dualCalcular con el mismo escenario puesto.
    const iI = c.ejes.ipc.findIndex(v => v === 3), jT = c.ejes.tamar.findIndex(v => v === 25);
    const kc = c.ins.findIndex((x, k) => x.fam === 'cer' && c.v[0][0][k] && c.v[nI][0][k] && Math.abs(c.v[0][0][k].tem - c.v[nI - 1][0][k].tem) > 1e-4);
    if (kc >= 0 && iI >= 0) {
      PROJ_INFLACION = sv.infl.map(r => r.tipo === 'publicado' ? r : { ...r, infla: 3 });
      projCalcularCER();
      const t = cerEnrich(c.ins[kc].b).temProy;
      PROJ_INFLACION = sv.infl; CER_PROJ = sv.cer;
      out.cerFila = { ticker: c.ins[kc].ticker, dif: Math.abs(c.v[iI][0][kc].tem - t) };
      // Más inflación, más TEM.
      out.cerCrece = c.ejes.ipc.slice(0, nI).every((_, i) => i === 0 || c.v[i][0][kc].tem > c.v[i - 1][0][kc].tem);
    }
    const kd = c.ins.findIndex((x, k) => x.fam === 'dual' && c.v[0][0][k]);
    if (kd >= 0 && iI >= 0 && jT >= 0) {
      const d = escCon({ ipc: 3 }, () => escCon({ tamar: 25 }, () => dualCalcular(c.ins[kd].b)));
      out.dualCelda = { ticker: c.ins[kd].ticker, dif: d.tea != null && c.v[iI][jT][kd] ? Math.abs(c.v[iI][jT][kd].tem - calcTEM(d.tea)) : null };
    }
    const kt = c.ins.findIndex((x, k) => x.fam === 'tamar' && c.v[0][0][k] && c.v[0][nT - 1][k] && c.v[0][nT - 1][k].tem - c.v[0][0][k].tem > 1e-4);
    if (kt >= 0) out.tamarCrece = c.ejes.tamar.slice(0, nT).every((_, j) => j === 0 || c.v[0][j][kt].tem > c.v[0][j - 1][kt].tem);
    // La indiferencia: con esa inflación, el CER rinde lo mismo que su rival.
    c.meses = escMeses(c);
    const conInd = c.meses.map(g => ({ g, o: (escIndiferencias(c, g).cer || {}) })).find(z => z.o.vs && z.o.vs.valor != null);
    if (conInd) {
      const o = conInd.o, tem = escCon({ ipc: o.vs.valor, hasta: c.ins[o.k].vcto }, () => escValuar(c.ins[o.k]).tem);
      out.indif = { mes: conInd.g.mes, cer: o.ticker, rival: o.vs.ticker, dif: Math.abs(tem - c.v[nI][nT][o.vs.k].tem) };
    }
    // La solapa: desde Análisis, con la tabla, el mapa y el detalle.
    out.boton = !!document.querySelector('#nav-pesos .nav-menu #nav-escenarios');
    switchSection('pesos'); switchTab('escenarios');
    await espera(1500);
    out.visible = getComputedStyle(document.getElementById('page-escenarios')).display !== 'none';
    out.filas = document.querySelectorAll('#esc-tabla tbody tr').length;
    out.meses = ESC_CACHE ? ESC_CACHE.meses.length : -1;
    out.celdas = document.querySelectorAll('#esc-mapa [role=button]').length;
    out.detalle = /Con .*:/.test((document.querySelector('#esc-mapa') || {}).textContent || '');
    // Cambiar el sendero repinta solo, y prender una familia se guarda.
    const c0 = ESC_CACHE, fuente = PROJ_FUENTE.infla;
    proySetFuente('infla', fuente === 'rem' ? 'manual' : 'rem');
    await espera(700);
    out.repinta = ESC_CACHE !== c0;
    proySetFuente('infla', fuente);
    await espera(700);
    const dlk0 = escFamOn('dlk');
    escToggleFam('dlk');
    out.guarda = (JSON.parse(localStorage.getItem('bonosAR_escenarios_v1') || '{}').fams || {}).dlk === (dlk0 ? 0 : 1);
    escToggleFam('dlk');
    switchTab('cer');
    await espera(300);
    out.seEsconde = getComputedStyle(document.getElementById('page-escenarios')).display === 'none';
    switchTab('breakeven');
    return out;
  });
  check(escn.cer.conDatos && escn.cer.faltan === 0 && escn.cer.maxRel < 1e-12,
        'el CER con inflación constante de Escenarios es el mismo que arma Proyecciones, día por día', JSON.stringify(escn.cer));
  check(escn.restaura && !escn.repetidos.length && !escn.dualesFuera.length,
        'el escenario no se filtra afuera de la cuenta, y cada dual entra una sola vez, como dual',
        JSON.stringify({ restaura: escn.restaura, repetidos: escn.repetidos, dualesFuera: escn.dualesFuera }));
  check(escn.comparados > 0 && !escn.distintos.length,
        'con los dos senderos, cada bono rinde lo mismo que en su calculadora', JSON.stringify({ comparados: escn.comparados, distintos: escn.distintos.slice(0, 5) }));
  if (!escn.cerFila || !escn.dualCelda) omitir('Escenarios fuera del sendero', 'no hay un CER que dependa de la inflación o un dual con precio');
  else check(escn.cerFila.dif < 1e-6 && escn.dualCelda.dif != null && escn.dualCelda.dif < 1e-6 && escn.cerCrece && escn.tamarCrece !== false,
             'fuera del sendero, el CER y el dual dan lo mismo que sus calculadoras con ese escenario, y más inflación o más TAMAR rinden más',
             JSON.stringify({ cer: escn.cerFila, dual: escn.dualCelda, cerCrece: escn.cerCrece, tamarCrece: escn.tamarCrece }));
  if (!escn.indif) omitir('la inflación de indiferencia', 'ningún mes tiene un CER que dependa de la inflación y un rival');
  else check(escn.indif.dif < 1e-3, 'con la inflación de indiferencia, el CER rinde lo mismo que su rival', JSON.stringify(escn.indif));
  check(escn.boton && escn.visible && escn.filas === escn.meses && escn.meses > 0 && escn.celdas > 0 && escn.detalle && escn.seEsconde,
        'la solapa Escenarios se abre desde Análisis con la tabla por vencimiento, el mapa y el detalle, y se esconde al cambiar de solapa',
        JSON.stringify({ boton: escn.boton, visible: escn.visible, filas: escn.filas, meses: escn.meses, celdas: escn.celdas, detalle: escn.detalle, seEsconde: escn.seEsconde }));
  check(escn.repinta && escn.guarda, 'Escenarios se repinta solo al cambiar un sendero y guarda las familias elegidas',
        JSON.stringify({ repinta: escn.repinta, guarda: escn.guarda }));

  // ── Calculadoras: subsolapas, panel de abajo y columnas ──────────────────
  // Una fila para pasar de una calculadora a otra con un clic; abajo, la curva
  // o los forwards entre los mismos bonos del gráfico, achicable a una tira que
  // queda a la vista; y las columnas de la tabla a elección. Todo se guarda.
  console.log('\nCalculadoras: subsolapas, panel y columnas');
  const cvista = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, lsAntes = localStorage.getItem(CALC_LS), ancAntes = localStorage.getItem('bonosAR_fwd_anchos_v1');
    // Arrastrar el borde de un título, con eventos del mouse
    const arrastrar = (th, dx) => {
      const h = th.querySelector('.anc-borde');
      if (!h) return false;
      const x = h.getBoundingClientRect().right - 2;
      h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, button: 0 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x + dx }));
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x + dx }));
      return true;
    };
    const ancho = el => Math.round(el.getBoundingClientRect().width);
    // La escala de la matriz: el forward más bajo en rojo, el más alto en verde y
    // la diagonal en azul. Las tres primeras columnas son ticker, precio y plazo.
    const escala = id => {
      const filas = [...document.querySelectorAll('#' + id + ' tbody tr')], celdas = [];
      let diag = null;
      filas.forEach((tr, i) => {
        const tds = [...tr.children];
        if (i === 0 && tds[3]) diag = getComputedStyle(tds[3]).backgroundColor;
        tds.slice(4 + i).forEach(td => { const v = parseFloat(td.textContent); if (isFinite(v)) celdas.push({ v, bg: getComputedStyle(td).backgroundColor }); });
      });
      if (celdas.length < 2) return null;
      celdas.sort((a, b) => a.v - b.v);
      return { diag, min: celdas[0].bg, max: celdas[celdas.length - 1].bg, n: celdas.length };
    };
    try {
      switchSection('pesos'); switchTab('cer'); await espera(1500);
      const nav = [...document.querySelectorAll('#page-cer .calc-nav button')];
      out.navPesos = nav.map(b => b.textContent).join('|') + ' · ' + (nav.find(b => b.getAttribute('aria-current')) || {}).textContent;
      nav[0].click(); await espera(1200);
      out.irTF = currentTab === 'lecap' && !!document.querySelector('#lecap-workspace .calc-nav button[aria-current]');
      // Forwards en CER, con los bonos del gráfico
      switchTab('cer'); await espera(1200);
      calcPanelVista('cer', 'fwd'); await espera(300);
      out.escCER = escala('calc-fwd-cer');
      // Ancho en la matriz: las columnas de la matriz van todas con el mismo
      const thsM = () => [...document.querySelectorAll('#calc-fwd-cer thead th')];
      if (thsM().length > 5) {
        const m0 = ancho(thsM()[4]);
        arrastrar(thsM()[4], -15); await espera(100);
        calcFwdRender('cer'); await espera(100);
        const ws = thsM().slice(3).map(ancho);
        out.anchosFwd = { m0, m1: ws[1], iguales: ws.every(w => Math.abs(w - ws[0]) <= 1), guardado: (fwdAnchosTodo()['calc-fwd-cer'] || {})._mat };
        thsM()[4].querySelector('.anc-borde').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await espera(100);
        out.anchosFwd.vuelve = !fwdAnchosTodo()['calc-fwd-cer'] && !document.querySelector('#calc-fwd-cer table').classList.contains('anc-fijo');
      }
      const cab = () => [...document.querySelectorAll('#calc-fwd-cer thead th')].map(t => t.textContent);
      const antes = cab(), saco = antes[3];
      calcExcluir('cer', saco, true); await espera(400);
      out.fwd = { filas: document.querySelectorAll('#calc-fwd-cer tbody tr').length, sinElSacado: !cab().includes(saco),
        grafico: getComputedStyle(calcPanelGrafico(document.getElementById('cer-chart-area'))).display };
      calcExcluir('cer', saco, false); await espera(300);
      // El precio se edita desde la matriz y es el de la tabla
      const celdaPx = document.querySelector('#calc-fwd-cer td[data-px]');
      if (celdaPx) {
        const tk = celdaPx.dataset.px, i = CER_BONDS.findIndex(b => b.ticker === tk), orig = CER_BONDS[i];
        celdaPx.click();
        const inp = celdaPx.querySelector('input.calc-fwd-px');
        const nuevo = +(orig.precio * 1.01).toFixed(2);
        if (inp) { inp.value = String(nuevo); inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }
        await espera(300);
        const filaT = [...document.querySelectorAll('#cer-table-body tr')].find(tr => tr.querySelector('.c-ticker') && tr.querySelector('.c-ticker').textContent === tk);
        const pxM = document.querySelector(`#calc-fwd-cer td[data-px="${tk}"]`);
        out.fwd.edita = { input: !!inp, bono: CER_BONDS[i].precio === nuevo && CER_BONDS[i].manualOverride === true,
          tabla: !!filaT && filaT.textContent.includes(fmtPx(nuevo)) && !/\$/.test(filaT.textContent), matriz: !!pxM && pxM.textContent.trim() === fmtPx(nuevo) };
        // Escape no cambia nada
        const pxM2 = document.querySelector(`#calc-fwd-cer td[data-px="${tk}"]`);
        pxM2.click();
        const inp2 = pxM2.querySelector('input.calc-fwd-px');
        if (inp2) { inp2.value = '1'; inp2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }
        await espera(200);
        out.fwd.edita.escape = CER_BONDS[i].precio === nuevo;
        CER_BONDS[i] = orig; savePortfolio(); CER_DATA = CER_BONDS.map(cerEnrich); cerRenderTable(); cerRenderTabChart();
      }
      calcPanelVista('cer', 'curva'); await espera(200);
      // Achicar: la tira queda arriba de la barra de estado y vuelve con un clic
      calcPanelMin('cer', true); await espera(300);
      const area = document.getElementById('cer-chart-area'), tira = area.querySelector('.calc-min-bar').getBoundingClientRect();
      const sb = [...document.querySelectorAll('.status-bar')].find(x => x.offsetHeight > 0);
      out.min = { alto: Math.round(area.getBoundingClientRect().height), visible: tira.height > 10 && (!sb || tira.top < sb.getBoundingClientRect().top) };
      area.querySelector('.calc-min-bar').click(); await espera(300);
      out.min.vuelve = Math.round(area.getBoundingClientRect().height);
      // Columnas: Spread fuera y de vuelta
      calcColsVer('cer', 'Spread', false); await espera(100);
      const th = [...document.querySelectorAll('#cer-left-pane thead th')].find(t => /Spread/.test(t.textContent));
      out.cols = { fuera: getComputedStyle(th).display === 'none', guardado: calcEstado('cer').cols.includes('Spread'), boton: !!document.querySelector('#calc-cols-cer .msel-btn') };
      calcColsVer('cer', 'Spread', true); await espera(100);
      out.cols.vuelve = getComputedStyle(th).display !== 'none';
      // Orden: TIR real antes que el precio, con las filas que se vuelven a armar
      const thsCER = () => [...document.getElementById('cer-table-body').closest('table').querySelectorAll('thead th')];
      const cabCER = () => thsCER().map(calcClaveTh);
      const natural = cabCER();
      calcColsMoverA('cer', 'TIR real', 'Precio $', true); await espera(100);
      const movida = cabCER();
      cerRenderTable(); await espera(100);
      const fila1 = document.querySelector('#cer-table-body tr');
      const iTir = movida.indexOf('TIR real'), iPx = movida.indexOf('Precio $');
      out.orden = { natural: natural.join('|'), movida: movida.join('|'), guardado: calcEstado('cer').orden.join('|'),
        filaTir: fila1 && fila1.children[iTir] ? /%$/.test(fila1.children[iTir].textContent.trim()) : null,
        filaPx: fila1 && fila1.children[iPx] ? /^\d/.test(fila1.children[iPx].textContent.trim()) : null };
      // Escondida y movida a la vez: se esconde la que corresponde
      calcColsVer('cer', 'Spread', false); await espera(100);
      const thS = thsCER().find(x => calcClaveTh(x) === 'Spread');
      out.orden.ocultaBien = getComputedStyle(thS).display === 'none' && thsCER().filter(x => getComputedStyle(x).display === 'none').length === 1;
      calcColsVer('cer', 'Spread', true);
      calcColsMover('cer', 'TIR real', 1); await espera(100);
      out.orden.flecha = cabCER().indexOf('TIR real') === iTir + 1;
      calcColsOrdenOriginal('cer'); await espera(100);
      out.orden.vuelve = cabCER().join('|') === natural.join('|');
      // Ancho de una columna de la tabla: se arrastra, se guarda, sobrevive a
      // que la tabla se vuelva a armar y vuelve con "Anchos originales"
      const thSp = () => thsCER().find(x => calcClaveTh(x) === 'Spread');
      const w0 = ancho(thSp());
      const pudo = arrastrar(thSp(), 40); await espera(100);
      const w1 = ancho(thSp());
      cerRenderTable(); await espera(150);
      const tablaCER = document.getElementById('cer-table-body').closest('table');
      out.anchos = { pudo, w0, w1, guardado: calcEstado('cer').anchos.Spread, fijo: tablaCER.classList.contains('anc-fijo'),
        sigue: ancho(thSp()), celda: ancho(document.querySelector('#cer-table-body tr').children[thsCER().indexOf(thSp())]) };
      calcAnchosOriginales('cer'); await espera(100);
      out.anchos.vuelve = !tablaCER.classList.contains('anc-fijo') && !Object.keys(calcEstado('cer').anchos).length;
      // La curva al costado: a la derecha de la tabla, a toda la altura, y vuelve abajo
      const areaC = document.getElementById('cer-chart-area');
      calcLado('cer', true); await espera(300);
      const envL = areaC.parentElement, wL = envL.firstElementChild;
      out.lado = { env: envL.classList.contains('calc-lado'), costado: areaC.getBoundingClientRect().left >= wL.getBoundingClientRect().right - 2,
        alto: Math.round(areaC.getBoundingClientRect().height), altoTabla: Math.round(wL.getBoundingClientRect().height),
        boton: (areaC.querySelector('.calc-lado-btn') || {}).textContent, guardado: calcEstado('cer').lado };
      calcLado('cer', false); await espera(300);
      // Curva y forwards a la vez: abajo, uno al lado del otro; al costado, uno arriba del otro
      calcPanelVista('cer', 'ambos'); await espera(400);
      const gA = () => calcPanelGrafico(areaC).getBoundingClientRect(), fA = () => areaC.querySelector('.calc-fwd').getBoundingClientRect();
      out.ambos = { abajo: fA().left >= gA().right - 1 && Math.abs(fA().top - gA().top) <= 2 && gA().width > 100, filas: document.querySelectorAll('#calc-fwd-cer tbody tr').length };
      calcPanelParte('cer', 0.3); await espera(100);
      out.ambos.parte = Math.abs(gA().width / areaC.querySelector('.calc-cuerpo').getBoundingClientRect().width - 0.3) < 0.03;
      // Con la curva tirada hasta el borde, los forwards guardan su piso: 440 px
      // de ancho abajo, 220 px de alto al costado
      const cuA = () => areaC.querySelector('.calc-cuerpo').getBoundingClientRect();
      calcPanelParte('cer', 0.85); await espera(100);
      out.ambos.piso = cuA().width < 760 || fA().width >= 438;
      calcLado('cer', true); await espera(400);
      out.ambos.costado = fA().top >= gA().bottom - 1 && Math.abs(fA().left - gA().left) <= 2;
      calcPanelParte('cer', 0.85); await espera(100);
      out.ambos.pisoAlto = cuA().height < 500 || fA().height >= 218;
      // Invertido: al costado, los forwards arriba; abajo, a la izquierda. El
      // botón sólo está con los dos a la vista.
      const ib = () => areaC.querySelector('.calc-inv-btn');
      calcPanelParte('cer', 0.5); calcInvertir('cer', true); await espera(300);
      const seVe = () => getComputedStyle(ib()).display !== 'none' && ib().getBoundingClientRect().width > 0;
      out.inv = { arriba: gA().top >= fA().bottom - 1, textoCostado: ib().textContent, veCostado: seVe() };
      calcLado('cer', false); await espera(400);
      out.inv.izquierda = gA().left >= fA().right - 1;
      out.inv.veAbajo = seVe();
      out.inv.texto = ib().textContent;
      out.inv.guardado = calcEstado('cer').inv === true;
      // Un precio de la tabla se ve en la matriz con los dos a la vista
      const tdP = document.querySelector('#calc-fwd-cer td[data-px]');
      if (tdP) {
        const tk = tdP.dataset.px, i = CER_BONDS.findIndex(x => x.ticker === tk), orig = CER_BONDS[i], nuevo = +(orig.precio * 1.01).toFixed(2);
        cerFijarPrecio(tk, nuevo); await espera(400);
        const td2 = document.querySelector(`#calc-fwd-cer td[data-px="${tk}"]`);
        out.inv.sigue = !!td2 && td2.textContent.trim() === fmtPx(nuevo);
        CER_BONDS[i] = orig; savePortfolio(); CER_DATA = CER_BONDS.map(cerEnrich); cerRenderTable(); cerRenderTabChart();
      }
      calcInvertir('cer', false); await espera(300);
      out.inv.vuelve = fA().left >= gA().right - 1 && calcEstado('cer').inv === false;
      calcPanelVista('cer', 'curva'); await espera(200);
      out.inv.oculto = getComputedStyle(ib()).display === 'none';
      calcLado('cer', false); calcPanelVista('cer', 'curva'); await espera(200);
      out.ambos.vuelve = getComputedStyle(areaC.querySelector('.calc-fwd')).display === 'none' && getComputedStyle(calcPanelGrafico(areaC)).display !== 'none';
      out.lado.vuelve = !document.querySelector('#page-cer .calc-lado') && areaC.getBoundingClientRect().top >= document.getElementById('cer-table-body').closest('.table-scroll').getBoundingClientRect().bottom - 2;
      // La variación, en su columna al lado del precio
      const fv = document.querySelector('#cer-table-body tr');
      out.orden.var = natural[natural.indexOf('Precio $') + 1] === 'Var%' && !!fv && !/%/.test(fv.children[natural.indexOf('Precio $')].textContent);
      // TAMAR: los duales, en su propia matriz abajo, fuera de la de arriba
      switchTab('tamar'); await espera(1200);
      calcPanelVista('tamar', 'fwd'); await espera(400);
      const duales = dualCombos('TAMAR');
      const cabM = id => [...document.querySelectorAll(`#${id} thead th`)].slice(3).map(x => x.textContent.trim());
      const conPrecio = [...duales.entries()].filter(([tk, c]) => c === 'cer' && TAMAR_BONDS.some(b => b.ticker === tk && b.precio > 0 && b.vcto > hoyAR())).length;
      out.duales = { conPrecio, matriz: cabM('calc-fwd-tamar-dual-cer'), arriba: cabM('calc-fwd-tamar').filter(tk => duales.has(tk)),
        titulo: ((document.querySelector('#calc-fwd-tamar-duales .calc-fwd-sub') || {}).textContent || '').slice(0, 40) };
      calcPanelVista('tamar', 'curva');
      // Tasa fija: los forwards siguen la tasa del gráfico sin tocar la solapa Forwards
      switchTab('lecap'); await espera(1200);
      const fm = fwdMode, cm = chartMode;
      chartMode = 'tem'; calcPanelVista('lecap', 'fwd'); await espera(300);
      const celda = document.querySelector('#calc-fwd-lecap tbody tr td:nth-child(4)');
      const esquina = document.querySelector('#calc-fwd-lecap thead th');
      out.tf = { tem: celda ? celda.textContent : null, fwdMode: fwdMode === fm, esquina: esquina ? esquina.textContent : null };
      // Los dos TY30P (al put y al vencimiento) entran, por duration y con su precio editable
      const cup = tfcVariantes().filter(v => v.precio > 0 && isFinite(v.tem) && v.durDias > 0).map(v => v.ticker);
      const filasTF = [...document.querySelectorAll('#calc-fwd-lecap tbody tr')];
      const anios = filasTF.map(tr => parseFloat(tr.children[2].textContent));
      out.tfCupon = { cup, filas: filasTF.map(tr => tr.children[0].textContent.trim()), ordenado: anios.every((a, i) => i === 0 || a >= anios[i - 1]),
        editable: cup.every(tk => { const tr = filasTF.find(r => r.children[0].textContent.trim() === tk); return !!tr && tr.children[1].hasAttribute('onclick') && tr.children[1].dataset.px === tk; }),
        tasa: cup.every(tk => { const tr = filasTF.find(r => r.children[0].textContent.trim() === tk); const i = tr ? filasTF.indexOf(tr) : -1; return i >= 0 && /%$/.test(tr.children[3 + i].textContent); }) };
      chartMode = cm; calcPanelVista('lecap', 'curva');
      // Dólares: las subsolapas van en la barra de arriba
      switchSection('usd'); switchUsdTab('usd-bonares'); await espera(1500);
      const navU = [...document.querySelectorAll('#page-usd-bonares .calc-nav button')];
      out.navUsd = navU.map(b => b.textContent).join('|');
      calcPanelVista('usd-bonares', 'fwd'); await espera(400);
      out.fwdUsd = document.querySelectorAll('#calc-fwd-usd-bonares tbody tr').length;
      // Dólares: el precio de la matriz es el de la tabla, aunque la solapa Forwards tenga uno a mano
      const pxU = document.querySelector('#calc-fwd-usd-bonares td[data-px]');
      if (pxU) {
        const tk = pxU.dataset.px, b = BON_BONDS.find(x => x.ticker === tk);
        const guard = { lastPrecio: b.lastPrecio, lastPrecioDisplay: b.lastPrecioDisplay, manualOverride: b.manualOverride, lastPrecioCierre: b.lastPrecioCierre, lastPrecioMEP: b.lastPrecioMEP };
        const ovAntes = usdFwdPxOverrides; usdFwdPxOverrides = { [tk]: 1 };
        calcFwdRender('usd-bonares');
        const ignora = parseFloat(document.querySelector(`#calc-fwd-usd-bonares td[data-px="${tk}"]`).textContent) !== 1;
        usdFwdPxOverrides = ovAntes;
        const nuevo = +(b.lastPrecio * 1.01).toFixed(2);
        document.querySelector(`#calc-fwd-usd-bonares td[data-px="${tk}"]`).click();
        const inp = document.querySelector('#calc-fwd-usd-bonares input.calc-fwd-px');
        if (inp) { inp.value = String(nuevo); inp.dispatchEvent(new FocusEvent('blur')); }
        await espera(300);
        out.fwdUsdEdita = { ignora, input: !!inp, bono: b.lastPrecio === nuevo && b.manualOverride === true,
          matriz: (document.querySelector(`#calc-fwd-usd-bonares td[data-px="${tk}"]`) || {}).textContent === nuevo.toFixed(2) };
        Object.assign(b, guard); bonSave(); bonRenderSummaryRows();
      }
      out.escUSD = escala('calc-fwd-usd-bonares');
      calcPanelVista('usd-bonares', 'curva');
      navU[1].click(); await espera(800);
      out.irGlo = currentUsdTab === 'usd-globales';
      switchSection('pesos'); switchTab('breakeven');
    } finally {
      if (lsAntes == null) localStorage.removeItem(CALC_LS); else localStorage.setItem(CALC_LS, lsAntes);
      if (ancAntes == null) localStorage.removeItem('bonosAR_fwd_anchos_v1'); else localStorage.setItem('bonosAR_fwd_anchos_v1', ancAntes);
    }
    return out;
  });
  check(cvista.navPesos === 'Tasa fija|CER|TAMAR|DLK|Sint. ARS|Sint. USD|RUN|Px Cierre|Descuento|FX · CER' && cvista.irTF
        && cvista.navUsd === 'Bonares|Globales|Bopreales|Equivalencias|Sint. USD|Descuento|FX' && cvista.irGlo,
        'cada calculadora tiene las subsolapas de su sección, marca la abierta y lleva a la otra con un clic', JSON.stringify(cvista));
  check(cvista.fwd && cvista.fwd.filas >= 3 && cvista.fwd.sinElSacado && cvista.fwd.grafico === 'none' && cvista.fwdUsd >= 3
        && cvista.tf && /%$/.test(cvista.tf.tem || '') && cvista.tf.fwdMode && cvista.tf.esquina === 'TEM',
        'abajo se cambia la curva por los forwards entre los mismos bonos del gráfico, en pesos y en dólares, sin tocar la solapa Forwards',
        JSON.stringify({ fwd: cvista.fwd, fwdUsd: cvista.fwdUsd, tf: cvista.tf }));
  const escOk = e => !e || (e.diag === 'rgb(0, 32, 96)' && e.min === 'rgb(248, 105, 107)' && e.max === 'rgb(99, 190, 123)');
  if (!cvista.escCER && !cvista.escUSD) omitir('escala de los forwards', 'sin forwards suficientes');
  else check(escOk(cvista.escCER) && escOk(cvista.escUSD),
        'los forwards van de rojo (el más bajo) a verde (el más alto) por la mediana en amarillo, con la diagonal en azul, en pesos y en dólares',
        JSON.stringify({ cer: cvista.escCER, usd: cvista.escUSD }));
  // La escala de las columnas de tasas: la misma en todas las calculadoras.
  console.log('\nEscala de colores de las calculadoras');
  const esc3 = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const col = (tb, i) => {
      const c = [...document.querySelectorAll('#' + tb + ' tr')].map(tr => tr.children[i]).filter(Boolean)
        .map(td => { const el = td.querySelector('.cv') || td; return { v: parseFloat(el.textContent), bg: getComputedStyle(el).backgroundColor }; })
        .filter(x => isFinite(x.v)).sort((a, b) => a.v - b.v);
      return c.length >= 3 ? { n: c.length, min: c[0].bg, max: c[c.length - 1].bg } : null;
    };
    const out = {}, e = escala3([1, 2, 3]);
    out.f = { rojo: escala3Estilo(1, e), amarillo: escala3Estilo(2, e), verde: escala3Estilo(3, e), fuera: escala3Estilo(9, e), nada: escala3Estilo(null, e) };
    // La columna por su título, no por su lugar: así una columna nueva no corre la prueba.
    const iCol = (tb, nombre) => [...document.getElementById(tb).closest('table').querySelectorAll('thead th')]
      .findIndex(th => { const t = th.textContent.replace(/[↑↓▲▼]/g, '').trim(); return nombre instanceof RegExp ? nombre.test(t) : t === nombre; });
    switchSection('pesos');
    for (const [tab, tb, i] of [['lecap', 'table-body', 10], ['cer', 'cer-table-body', 'TIR real'], ['tamar', 'tamar-table-body', 'TIR'], ['dlk', 'dlk-table-body', /^TIR( |$)/]]) {
      switchTab(tab); await espera(1200); out[tab] = col(tb, typeof i === 'number' ? i : iCol(tb, i));
      if (tab === 'tamar') {
        const f1 = document.querySelector('#tamar-table-body tr');
        out.tamarDec = !!f1 && ['Margen TNA', 'TIR', 'TNA', 'TEM'].map(n => iCol(tb, n)).every(j => j >= 0 && /^-?\d+\.\d\d%$/.test(f1.children[j].textContent.trim()));
      }
    }
    switchSection('usd'); switchUsdTab('usd-bonares'); await espera(1500); out.bon = col('bon-summary-tbody', 8);
    switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(/248,105,107/.test(esc3.f.rojo) && /255,235,132/.test(esc3.f.amarillo) && /99,190,123/.test(esc3.f.verde) && esc3.f.fuera === esc3.f.verde && esc3.f.nada === '',
        'la escala va de rojo en el mínimo a verde en el máximo, por amarillo en la mediana', JSON.stringify(esc3.f));
  check(esc3.tamarDec, 'en la tabla de TAMAR las tasas van con dos decimales', JSON.stringify(esc3.tamarDec));
  const tablas3 = ['lecap', 'cer', 'tamar', 'dlk', 'bon'].filter(k => esc3[k]);
  if (!tablas3.length) omitir('escala en las tablas de las calculadoras', 'sin precios');
  else check(tablas3.every(k => esc3[k].min === 'rgb(248, 105, 107)' && esc3[k].max === 'rgb(99, 190, 123)'),
        'en las calculadoras de pesos y de dólares la TIR más baja va en rojo y la más alta en verde',
        JSON.stringify(Object.fromEntries(['lecap', 'cer', 'tamar', 'dlk', 'bon'].map(k => [k, esc3[k]]))));

  const ed = (cvista.fwd || {}).edita, edU = cvista.fwdUsdEdita;
  if (!ed || !edU) omitir('editar el precio desde los forwards', 'sin precios en la matriz');
  else check(ed.input && ed.bono && ed.tabla && ed.matriz && ed.escape && edU.ignora && edU.input && edU.bono && edU.matriz,
        'el precio se edita desde la matriz de forwards, en pesos y en dólares, y es el mismo de la tabla; Escape no cambia nada',
        JSON.stringify({ pesos: ed, dolares: edU }));
  check(cvista.min && cvista.min.alto <= 50 && cvista.min.visible && cvista.min.vuelve > 100,
        'el panel de abajo se achica a una tira que queda a la vista y vuelve con un clic', JSON.stringify(cvista.min));
  check(cvista.cols && cvista.cols.fuera && cvista.cols.guardado && cvista.cols.boton && cvista.cols.vuelve,
        'las columnas de la tabla se eligen a mano y se guardan', JSON.stringify(cvista.cols));
  const an = cvista.anchos || {}, anF = cvista.anchosFwd;
  check(an.pudo && Math.abs(an.w1 - an.w0 - 40) <= 2 && Math.abs(an.guardado - an.w1) <= 1 && an.fijo && Math.abs(an.sigue - an.w1) <= 1
        && Math.abs(an.celda - an.w1) <= 1 && an.vuelve,
        'el ancho de una columna de la tabla se arrastra, se guarda, sigue cuando la tabla se vuelve a armar y vuelve al original', JSON.stringify(an));
  if (!anF) omitir('ancho de las columnas de la matriz de forwards', 'menos de tres bonos');
  else check(Math.abs(anF.m1 - (anF.m0 - 15)) <= 2 && anF.iguales && Math.abs(anF.guardado - anF.m1) <= 1 && anF.vuelve,
        'en la matriz de forwards las columnas van con el mismo ancho, que se arrastra, se guarda y vuelve con doble clic', JSON.stringify(anF));
  const tcu = cvista.tfCupon;
  if (!tcu || !tcu.cup.length) omitir('los bonos con cupón en los forwards de tasa fija', 'el TY30P sin precio');
  else check(tcu.cup.every(tk => tcu.filas.includes(tk)) && tcu.ordenado && tcu.editable && tcu.tasa,
        'los forwards de tasa fija suman el TY30P al put y al vencimiento, por duration y con su precio editable', JSON.stringify(tcu));
  const am = cvista.ambos || {};
  check(am.abajo && am.filas >= 3 && am.parte && am.costado && am.vuelve,
        'curva y forwards a la vez: abajo uno al lado del otro, al costado uno arriba del otro, con el reparto a elección', JSON.stringify(am));
  check(am.piso && am.pisoAlto, 'con la curva tirada hasta el borde, los forwards no se esconden: 440 px de ancho abajo, 220 px de alto al costado', JSON.stringify(am));
  const inv = cvista.inv || {};
  check(inv.arriba && inv.izquierda && inv.guardado && inv.vuelve && inv.oculto && inv.veCostado && inv.veAbajo && /⇅/.test(inv.textoCostado || '') && /⇄/.test(inv.texto || ''),
        'curva y forwards se invierten: los forwards arriba o a la izquierda, se guarda y vuelve', JSON.stringify(inv));
  check(inv.sigue === true, 'con la curva y los forwards a la vez, un precio de la tabla se ve en la matriz', JSON.stringify(inv));
  // Un refresco de precios llega a la matriz de forwards de cada calculadora,
  // se esté mirando o no: es la misma lista que la tabla. Hasta el 26/11/2026
  // la de CER, la de TAMAR y la de los Bonares se quedaban con el precio
  // anterior. Se simula con data912 devolviendo un bono de cada una 1% arriba.
  const refr = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const num = s => { s = String(s || '').replace(/[^\d,.\-]/g, ''); if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.'); return parseFloat(s); };
    const calcs = [['lecap', 'fwd'], ['cer', 'ambos'], ['tamar', 'fwd'], ['dlk', 'ambos'], ['usd-bonares', 'fwd']];
    const ini = {}, out = {};
    const orig = fetchData912;
    try {
      for (const [k, v] of calcs) {
        if (CALC_DEF[k].sec === 'usd') { switchSection('usd'); switchUsdTab(k); } else { switchSection('pesos'); switchTab(k); }
        await espera(1200);
        calcPanelVista(k, v); await espera(300);
        const td = document.querySelector(`#calc-fwd-${k} td[data-px]`);
        if (td) ini[k] = { tk: td.dataset.px, p0: calcFwdPrecio(CALC_DEF[k].fwd, td.dataset.px) };
      }
      switchSection('pesos'); switchTab('breakeven'); await espera(300);
      const tks = Object.values(ini).map(x => x.tk);
      fetchData912 = async (...a) => (await orig(...a)).map(x => tks.some(t => x.symbol === t || x.symbol === t + 'D' || x.symbol === t + 'C')
        ? { ...x, c: x.c > 0 ? x.c * 1.01 : x.c, px_bid: x.px_bid > 0 ? x.px_bid * 1.01 : x.px_bid, px_ask: x.px_ask > 0 ? x.px_ask * 1.01 : x.px_ask } : x);
      await fetchAllPrices(true); await espera(2500);
      for (const [k] of calcs) {
        const I = ini[k];
        if (!I) { out[k] = null; continue; }
        const td = document.querySelector(`#calc-fwd-${k} td[data-px="${I.tk}"]`), p1 = calcFwdPrecio(CALC_DEF[k].fwd, I.tk);
        out[k] = { tk: I.tk, cambio: Math.abs(p1 / I.p0 - 1.01) < 0.002, sigue: !!td && Math.abs(num(td.textContent) - p1) < 0.006 * Math.max(1, p1 / 100), celda: td && td.textContent.trim(), p1 };
      }
    } catch (e) { out.err = e.message; }
    finally {
      fetchData912 = orig;
      calcs.forEach(([k]) => calcPanelVista(k, 'curva'));
      try { await fetchAllPrices(true); } catch (e) {}
      await espera(2000);
    }
    return out;
  });
  const rv = Object.entries(refr).filter(([k]) => k !== 'err');
  check(!refr.err && rv.length === 5 && rv.filter(([, x]) => x).length >= 4 && rv.every(([, x]) => !x || (x.cambio && x.sigue)),
        'un refresco de precios llega a la matriz de forwards de cada calculadora (TF, CER, TAMAR, DLK, Bonares), aunque no se esté mirando', JSON.stringify(refr));
  const la = cvista.lado || {};
  check(la.env && la.costado && Math.abs(la.alto - la.altoTabla) <= 2 && /abajo/.test(la.boton || '') && la.guardado && la.vuelve,
        'la curva va al costado de la tabla, a toda la altura, y vuelve abajo', JSON.stringify(la));
  const du = cvista.duales || {};
  if (!(du.conPrecio >= 2)) omitir('matriz de los duales en TAMAR', 'menos de dos duales TAMAR/CER con precio');
  else check(du.matriz.length === du.conPrecio && !du.arriba.length && /Duales TAMAR\/CER/.test(du.titulo),
        'en TAMAR los duales tienen su matriz de forwards abajo, y no entran en la de arriba', JSON.stringify(du));
  const ord = cvista.orden || {};
  check(ord.movida && ord.movida !== ord.natural && ord.movida.indexOf('TIR real') < ord.movida.indexOf('Precio $') && ord.guardado
        && ord.filaTir === true && ord.filaPx === true && ord.ocultaBien && ord.flecha && ord.vuelve,
        'el orden de las columnas se cambia, se guarda, vale para las filas que se vuelven a armar y vuelve al original', JSON.stringify(ord));
  check(ord.var === true, 'la variación del día va en su columna, al lado del precio', JSON.stringify(ord));

  // PX cierre, tasa del cierre y PX equivalente en las siete calculadoras; la
  // solapa Descuento en las dos secciones. Con un archivo de prueba, para que
  // las cuentas se puedan verificar contra la fórmula cerrada.
  console.log('\nCierre anterior y Descuento');
  const cant = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, COLS = ['PX CIERRE', 'TASA CIERRE', 'PX EQUIV. HOY'];
    const cab = sel => { const t = document.querySelector(sel); return t ? [...t.querySelectorAll('thead tr:last-child th')].map(th => calcClaveTh(th).toUpperCase()) : null; };
    const tiene = c => !!c && COLS.every(x => c.includes(x));
    const celdas = (sel, tk) => {
      const t = document.querySelector(sel), c = cab(sel);
      if (!t || !c) return null;
      const tr = [...t.querySelectorAll('tbody tr')].find(x => x.children[0] && x.children[0].textContent.includes(tk));
      if (!tr) return null;
      const i = c.indexOf('PX CIERRE');
      return [...tr.children].slice(i, i + 3).map(td => td.textContent.trim());
    };
    const cerca = (a, b, tol) => a != null && b != null && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
    const rArch = CANT.r, ultAntes = { ...CANT_ULT }, cauArs = CAUCION_ARS, cauUsd = CAUCION_USD;
    const descAntes = JSON.stringify(DESC), bcraAntes = { ...DESC_BCRA };
    try {
      switchSection('pesos'); switchTab('lecap'); await espera(800);
      const ant = cantRuedaAnt(), m = new Map();
      const lec = DATA.find(r => r.dias > 30 && r.precio > 0);
      const cer = (CER_DATA || []).find(r => r.dias > 60 && r.precio > 0);
      const tam = (TAMAR_DATA || []).find(r => r.dias > 60 && r.precio > 0);
      const bon = usdCurrency === 'MEP' ? (BON_BONDS || []).find(b => b.lastPrecio > 0 && b.vencimiento > hoyAR() && EQUIV_DATA.some(e => e.ticker === b.ticker)) : null;
      if (lec) m.set('TF|' + lec.ticker, +(lec.precio * 0.998).toFixed(3));
      if (cer) m.set('CER|' + cer.ticker, +(cer.precio * 0.995).toFixed(2));
      if (tam) m.set('TAMAR|' + tam.ticker, +(tam.precio * 0.997).toFixed(2));
      if (bon) m.set('BON|' + bon.ticker, +(bon.lastPrecio * 0.99).toFixed(2));
      CANT.r = { fecha: ant, m }; CANT_MEMO = {};
      renderTable(); await espera(200);
      out.cab = { tf: tiene(cab('#left-pane .table-scroll > table')), tfc: !document.querySelector('#tfc-wrap table') || tiene(cab('#tfc-wrap table')) };
      // Tasa fija: la TIR del cierre a t+1 de esa rueda y el precio que la rinde hoy a t+1
      if (lec) {
        const x = cantFila('tf', DATA.find(r => r.ticker === lec.ticker) || lec), px = m.get('TF|' + lec.ticker);
        const vc = parseDate(lec.vcto), dC = diasAlPago(x.liqC, vc), dH = diasAlPago(x.liqH, vc), vf = lec.vf;
        const tirC = (Math.pow(vf / px, 365 / dC) - 1) * 100;
        const eq = px * Math.pow(1 + tirC / 100, (dC - dH) / 365);
        const c = celdas('#left-pane .table-scroll > table', lec.ticker);
        out.tf = { px: x.px === px, archivo: x.ci.fuente === 'archivo' && x.ci.fecha === ant, tasa: cerca(x.tasa, tirC, 1e-9), eq: cerca(x.eq, eq, 1e-9),
          liq: fmtDate(x.liqC) === fmtDate(addHabiles(parseDate(ant), 1)) && fmtDate(x.liqH) === fmtDate(addHabiles(parseDate(hoyAR()), 1)),
          celdas: !!c && c[0] === fmtPx(px) && c[1] === fmtP2(x.tasa) && c[2] === cantPx2(x.eq) && /^[\d.]+,\d{2}$/.test(c[2]) };
      }
      // CER y TAMAR: el equivalente rinde hoy exactamente la tasa del cierre
      switchTab('cer'); await espera(800);
      out.cab.cer = tiene(cab('#cer-left-pane .table-scroll table'));
      if (cer) {
        // Directo, no lo guardado en la fila: un refresco de precios puede
        // rearmar la lista entre el dibujo y la lectura.
        const x = cantFila('cer', CER_DATA.find(r => r.ticker === cer.ticker) || cer);
        out.cer = !!x && x.ci.fuente === 'archivo' && x.tasa != null && x.eq != null && cerca(cantTasa('cer', cer, x.eq, x.liqH), x.tasa, 1e-7)
          && cerca(cantTasa('cer', cer, x.px, x.liqC), x.tasa, 1e-12);
      }
      switchTab('tamar'); await espera(800);
      out.cab.tamar = tiene(cab('#page-tamar .table-scroll table'));
      if (tam) {
        const r = TAMAR_DATA.find(r => r.ticker === tam.ticker) || tam, x = cantFila('tamar', r);
        // El margen, no la TIR: con el precio de ahora da el margen de la tabla
        out.tamar = !!x && x.tasa != null && x.eq != null && cerca(cantTasa('tamar', tam, x.eq, x.liqH), x.tasa, 1e-7)
          && cerca(cantTasa('tamar', tam, r.precio, G_LIQ || addHabiles(TODAY, 1)), r.margenTNA, 1e-9);
      }
      switchTab('dlk'); await espera(800);
      out.cab.dlk = tiene(cab('#dlk-left-pane .table-scroll table'));
      const dl = (DLK_DATA || []).find(r => r._cant && r._cant.tasa != null && r._cant.eq != null);
      if (dl) {
        const x = dl._cant, usd = (PROJ_FUENTE.dlkModo || 'usd') !== 'pesos';
        out.dlk = cerca(cantTasa('dlk', dl, x.eq, x.liqH, usd ? dlkTCHoy() : null), x.tasa, 1e-7);
      }
      // Dólares: el archivo está en MEP; el equivalente sale del precio a esa TIR
      switchSection('usd'); switchUsdTab('usd-bonares'); await espera(1200);
      out.cab.bon = tiene(cab('#bon-summary-table'));
      switchUsdTab('usd-globales'); await espera(600); out.cab.glo = tiene(cab('#glo-summary-table'));
      switchUsdTab('usd-bopreales'); await espera(600); out.cab.bop = tiene(cab('#bop-summary-table'));
      if (bon) {
        const x = cantFila('bon', bon), px = m.get('BON|' + bon.ticker);
        out.bon = !!x && x.px === px && cerca(bopTIR(bon, fmtDate(x.liqC), px), x.tasa, 1e-9) && cerca(bopTIR(bon, fmtDate(x.liqH), x.eq), x.tasa, 1e-5);
      }
      // Sin archivo: el cierre se despeja de la variación de data912
      CANT_ULT.ZZPRUEBA = { c: 101.5, pct: 1.5 };
      out.derivado = cantDerivado('ZZPRUEBA') === (cantSinRuedaHoy() ? 101.5 : 100);
      const sinArch = cantCierre('TF', 'ZZPRUEBA', 'ZZPRUEBA');
      out.derivado = out.derivado && !!sinArch && sinArch.fuente === 'data912';

      // Descuento en pesos: ida, vuelta, tasa a mano y vuelta a la caución
      switchSection('pesos'); switchTab('descuento'); await espera(500);
      DESC.pesos = { tasa: null, px0: null, px1: null, ult: 0, fecha: '' };
      const F = descFechas('pesos'), $ = x => document.getElementById('desc-' + x + '-pesos');
      CAUCION_ARS = [{ dias: F.dias, tna: 30, monto: 1e10, ops: 10 }];
      descPintar();
      out.descVisible = getComputedStyle(document.getElementById('page-descuento')).display !== 'none' && !!$('px0');
      out.descDef = $('tasa').placeholder === '30.00' && /caución de BYMA/.test($('fuente').textContent);
      const tipear = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
      tipear($('px0'), '100');
      out.ida = cerca(parseFloat($('px1').value), 100 * (1 + 0.30 * F.dias / 365), 1e-6) && $('px1').classList.contains('desc-calc');
      tipear($('px1'), '150');
      out.vuelta = cerca(parseFloat($('px0').value), 150 / (1 + 0.30 * F.dias / 365), 1e-6) && $('px0').classList.contains('desc-calc');
      tipear($('tasa'), '40');
      out.manual = cerca(parseFloat($('px0').value), 150 / (1 + 0.40 * F.dias / 365), 1e-6) && /mano/.test($('fuente').textContent) && !$('volver').hidden;
      $('volver').click();
      out.vuelveCaucion = $('tasa').value === '' && $('volver').hidden && cerca(parseFloat($('px0').value), 150 / (1 + 0.30 * F.dias / 365), 1e-6);
      // BYMA no responde: los pases del BCRA, marcados
      CAUCION_ARS = []; DESC_BCRA.v = 29.5; DESC_BCRA.fecha = ant; descPintar();
      out.bcra = $('tasa').placeholder === '29.50' && /BCRA/.test($('fuente').textContent) && $('fuente').classList.contains('desc-aviso');
      // Un viernes: hasta el hábil siguiente, días corridos
      const vie = new Date(TODAY); while (vie.getDay() !== 5 || !esHabil(vie)) vie.setDate(vie.getDate() + 1);
      DESC.pesos.fecha = fmtDate(vie); descPintar();
      const F2 = descFechas('pesos');
      out.viernes = F2.dias >= 3 && F2.dias === diasACT(vie, addHabiles(vie, 1)) && /3 días|[4-9] días/.test($('dias').textContent);
      // En dólares, con la caución en dólares
      switchSection('usd'); switchUsdTab('usd-descuento'); await espera(500);
      const Fu = descFechas('usd'), $u = x => document.getElementById('desc-' + x + '-usd');
      CAUCION_USD = [{ dias: Fu.dias, tna: 2, monto: 1e6, ops: 1 }]; descPintar();
      out.usd = getComputedStyle(document.getElementById('page-usd-descuento')).display !== 'none' && $u('tasa').placeholder === '2.00' && /dólares/.test($u('fuente').textContent);
      tipear($u('px0'), '80');
      out.usdIda = cerca(parseFloat($u('px1').value), 80 * (1 + 0.02 * Fu.dias / 365), 1e-6);
    } catch (e) { out.err = e.message; }
    finally {
      CANT.r = rArch; CANT_MEMO = {}; CANT_ULT = ultAntes; CAUCION_ARS = cauArs; CAUCION_USD = cauUsd;
      DESC = JSON.parse(descAntes); Object.assign(DESC_BCRA, bcraAntes);
      switchSection('pesos'); switchTab('lecap');
    }
    return out;
  });
  check(cant.cab && Object.values(cant.cab).every(Boolean) && Object.keys(cant.cab).length === 8,
        'las siete calculadoras tienen PX cierre, tasa del cierre y PX equivalente a hoy', JSON.stringify(cant));
  if (!cant.tf) omitir('cierre anterior en tasa fija', 'sin letras con precio');
  else check(Object.values(cant.tf).every(Boolean),
        'tasa fija: el cierre es el archivado de la rueda anterior, su TIR liquidando a t+1 de esa rueda y el precio que hoy a t+1 rinde lo mismo, contra la fórmula', JSON.stringify(cant.tf));
  if (cant.cer === undefined) omitir('cierre anterior en CER', 'sin bonos CER con precio');
  else check(cant.cer === true, 'CER: el equivalente rinde hoy la TIR real del cierre', JSON.stringify(cant));
  if (cant.tamar === undefined) omitir('cierre anterior en TAMAR', 'sin bonos TAMAR con precio');
  else check(cant.tamar === true, 'TAMAR: la tasa del cierre es el margen, y el equivalente lo mantiene', JSON.stringify(cant));
  if (cant.dlk === undefined) omitir('cierre anterior en DLK', 'sin DLK con cierre');
  else check(cant.dlk === true, 'DLK: el equivalente rinde hoy la TIR del cierre', JSON.stringify(cant));
  if (cant.bon === undefined) omitir('cierre anterior en dólares', 'sin Bonares con precio en MEP');
  else check(cant.bon === true, 'dólares: el cierre MEP archivado, su TIR y el precio que la rinde hoy', JSON.stringify(cant));
  check(cant.derivado === true, 'sin archivo, el cierre se despeja de la variación del día de data912', JSON.stringify(cant));
  check(cant.descVisible && cant.descDef && cant.ida && cant.vuelta && cant.manual && cant.vuelveCaucion,
        'Descuento: t+0 a t+1 y al revés con la caución de BYMA, con tasa a mano y de vuelta a la caución', JSON.stringify(cant));
  check(cant.bcra === true, 'Descuento: sin BYMA, los pases a un día del BCRA, marcados', JSON.stringify(cant));
  check(cant.viernes === true, 'Descuento: un viernes cuenta los días corridos hasta el hábil siguiente', JSON.stringify(cant));
  check(cant.usd && cant.usdIda, 'Descuento en dólares, con la caución en dólares', JSON.stringify(cant));

  // Tab entre precios, los fijados en tasa fija y los hábiles de Descuento.
  console.log('\nTab entre precios, fijados en tasa fija y hábiles');
  const tfx = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const tab = (shift) => { const a = document.activeElement; a.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: !!shift, bubbles: true, cancelable: true })); };
    const visibles = sel => [...document.querySelectorAll(sel)].filter(c => c.getClientRects().length);
    const lecAntes = JSON.stringify(LECAPS), cerAntes = JSON.stringify(CER_BONDS), tamAntes = JSON.stringify(TAMAR_BONDS), dlkAntes = JSON.stringify(DLK_BONDS);
    const descAntes = JSON.stringify(DESC);
    try {
      // Tasa fija: Tab baja por la columna de precios, Shift+Tab sube, y sin
      // cambiar el número no lo marca como escrito a mano
      switchSection('pesos'); switchTab('lecap'); await espera(800);
      const cel = () => visibles('#table-body [data-ed="precio"]:not(input)');
      const orden = cel().map(c => c.dataset.tk);
      if (orden.length >= 3) {
        cel()[0].click(); await espera(60);
        tab(); await espera(60);
        const t1 = editingCell && editingCell.ticker, foco1 = document.activeElement && document.activeElement.id;
        tab(); await espera(60);
        const t2 = editingCell && editingCell.ticker;
        tab(true); await espera(60);
        const t3 = editingCell && editingCell.ticker;
        const sinMarca = !LECAPS.some(b => b.manualOverride && orden.slice(0, 3).includes(b.ticker) && !JSON.parse(lecAntes).find(x => x.ticker === b.ticker).manualOverride);
        // Con un número nuevo, Tab lo guarda y sigue
        const inp = document.getElementById('ci-input'), tk = editingCell.ticker;
        const lecap = LECAPS.some(b => b.ticker === tk);
        inp.value = String(+(parseFloat(inp.dataset.ini) * 1.001).toFixed(3)); tab(); await espera(80);
        const guardado = lecap ? !!(LECAPS.find(b => b.ticker === tk) || {}).manualOverride : true;
        out.tf = { t1: t1 === orden[1], foco: foco1 === 'ci-input', t2: t2 === orden[2], t3: t3 === orden[1], sinMarca, guardado, sigue: !!editingCell && editingCell.ticker === orden[2] };
        editingCell = null; renderTable();
      }
      // Saltea los bonos que se sacaron en "Bonos"
      if (orden.length >= 3) {
        calcExcluir('tf', orden[1], true); await espera(100);
        cel().find(c => c.dataset.tk === orden[0]).click(); await espera(60);
        tab(); await espera(60);
        out.saltea = !!editingCell && editingCell.ticker === orden[2];
        editingCell = null; calcExcluir('tf', orden[1], false); await espera(100);
      }
      // CER y dólares, igual
      switchTab('cer'); await espera(800);
      const cc = visibles('#cer-table-body [data-ed="precio"]:not(input)');
      if (cc.length >= 2) {
        cc[0].click(); await espera(60); tab(); await espera(60);
        out.cer = !!cerEditingCell && cerEditingCell.ticker === cc[1].dataset.tk;
        cerEditingCell = null; cerRenderTable();
      }
      switchSection('usd'); switchUsdTab('usd-bonares'); await espera(1200);
      const uc = visibles('#bon-summary-tbody [data-ed="precio"]');
      if (uc.length >= 2) {
        const sig = uc[1].dataset.tk;
        uc[0].click(); await espera(60); tab(); await espera(80);
        const a = document.activeElement;
        out.usd = !!a && a.tagName === 'INPUT' && a.dataset.ticker === sig && !BON_BONDS.find(b => b.ticker === uc[0].dataset.tk).manualOverride;
        a._done = true; usdRowRerender('bon');
      }
      // Los fijados: en la tabla, el gráfico y los forwards de tasa fija; el RUN y
      // Px Cierre, como siempre
      switchSection('pesos'); switchTab('lecap'); await espera(800);
      const fj = tfFijFilas();
      out.nFij = fj.length;
      if (fj.length) {
        const f = fj[0];
        const fila = [...document.querySelectorAll('#table-body tr')].find(tr => (tr.querySelector('.c-ticker') || {}).textContent === f.ticker);
        const ft = fijTasas(f.bono);
        out.fij = {
          fila: !!fila && /fij\./.test(fila.children[1].textContent),
          tna: !!fila && fila.textContent.includes(fmtP2(ft.tna)),
          sinBorrar: !!fila && !fila.querySelector('.rbtn.del'),
          bonos: calcClave('tf').bonos().some(b => b.ticker === f.ticker),
          grafico: !!curveChart && curveChart.data.datasets[0].data.some(p => Math.abs(p.y - f[chartMode]) < 1e-9 && Math.abs(p.x - f.modDuration) < 1e-9),
          run: !runGrupos()[0][1].some(b => b.ticker === f.ticker),
          pxc: !pxcGrupos().some(g => g[0] === 'Tasa fija' && g[1].some(b => b.ticker === f.ticker && !dualCombos('TAMAR').has(b.ticker))),
          suFamilia: fj.every(x => ({ cer: CER_BONDS, tamar: TAMAR_BONDS, dlk: DLK_BONDS }[x.fam] || []).some(b => b.ticker === x.ticker)),
        };
        calcPanelVista('lecap', 'fwd'); await espera(400);
        out.fij.fwd = [...document.querySelectorAll('#calc-fwd-lecap thead th')].some(th => th.textContent === f.ticker);
        calcPanelVista('lecap', 'curva'); await espera(200);
        // El precio escrito desde tasa fija va a su familia
        const nuevo = +(f.precio * 1.002).toFixed(3);
        const c = [...document.querySelectorAll('#table-body [data-ed="precio"]:not(input)')].find(x => x.dataset.tk === f.ticker);
        c.click(); await espera(60);
        const inp = document.getElementById('ci-input');
        inp.value = String(nuevo);
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await espera(100);
        const fam = ({ cer: CER_BONDS, tamar: TAMAR_BONDS, dlk: DLK_BONDS }[f.fam] || []).find(b => b.ticker === f.ticker);
        out.fij.edita = !!fam && fam.precio === nuevo && !!fam.manualOverride && tfFijFilas().some(x => x.ticker === f.ticker && x.precio === nuevo);
      }
      // Descuento: 2 hábiles saltean el fin de semana y los feriados
      switchTab('descuento'); await espera(400);
      DESC.pesos = { tasa: 30, px0: null, px1: null, ult: 0, fecha: '', n: 1 };
      descPintar();
      const $ = x => document.getElementById('desc-' + x + '-pesos');
      $('n').value = '2'; $('n').dispatchEvent(new Event('input', { bubbles: true }));
      const F = descFechas('pesos');
      $('px0').value = '100'; $('px0').dispatchEvent(new Event('input', { bubbles: true }));
      out.habiles = fmtDate(F.t1) === fmtDate(addHabiles(F.t0, 2)) && F.dias === diasACT(F.t0, addHabiles(F.t0, 2)) && F.dias >= 2
        && $('lab1').textContent === 'Precio t+2' && /2 hábiles/.test($('dias').textContent)
        && Math.abs(parseFloat($('px1').value) - 100 * (1 + 0.30 * F.dias / 365)) < 1e-4;
      // Un caso con fecha: jueves 19/11/2026 a 2 hábiles liquida el martes 24/11 (lunes 23, feriado)
      if (esFeriado(parseDate('2026-11-23'))) {
        DESC.pesos.fecha = '2026-11-19'; descPintar();
        const G = descFechas('pesos');
        out.ejemplo = fmtDate(G.t1) === '2026-11-24' && G.dias === 5;
      }
    } catch (e) { out.err = e.message + ' ' + (e.stack || '').split('\n')[1]; }
    finally {
      LECAPS = JSON.parse(lecAntes); CER_BONDS = JSON.parse(cerAntes); TAMAR_BONDS = JSON.parse(tamAntes); DLK_BONDS = JSON.parse(dlkAntes);
      DATA = LECAPS.map(enrich); CER_DATA = CER_BONDS.map(cerEnrich);
      DESC = JSON.parse(descAntes);
      editingCell = null; cerEditingCell = null;
      switchSection('pesos'); switchTab('lecap');
    }
    return out;
  });
  if (!tfx.tf) omitir('Tab en tasa fija', 'menos de tres letras con precio');
  else check(Object.values(tfx.tf).every(Boolean), 'tasa fija: Tab baja por los precios, Shift+Tab sube, sin cambiar el número no lo marca y con uno nuevo lo guarda', JSON.stringify(tfx));
  if (tfx.saltea !== undefined) check(tfx.saltea === true, 'Tab saltea los bonos sacados en "Bonos"', JSON.stringify(tfx));
  if (tfx.cer === undefined) omitir('Tab en CER', 'menos de dos bonos'); else check(tfx.cer === true, 'CER: Tab pasa al precio de abajo', JSON.stringify(tfx));
  if (tfx.usd === undefined) omitir('Tab en dólares', 'menos de dos Bonares'); else check(tfx.usd === true, 'dólares: Tab pasa al precio de abajo, sin marcar el que no cambió', JSON.stringify(tfx));
  if (!tfx.nFij) omitir('fijados en tasa fija', 'hoy no hay indexados fijados con precio');
  else check(tfx.fij && Object.values(tfx.fij).every(Boolean),
        'los indexados que fijaron van también en tasa fija (tabla, gráfico, forwards, precio editable que va a su familia); el RUN y Px Cierre no cambian', JSON.stringify(tfx.fij));
  check(tfx.habiles === true && !tfx.err, 'Descuento: los hábiles entre liquidaciones saltean fines de semana y feriados', JSON.stringify(tfx));
  if (tfx.ejemplo !== undefined) check(tfx.ejemplo === true, 'Descuento: el 19/11/2026 a 2 hábiles liquida el 24/11 (lunes feriado), 5 días corridos', JSON.stringify(tfx));

  // Tu cierre escrito en Px Cierre manda como PX cierre al día siguiente; al
  // costado, la división se arrastra y las columnas se reparten el ancho.
  console.log('\nTu cierre y la tabla al costado');
  const ajc = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, cierresAntes = localStorage.getItem(CIERRES_LS), estAntes = localStorage.getItem(CALC_LS);
    try {
      // Px Cierre: clic en el precio de un bono de la lista, escribir el tuyo
      switchSection('pesos'); switchTab('pxcierre'); await espera(500);
      localStorage.setItem(CIERRES_LS, '{}'); pxcRender(); await espera(50);
      const td = document.querySelector('#page-pxcierre td.pxc-px-ed');
      if (td) {
        const tk = td.closest('tr').dataset.t;
        const i = pxcFilas().findIndex(x => x.b.ticker === tk);
        td.click(); await espera(50);
        let inp = td.querySelector('input.pxc-px-in');
        inp.value = '1,2345'; inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await espera(80);
        const celda = () => [...document.querySelectorAll('#page-pxcierre tbody tr[data-t]')].find(x => x.dataset.t === tk).children[2];
        out.pxc = { guardado: cierrePropio(hoyAR(), tk) === 123.45, muestra: celda().textContent === '1,2345' && celda().classList.contains('pxc-manual'),
          copia: pxcTexto().split('\n')[i] === '1,2345', boton: !document.getElementById('pxc-cierres-mercado').hidden };
        // Vacío vuelve al de mercado
        celda().click(); await espera(50);
        inp = celda().querySelector('input.pxc-px-in');
        inp.value = ''; inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await espera(80);
        out.pxc.vuelve = cierrePropio(hoyAR(), tk) == null && !celda().classList.contains('pxc-manual') && document.getElementById('pxc-cierres-mercado').hidden;
        // El mismo número que ya se veía no se guarda como tuyo
        celda().click(); await espera(50);
        inp = celda().querySelector('input.pxc-px-in');
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await espera(80);
        out.pxc.igual = cierrePropio(hoyAR(), tk) == null;
      }
      // Lo que escribiste ayer es el PX cierre de hoy, en ámbar
      switchTab('lecap'); await espera(500);
      const lec = DATA.find(r => r.dias > 30 && r.precio > 0);
      if (lec) {
        cierrePropioFijar(cantRuedaAnt(), lec.ticker, 99.5);
        renderTable(); await espera(100);
        const x = cantFila('tf', DATA.find(r => r.ticker === lec.ticker) || lec);
        const fila = [...document.querySelectorAll('#table-body tr')].find(tr => (tr.querySelector('.c-ticker') || {}).textContent === lec.ticker);
        const c = fila && fila.children[[...document.querySelectorAll('#left-pane .table-scroll > table thead th')].findIndex(th => calcClaveTh(th) === 'Px cierre')];
        out.propio = !!x && x.px === 99.5 && x.ci.fuente === 'propio' && x.tasa != null && !!c && c.textContent.trim() === fmtPx(99.5)
          && /Tu cierre/.test(c.firstElementChild.title) && c.firstElementChild.classList.contains('c-amber');
      }
      localStorage.setItem(CIERRES_LS, cierresAntes || '{}'); CANT_MEMO = {};
      // Al costado: la división se arrastra, se guarda y las columnas llenan la parte de la tabla
      switchTab('lecap'); await espera(600);
      calcLado('lecap', true); await espera(300);
      const P = calcLadoPartes('lecap'), d = P && P.env && P.env.querySelector('.calc-lado-div');
      if (d) {
        const er = P.env.getBoundingClientRect(), t = calcTablas('lecap')[0], sc = t.parentElement;
        const arrastrar = f => { d.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: d.getBoundingClientRect().left + 2, button: 0 }));
          document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: er.left + er.width * f }));
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); };
        // Ningún número cortado: en la primera fila, cada celda entra en su columna
        const sinCortes = () => { const fila = [...t.tBodies[0].rows].find(r => r.getClientRects().length && r.children.length > 3);
          return !!fila && [...fila.children].every(td => !td.getClientRects().length || !td.firstElementChild || td.firstElementChild.scrollWidth <= td.clientWidth + 1); };
        const llena = () => t.getBoundingClientRect().width >= sc.clientWidth - 1;
        const piso = () => (t._ajMed ? t._ajMed.piso.reduce((a, b) => a + b, 0) : 0);
        arrastrar(0.5); await espera(250);
        const w50 = P.W.getBoundingClientRect().width, a50 = sc.clientWidth;
        out.lado = { div: true, ancho: Math.abs(w50 - er.width * 0.5) < 12, guardado: Math.abs(calcEstado('lecap').ladoAncho - 0.5) < 0.01,
          llena50: llena(), cortes50: sinCortes(), ajusta: t.classList.contains('calc-ajusta') };
        arrastrar(0.8); await espera(250);
        // La tabla mide su parte, o lo que piden sus números si es más
        out.lado.crece = sc.clientWidth > a50 + 50 && Math.abs(t.getBoundingClientRect().width - Math.max(sc.clientWidth, piso())) < 2;
        out.lado.llena80 = llena(); out.lado.cortes80 = sinCortes();
        // Si los números no entran, la tabla se corre de costado en vez de cortarlos
        out.lado.scroll = piso() <= sc.clientWidth + 1 ? sc.scrollWidth <= sc.clientWidth + 1 : sc.scrollWidth > sc.clientWidth;
        d.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await espera(150);
        out.lado.reset = calcEstado('lecap').ladoAncho == null;
        calcLado('lecap', false); await espera(250);
        out.lado.abajo = !t.classList.contains('calc-ajusta') && !t.classList.contains('calc-compacta') && !document.querySelector('#lecap-workspace .calc-lado-div');
      }
    } catch (e) { out.err = e.message; }
    finally {
      if (estAntes != null) localStorage.setItem(CALC_LS, estAntes);
      try { calcLadoAplicar('lecap'); } catch (e) {}
      localStorage.setItem(CIERRES_LS, cierresAntes || '{}'); CANT_MEMO = {};
      switchTab('lecap');
    }
    return out;
  });
  if (!ajc.pxc) omitir('tu cierre en Px Cierre', 'sin bonos en la lista');
  else check(Object.values(ajc.pxc).every(Boolean) && !ajc.err,
        'Px Cierre: el precio de cualquier bono se escribe como tu cierre de hoy, se ve en ámbar y se copia; vacío vuelve al de mercado', JSON.stringify(ajc));
  if (ajc.propio === undefined) omitir('tu cierre como PX cierre', 'sin letras con precio');
  else check(ajc.propio === true, 'el cierre que escribiste ayer es el PX cierre de hoy, en ámbar', JSON.stringify(ajc));
  if (!ajc.lado) omitir('división al costado', 'sin tabla al costado');
  else check(Object.values(ajc.lado).every(Boolean),
        'al costado, la división se arrastra y se guarda, y las columnas llenan la tabla sin cortar números', JSON.stringify(ajc.lado));

  // GMA: una cuarta fuente de proyección, compartida. La edita el admin y la
  // ven todos; el que no es admin y edita bifurca a su Manual.
  console.log('\nProyecciones GMA');
  const gmaP = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const antes = { gma: JSON.parse(JSON.stringify(PROJ_GMA)), fuente: { ...PROJ_FUENTE }, tamar: PROJ_TAMAR.slice(), tcn: PROJ_TCN.slice(),
      infla: PROJ_INFLA_MANUAL.slice(), ls: localStorage.getItem(PROY_GMA_LS), isAdmin: window.isAdmin, confirm: window.confirm };
    try {
      const hoy = proyMesHoy(), m1 = proyMesAdd(hoy, 1), m2 = proyMesAdd(hoy, 2), m3 = proyMesAdd(hoy, 3);
      const libre = (PROJ_INFLACION.find(r => r.tipo !== 'publicado') || {}).mes;
      window.isAdmin = () => false;
      PROJ_GMA = proyGmaNormalizar({ infla: libre ? [{ mes: libre, v: 1.23 }] : [], tamar: [{ mes: hoy, v: 33.3 }], tcn: [{ mes: m1, v: 9999 }],
        act: { tamar: new Date().toISOString() } });
      out.opciones = ['infla', 'tamar', 'tcn'].every(s => PROY_OPCIONES[s].some(o => o[0] === 'gma'));
      proySetFuente('tamar', 'gma'); proySetFuente('tcn', 'gma'); proySetFuente('infla', 'gma');
      const st = tamarSendero().mapa, sd = dlkSendero().mapa;
      // Lo cargado manda y arrastra a los meses que nadie fijó
      out.tamar = st.get(hoy).v === 33.3 && st.get(hoy).origen === 'gma' && st.get(m1).v === 33.3 && st.get(m1).origen === 'auto'
        && Math.abs(tamarTNAProy(fmtDate(TODAY)) - 33.3) < 1e-9;
      out.tcn = sd.get(m1).v === 9999 && sd.get(m1).origen === 'gma' && sd.get(m2).v === 9999;
      const ri = libre && PROJ_INFLACION.find(r => r.mes === libre);
      out.infla = !libre || (ri.infla === 1.23 && ri.origen === 'gma');
      out.etiqueta = proyFuenteLabel('tamar') === 'GMA' && TAB_ORIGEN.gma === 'GMA'
        && !!document.querySelector('[data-proy-sel="tamar"] option[value="gma"]');
      // Sin ser admin: editar con GMA elegida pasa a tu Manual y GMA no cambia
      proySetValor('tamar', m2, '40');
      out.noAdmin = PROJ_FUENTE.tamar === 'manual' && PROJ_GMA.tamar.length === 1 && PROJ_GMA.tamar[0].v === 33.3
        && PROJ_TAMAR.some(o => o.mes === m2 && o.v === 40) && PROJ_TAMAR.some(o => o.mes === hoy && o.v === 33.3);
      // Siendo admin: editar con GMA elegida edita GMA, en la clave compartida
      window.isAdmin = () => true;
      proySetFuente('tamar', 'gma');
      proySetValor('tamar', m3, '41');
      const ls = JSON.parse(localStorage.getItem(PROY_GMA_LS) || '{}');
      out.admin = PROJ_FUENTE.tamar === 'gma' && PROJ_GMA.tamar.some(o => o.mes === m3 && o.v === 41)
        && (ls.tamar || []).some(o => o.mes === m3 && o.v === 41) && !!(ls.act && ls.act.tamar)
        && SUPA_SHARED_KEYS.includes(PROY_GMA_LS) && tamarSendero().mapa.get(m3).origen === 'gma';
      // → GMA: el sendero que se está viendo pasa a ser el de GMA
      window.confirm = () => true;
      PROJ_TCN = [{ mes: hoy, v: 1500 }, { mes: m1, v: 1600 }]; proySetFuente('tcn', 'manual');
      const visto = dlkSenderoLista().filter(p => p.mes >= hoy);
      proyGmaPublicar('tcn');
      out.publicar = PROJ_FUENTE.tcn === 'gma' && PROJ_GMA.tcn.length === visto.length && PROJ_GMA.tcn[1].v === 1600
        && dlkSendero().mapa.get(m1).v === 1600 && dlkSendero().mapa.get(m1).origen === 'gma';
      // Con el REM elegido, la tabla de TAMAR muestra el REM y no el Manual guardado
      if (REM_DATA && REM_DATA.tamar && REM_DATA.tamar.length) {
        PROJ_TAMAR = [{ mes: m1, v: 77.7 }]; proySetFuente('tamar', 'rem');
        switchTab('proyecciones'); proySubtabGo('tamar'); proyRangoDefault('tamar'); await espera(100);
        const inp = [...document.querySelectorAll('#proy-tamar-tbody input')].find(i => (i.getAttribute('onchange') || '').startsWith(`proySetValor('tamar','${m1}'`));
        out.remTabla = !!inp && Math.abs(parseFloat(inp.value) - tamarSendero().mapa.get(m1).v) < 0.006 && parseFloat(inp.value) !== 77.7;
      }
    } catch (e) { out.err = e.message; }
    finally {
      window.isAdmin = antes.isAdmin; window.confirm = antes.confirm;
      PROJ_GMA = antes.gma; PROJ_TAMAR = antes.tamar; PROJ_TCN = antes.tcn; PROJ_INFLA_MANUAL = antes.infla;
      if (antes.ls == null) localStorage.removeItem(PROY_GMA_LS); else localStorage.setItem(PROY_GMA_LS, antes.ls);
      PROJ_FUENTE = antes.fuente; proySaveLs(); proyInvalidar(); projRecalc(); proyRepropagar();
      switchTab('lecap');
    }
    return out;
  });
  check(gmaP.opciones && gmaP.etiqueta && !gmaP.err, 'GMA aparece como fuente en inflación, TAMAR y dólar', JSON.stringify(gmaP));
  check(gmaP.tamar && gmaP.tcn && gmaP.infla, 'con GMA elegida, los tres senderos salen de lo que cargó el admin', JSON.stringify(gmaP));
  check(gmaP.noAdmin === true, 'sin ser admin, editar con GMA elegida pasa a tu Manual y GMA no cambia', JSON.stringify(gmaP));
  check(gmaP.admin === true, 'el admin que edita con GMA elegida edita GMA, en la clave compartida', JSON.stringify(gmaP));
  check(gmaP.publicar === true, '→ GMA carga como GMA el sendero que se está viendo', JSON.stringify(gmaP));
  if (gmaP.remTabla === undefined) omitir('tabla de TAMAR con el REM', 'sin REM');
  else check(gmaP.remTabla === true, 'con el REM elegido, la tabla de TAMAR muestra el REM y no el Manual guardado', JSON.stringify(gmaP));

  // Editar la inflación mueve la TAMAR para que su tasa real no cambie.
  console.log('\nLa TAMAR mantiene su tasa real cuando cambia la inflación');
  const treal = await page.evaluate(async () => {
    const out = {};
    const bk = { fuente: { ...PROJ_FUENTE }, tamar: PROJ_TAMAR.slice(), infla: PROJ_INFLA_MANUAL.slice(),
      gma: JSON.parse(JSON.stringify(PROJ_GMA)), isAdmin: window.isAdmin, gmaLs: localStorage.getItem(PROY_GMA_LS) };
    try {
      if (!TAMAR_INDEX.length) return { sinTamar: true };
      const hoy = proyMesHoy(), m = proyMesAdd(hoy, 2), m4 = proyMesAdd(hoy, 4);
      const tna = x => tamarSendero().mapa.get(x).v;
      // Inflación manual explícita en cada mes, para que editar uno no arrastre a otros
      const pareja = v => Array.from({ length: 8 }, (_, k) => ({ mes: proyMesAdd(hoy, k), v }));
      PROJ_FUENTE.infla = 'manual'; PROJ_INFLA_MANUAL = pareja(2);
      PROJ_FUENTE.tamar = '5dias'; proySaveLs(); proyInvalidar(); projRecalc();
      // Con la TAMAR en 5 días: pasa a Manual, ese mes sube y su real no se mueve
      const tna0 = tna(m), real0 = tamarRealDe(m, tna0), tna4 = tna(m4);
      projSetInfla(m, '3');
      const tna1 = tna(m);
      out.cinco = PROJ_FUENTE.tamar === 'manual' && Math.abs(tamarRealDe(m, tna1) - real0) < 1e-3
        && tna1 > tna0 + 1 && Math.abs(tna(m4) - tna4) < 1e-6;
      // Con la TAMAR ya en Manual, de nuevo
      const real1 = tamarRealDe(m, tna1);
      projSetInfla(m, '1.5');
      out.manual = PROJ_FUENTE.tamar === 'manual' && Math.abs(tamarRealDe(m, tna(m)) - real1) < 1e-3 && tna(m) < tna1;
      // Limpiar la inflación también la mueve
      const real2 = tamarRealDe(m, tna(m));
      proyLimpiar('infla');
      out.limpiar = Math.abs(tamarRealDe(m, tna(m)) - real2) < 1e-3;
      // Admin con la TAMAR en GMA: tu inflación personal no toca la TAMAR de todos
      window.isAdmin = () => true;
      PROJ_INFLA_MANUAL = pareja(2); proySaveLs();
      PROJ_GMA = proyGmaNormalizar({ tamar: [{ mes: hoy, v: 25 }] });
      proySetFuente('tamar', 'gma');
      projSetInfla(m, '2.5');
      out.gmaIntacta = PROJ_GMA.tamar.length === 1 && PROJ_GMA.tamar[0].v === 25 && PROJ_FUENTE.tamar === 'manual';
      // ...y la inflación de GMA sí mueve la TAMAR de GMA
      PROJ_GMA = proyGmaNormalizar({ infla: pareja(2), tamar: [{ mes: hoy, v: 25 }] });
      proySetFuente('infla', 'gma'); proySetFuente('tamar', 'gma');
      const rg = tamarRealDe(m, tna(m));
      projSetInfla(m, '2.8');
      out.gmaAdmin = PROJ_FUENTE.tamar === 'gma' && PROJ_GMA.infla.find(o => o.mes === m).v === 2.8
        && Math.abs(tamarRealDe(m, tna(m)) - rg) < 1e-3 && tamarSendero().mapa.get(m).origen === 'gma';
      // Cambiar la fuente en el selector no es editar: la TAMAR no se toca
      const antesSel = tna(m);
      proySetFuente('infla', 'manual');
      out.selector = PROJ_FUENTE.tamar === 'gma' && tna(m) === antesSel;
    } catch (e) { out.err = e.message; }
    finally {
      window.isAdmin = bk.isAdmin;
      PROJ_GMA = bk.gma; PROJ_TAMAR = bk.tamar; PROJ_INFLA_MANUAL = bk.infla; PROJ_FUENTE = bk.fuente;
      if (bk.gmaLs == null) localStorage.removeItem(PROY_GMA_LS); else localStorage.setItem(PROY_GMA_LS, bk.gmaLs);
      proySaveLs(); proyInvalidar(); projRecalc(); proyRepropagar();
    }
    return out;
  });
  if (treal.sinTamar) omitir('TAMAR real al editar la inflación', 'sin la serie de la TAMAR');
  else {
    check(treal.cinco === true, 'con la TAMAR en 5 días, editar la inflación de un mes pasa a Manual y mantiene su tasa real; los otros meses no cambian', JSON.stringify(treal));
    check(treal.manual && treal.limpiar, 'con la TAMAR en Manual, editar o limpiar la inflación mantiene la tasa real', JSON.stringify(treal));
    check(treal.gmaIntacta && treal.gmaAdmin, 'la TAMAR de GMA sólo se mueve con la inflación de GMA', JSON.stringify(treal));
    check(treal.selector === true, 'cambiar la fuente de inflación en el selector no toca la TAMAR', JSON.stringify(treal));
  }

  // La columna "vs" de BE · Inflación se mide contra REM, GMA o tu Manual.
  console.log('\nBE · Inflación contra REM, GMA o tu Manual');
  const beRef = await page.evaluate(() => {
    const out = {};
    const bk = { ref: BE_REF, bonos: BE_BONOS, gma: JSON.parse(JSON.stringify(PROJ_GMA)), man: PROJ_INFLA_MANUAL.slice(),
      ls: localStorage.getItem(BE_REF_LS) };
    try {
      switchSection('pesos'); switchTab('breakeven');
      BE_BONOS = beCandidatos().map(c => c.ticker).slice(0, 4);
      const hoy = proyMesHoy();
      const pareja = v => Array.from({ length: 36 }, (_, k) => ({ mes: proyMesAdd(hoy, k - 3), v }));
      PROJ_GMA = proyGmaNormalizar({ infla: pareja(1.7) });
      PROJ_INFLA_MANUAL = pareja(2.4);
      const fila = () => BE_BONOS.map(t => beCalcular(t)).find(x => x && !x.error && x.ref);
      const th = () => document.querySelector('#be-col1 table thead').textContent.replace(/\s+/g, ' ');
      beSetRef('gma');
      const g = fila();
      out.gma = !!g && g.ref.fuente === 'gma' && Math.abs(g.difRef - (g.inflaBE - g.ref.mensual)) < 1e-9
        && /vs GMA pp/i.test(th()) && document.getElementById('be-ref-sel').value === 'gma'
        && JSON.parse(localStorage.getItem(BE_REF_LS)) === 'gma';
      beSetRef('manual');
      const m = fila();
      out.manual = !!m && m.ref.fuente === 'manual' && m.ref.mensual > g.ref.mensual && /vs Manual pp/i.test(th());
      // El REM de la ficha no cambia con la referencia
      out.remIgual = !!m && !!g && (m.difRem == null ? g.difRem == null : Math.abs(m.difRem - g.difRem) < 1e-12);
      beSetRef('rem');
      const r = BE_BONOS.map(t => beCalcular(t)).find(x => x && !x.error);
      out.rem = !!r && (r.rem ? Math.abs(r.difRef - r.difRem) < 1e-12 && r.ref.fuente === 'rem' : r.ref === null) && /vs REM pp/i.test(th());
      // GMA sin cargar: no hay número, y el cartel lo dice
      PROJ_GMA = proyGmaNormalizar(null);
      beSetRef('gma');
      const v = BE_BONOS.map(t => beCalcular(t)).find(x => x && !x.error);
      out.vacia = !!v && v.ref === null && /todavía no está cargada/.test(beCeldaRem(v));
    } catch (e) { out.err = e.message; }
    finally {
      PROJ_GMA = bk.gma; PROJ_INFLA_MANUAL = bk.man; BE_BONOS = bk.bonos; BE_REF = bk.ref;
      if (bk.ls == null) localStorage.removeItem(BE_REF_LS); else localStorage.setItem(BE_REF_LS, bk.ls);
      beRecalc(); switchTab('lecap');
    }
    return out;
  });
  check(beRef.gma && beRef.manual && !beRef.err, 'la columna vs de BE · Inflación se mide contra GMA o tu Manual, y el encabezado lo dice', JSON.stringify(beRef));
  check(beRef.remIgual && beRef.rem, 'con REM, la columna es la de siempre, y el REM de la ficha no cambia con la referencia', JSON.stringify(beRef));
  check(beRef.vacia === true, 'con GMA sin cargar no hay número y el cartel lo explica', JSON.stringify(beRef));

  // Un precio escrito a mano no viaja en la lista compartida, pero la lista que
  // llega ya no lo pisa: se mantiene hasta que alguna fuente trae ese bono.
  console.log('\nUn precio escrito a mano sobrevive a la lista compartida');
  const amano = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const real = { fetch: fetchData912, hist: seriesHist912, byma: bymaCierresAnteriores };
    const kd = 'bonosAR_dlk_bonds_v1', kg = 'bonosAR_glo_v1';
    const bk = { d: localStorage.getItem(kd), g: localStorage.getItem(kg) };
    const volver = (k, v) => { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); };
    try {
      // La mezcla: los de acá con precio vuelven, en pesos y en dólares; una marca
      // sin precio o un precio que no es a mano, no.
      localStorage.setItem(kd, JSON.stringify([{ ticker: 'ZZM1', precio: 150, manualOverride: true }, { ticker: 'ZZM2', precio: null, manualOverride: true },
        { ticker: 'ZZM3', precio: 140, manualOverride: false }]));
      localStorage.setItem(kg, JSON.stringify([{ ticker: 'ZZG1', lastPrecio: 61.5, lastPrecioDisplay: 61.5, manualOverride: true }]));
      const am = supaPreciosAMano();
      const d = supaConAMano(kd, [{ ticker: 'ZZM1', precio: null, manualOverride: false, vcto: '2027-01-29' }, { ticker: 'ZZM2', precio: null }, { ticker: 'ZZM3', precio: null }], am);
      const g = supaConAMano(kg, [{ ticker: 'ZZG1', lastPrecio: null, manualOverride: false, vencimiento: '2030-07-09' }], am);
      out.mezcla = d[0].precio === 150 && d[0].manualOverride === true && d[0].vcto === '2027-01-29' && d[1].precio === null && d[2].precio === null
        && g[0].lastPrecio === 61.5 && g[0].manualOverride === true && g[0].vencimiento === '2030-07-09';
      volver(kd, bk.d); volver(kg, bk.g); dlkLoadBonds();
      // De punta a punta, con un DLK que data912 deja de traer y sin cierre en
      // ninguna fuente, como D29E7: el precio escrito sigue después de la
      // lista compartida, y data912 lo reemplaza cuando vuelve a traerlo.
      const liq = G_LIQ || addHabiles(TODAY, 1);
      const b0 = DLK_BONDS.find(b => b.precio > 0 && !b.manualOverride && b.vcto && diasACT(liq, parseDate(b.vcto)) > 5);
      if (!b0) return { ...out, sinDatos: true };
      const tk = b0.ticker;
      fetchData912 = async (ep, f) => (await real.fetch(ep, f)).filter(x => x.symbol !== tk);
      seriesHist912 = async () => new Map();
      bymaCierresAnteriores = async () => new Map();
      PRECIOS_ARCH = { ts: Date.now(), p: Promise.resolve([]) };
      dlkFijarPrecio(tk, 123456);
      await supaLoadSharedData(); await espera(2500);
      const b1 = DLK_BONDS.find(b => b.ticker === tk);
      out.sigue = !!b1 && b1.precio === 123456 && b1.manualOverride === true;
      fetchData912 = real.fetch;
      await dlkFetchPrices();
      const b2 = DLK_BONDS.find(b => b.ticker === tk);
      out.vuelve = !!b2 && b2.precio > 0 && b2.precio !== 123456 && b2.manualOverride === false;
    } catch (e) { out.err = e.message; }
    finally {
      fetchData912 = real.fetch; seriesHist912 = real.hist; bymaCierresAnteriores = real.byma; PRECIOS_ARCH = null;
      if (out.mezcla === undefined) { volver(kd, bk.d); volver(kg, bk.g); }
      try { await fetchAllPrices(true); } catch (e) {}
    }
    return out;
  });
  check(amano.mezcla === true, 'la lista compartida que llega conserva los precios escritos a mano de este navegador, en pesos y en dólares', JSON.stringify(amano));
  if (amano.sinDatos) omitir('precio a mano de punta a punta', 'ningún DLK con precio de data912');
  else check(amano.sigue && amano.vuelve, 'un precio a mano de un bono sin fuente sigue después de cargar la lista compartida, y data912 lo reemplaza cuando vuelve a traerlo', JSON.stringify(amano));

  // RUN: la tasa de cada precio, a la vista sólo de quien arma el run; a la
  // copia va sólo si se pide.
  console.log('\nRUN: las tasas de cada precio');
  const rt = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const antes = localStorage.getItem('bonosAR_run_v1'), cm = chartMode;
    localStorage.removeItem('bonosAR_run_v1');
    const out = {};
    try {
      switchSection('pesos'); switchTab('run'); await espera(600);
      const btn = id => document.getElementById(id);
      const cab = g => { const s = [...document.querySelectorAll('#page-run section[data-g]')].find(x => x.dataset.g === g); return s ? [...s.querySelectorAll('thead tr:last-child th')].map(h => h.textContent).join('|') : ''; };
      out.inicio = document.querySelectorAll('#page-run td.run-tasa').length === 0 && btn('run-tasas-ver').getAttribute('aria-pressed') === 'false'
        && btn('run-tasas-copia').getAttribute('aria-pressed') === 'false';
      // Ver tasas: al lado de cada precio, con la cuenta de su calculadora
      runTasasVer(); await espera(100);
      const G = runGrupos(), cer = (G.find(g => g[0] === 'CER') || [null, []])[1].find(b => (runEstado().px[b.ticker] || {}).bid > 0 && !fijTasas({ ...b, precio: 100 }));
      out.ver = cab('CER') === 'Ticker|Bid Size|Tasa|Bid Px|Offer Px|Tasa|Offer Size' && runEstado().tasas === true && btn('run-tasas-ver').getAttribute('aria-pressed') === 'true';
      if (cer) {
        const tr = document.querySelector(`#page-run input.run-incl[data-t="${cer.ticker}"]`).closest('tr');
        const bid = runEstado().px[cer.ticker].bid, celda = () => tr.querySelector('td.run-tasa[data-c="bid"]').textContent;
        out.cuenta = celda() === runTasaFmt(cerEnrich({ ...cer, precio: bid }).tir) && /%$/.test(celda());
        // Sin «Copiar con tasas», la copia va como siempre
        out.copiaSin = !/Tasa/.test(runTexto()) && !/Tasa/.test(runHtml()) && runTexto().split('\n').includes('CER');
        // Editar el precio mueve su tasa
        const inp = tr.querySelector('input.run-in[data-c="bid"]'), nuevo = +(bid * 1.02).toFixed(2);
        inp.focus(); inp.value = String(nuevo).replace('.', ','); inp.dispatchEvent(new Event('change', { bubbles: true })); inp.blur();
        await espera(50);
        out.edita = celda() === runTasaFmt(cerEnrich({ ...cer, precio: nuevo }).tir) && celda() !== runTasaFmt(cerEnrich({ ...cer, precio: bid }).tir);
        // «Copiar con tasas»: en el texto, la tabla y la imagen
        const ancho0 = runImagen().width;
        runTasasCopia(); await espera(50);
        const txt = runTexto().split('\n'), html = runHtml();
        out.copiaCon = /^Ticker +Bid Size +Bid Tasa +Bid Px +Offer Px +Offer Tasa +Offer Size$/.test(txt[0]) && txt.includes('CER · TIR real')
          && /colspan="7"/.test(html) && /Offer Tasa/.test(html) && runImagen().width > ancho0 && runEstado().tasasCopia === true;
      }
      // Un indexado que ya fijó va con la misma tasa que en tasa fija, aunque siga en su tabla
      const fij = tfFijFilas().find(f => document.querySelector(`#page-run input.run-incl[data-t="${f.ticker}"]`));
      if (fij) {
        const E = runEstado(), tipo = G.find(g => g[1].some(b => b.ticker === fij.ticker))[0];
        E.px[fij.ticker] = { bid: fij.precio, ask: null }; runGuardar(E); chartMode = 'tna'; runRender(true);
        const tr = document.querySelector(`#page-run input.run-incl[data-t="${fij.ticker}"]`).closest('tr');
        out.fij = tipo !== 'TASA FIJA' && tr.querySelector('td.run-tasa[data-c="bid"]').textContent === 'TNA ' + runTasaFmt(fij.tna);
      }
      // Tasa fija sigue la tasa elegida en su gráfico
      chartMode = 'tem'; runRender(true);
      const tf = [...document.querySelectorAll('#page-run section[data-g]')].find(x => x.dataset.g === 'TASA FIJA');
      out.tf = !!tf && (tf.querySelector('.run-tasa-tipo') || {}).textContent === 'TEM';
      chartMode = cm;
      // Apagar las dos: vuelve a cinco columnas y la copia sin tasas
      runTasasVer(); runTasasCopia(); await espera(50);
      out.apaga = document.querySelectorAll('#page-run td.run-tasa').length === 0 && cab('CER') === 'Ticker|Bid Size|Bid Px|Offer Px|Offer Size' && !/Tasa/.test(runTexto());
      out.cer = !!cer;
    } catch (e) { out.err = e.message; }
    finally {
      chartMode = cm;
      if (antes == null) localStorage.removeItem('bonosAR_run_v1'); else localStorage.setItem('bonosAR_run_v1', antes);
      runRender(true); switchTab('breakeven');
    }
    return out;
  });
  check(rt.inicio && rt.ver && rt.tf && rt.apaga, 'RUN: «Ver tasas» pone la tasa al lado de cada precio (tasa fija en la de su gráfico) y apagado vuelve a lo de siempre', JSON.stringify(rt));
  if (rt.fij === undefined) omitir('RUN: la tasa de los fijados', 'hoy no hay indexados fijados en el run');
  else check(rt.fij, 'RUN: un indexado que ya fijó va con la misma tasa que en tasa fija', JSON.stringify(rt));
  if (!rt.cer) omitir('RUN: la tasa de cada precio', 'ningún CER con precio en el run');
  else {
    check(rt.cuenta && rt.edita, 'RUN: la tasa es la de su calculadora para ese precio, y se mueve al editarlo', JSON.stringify(rt));
    check(rt.copiaSin && rt.copiaCon, 'RUN: las tasas van a la copia sólo con «Copiar con tasas», en el texto, la tabla y la imagen', JSON.stringify(rt));
  }

  // FX: spot, MEP, cable, canje y brecha con bid y offer, con el AL30. T+1 del
  // libro de data912; T+0 del contado de BYMA, que sin respuesta queda vacío.
  console.log('\nFX');
  const fxs = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, antes = FX.libro, antesCi = { ci: FX.ci, err: FX.ciErr }, cerca = (a, b) => a != null && Math.abs(a - b) < 1e-9;
    // Con datos de prueba: el pedido real que dispara abrir la solapa los pisaría.
    for (let k = 0; k < 120 && FX.pidiendo; k++) await espera(250);
    const traer = fxTraer; fxTraer = async () => {};
    try {
      FX.ci = null; FX.ciErr = 'prueba';
      const L = { al30: { bid: 1000, ask: 1010 }, al30d: { bid: 0.5, ask: 0.51 }, al30c: { bid: 0.48, ask: 0.49 } };
      const c = fxCalc(L, 1500);
      out.cuentas = cerca(c.mep.bid, 1000 / 0.51) && cerca(c.mep.ask, 1010 / 0.5) && cerca(c.ccl.bid, 1000 / 0.49) && cerca(c.ccl.ask, 1010 / 0.48)
        && cerca(c.canje.bid, 0.5 / 0.49 - 1) && cerca(c.canje.ask, 0.51 / 0.48 - 1) && cerca(c.brecha.bid, 1000 / 0.51 / 1500 - 1)
        && fxCalc({ al30: { bid: 1000, ask: null }, al30d: L.al30d, al30c: L.al30c }).mep.ask === null && fxLibro(0) === null;
      switchSection('pesos'); switchTab('fx'); await espera(300);
      FX.libro = L; fxPintar();
      // Cada instrumento en su caja; celda por celda, porque el textContent de
      // la fila las pega.
      const caja = k => document.querySelector(`#page-fx .fx-caja[data-fx="${k}"]`);
      const filasDe = k => [...(caja(k) ? caja(k).querySelectorAll('tbody tr') : [])].map(tr => [...tr.cells].map(td => td.textContent.replace(/\s+/g, ' ').trim()).join(' '));
      const n2 = v => v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const pg = document.getElementById('page-fx');
      out.orden = [...pg.querySelectorAll('.fx-caja')].map(c => c.dataset.fx).join('|');
      out.filas = out.orden === 'spot|mep|cable|canje|brecha|riesgo|al30' && !!caja('spot').querySelector('.fx-spot') && !!caja('riesgo').querySelector('.fx-spot')
        && ['mep', 'cable', 'canje'].every(k => filasDe(k).length === 2 && /^T\+0/.test(filasDe(k)[0]) && /^T\+1/.test(filasDe(k)[1]))
        && filasDe('brecha').length === 1 && /^T\+0/.test(filasDe('brecha')[0]);
      // "De dónde sale" no se ve: va en el globo del título de cada caja.
      out.sinFuente = !/De dónde sale/i.test(pg.textContent) && /AL30D \/ AL30C/.test(caja('canje').querySelector('.fx-caja-tit').title)
        && /AL30 \/ AL30D/.test(caja('mep').querySelector('.fx-caja-tit').title);
      out.t1 = filasDe('mep')[1].includes(n2(1000 / 0.51)) && filasDe('mep')[1].includes(n2(1010 / 0.5)) && filasDe('canje')[1].includes('+' + n2((0.5 / 0.49 - 1) * 100) + '%');
      out.t0 = ['mep', 'cable', 'canje', 'brecha'].every(k => { const tr = caja(k).querySelector('tbody tr');
        return tr.classList.contains('fx-vacio') && /BYMA.*no responde/.test(tr.title) && (filasDe(k)[0].match(/—/g) || []).length === 3; });
      out.puntas = filasDe('al30').length === 3;
      out.sub = [...document.querySelectorAll('#page-fx .calc-nav button')].some(b => b.textContent === 'FX');
      switchSection('usd'); switchUsdTab('usd-fx'); await espera(300);
      out.usd = getComputedStyle(document.getElementById('page-usd-fx')).display !== 'none'
        && document.querySelectorAll('#page-usd-fx .fx-caja').length === 7
        && [...document.querySelectorAll('#page-usd-fx .calc-nav button')].some(b => b.textContent === 'FX');
    } catch (e) { out.err = e.message; }
    finally { fxTraer = traer; FX.libro = antes; FX.ci = antesCi.ci; FX.ciErr = antesCi.err; fxPintar(); switchSection('pesos'); switchTab('breakeven'); }
    return out;
  });
  check(fxs.cuentas, 'FX: MEP y cable cruzando las puntas del AL30, canje directo entre AL30D y AL30C, brecha sobre el spot', JSON.stringify(fxs));
  check(fxs.filas && fxs.t1 && fxs.puntas && fxs.sub, 'FX: spot, MEP, cable, canje, brecha y riesgo país, cada uno en su caja, y las puntas del AL30 abajo', JSON.stringify(fxs));
  check(fxs.sinFuente, 'FX: sin la columna «De dónde sale»; cómo se calcula va en el globo del título de cada caja', JSON.stringify(fxs));
  check(fxs.t0, 'FX: sin el contado de BYMA, T+0 queda vacío y dice por qué', JSON.stringify(fxs));
  check(fxs.usd, 'FX: también en Calculadoras de dólares', JSON.stringify(fxs));

  // Una emisión posterior al vencimiento es un error de carga: la marca lo dice
  // y los formularios de alta no la dejan pasar. Y en el tema claro, el dato de
  // las calculadoras va en negro, como el Px equiv.
  // La fecha de fixing al lado del vencimiento: CER y TAMAR, 10 hábiles antes;
  // dollar linked, 3 hábiles antes (la misma regla que FIJADOS).
  console.log('\nCalculadoras: fecha de fixing');
  const fixC = await page.evaluate(async () => {
    const out = {};
    out.regla = calcFechaFixing('cer', '2027-06-30') === fmtDate(restarHabiles(parseDate('2027-06-30'), 10))
      && calcFechaFixing('tamar', '2027-06-30') === fmtDate(restarHabiles(parseDate('2027-06-30'), 10))
      && calcFechaFixing('dlk', '2027-06-30') === fmtDate(restarHabiles(parseDate('2027-06-30'), 3)) && calcFechaFixing('cer', null) === null;
    for (const [fam, tab] of [['cer', 'cer'], ['tamar', 'tamar'], ['dlk', 'dlk']]) {
      switchSection('pesos'); switchTab(tab);
      await new Promise(r => setTimeout(r, 900));
      const tb = document.getElementById(fam + '-table-body'), t = tb.closest('table');
      const cab = [...t.querySelectorAll('thead th')].map(th => th.textContent.replace(/[↑↓▲▼]/g, '').trim());
      const iv = cab.indexOf('Vto'), ifx = cab.indexOf('Fecha fixing');
      const fila = [...tb.querySelectorAll('tr')].find(tr => tr.children.length === cab.length);
      let celda = null, esperado = null;
      if (fila) {
        const vto = fila.children[iv].textContent.trim().split('/').reverse().join('-');
        esperado = betrF(calcFechaFixing(fam, vto));
        celda = fila.children[ifx].textContent.trim();
      }
      out[fam] = { junto: iv >= 0 && ifx === iv + 1, celda, esperado, ok: !fila || celda === esperado, filas: !!fila };
    }
    return out;
  });
  check(fixC.regla, 'fecha de fixing: CER y TAMAR 10 hábiles antes del vencimiento, dollar linked 3', JSON.stringify(fixC));
  for (const fam of ['cer', 'tamar', 'dlk']) {
    const x = fixC[fam] || {};
    if (!x.filas) omitir(`fecha de fixing en ${fam}`, 'sin bonos en la tabla');
    else check(x.junto && x.ok, `${fam}: la columna Fecha fixing va al lado del vencimiento y sigue la regla`, JSON.stringify(x));
  }

  console.log('\nCalculadoras: fechas de alta y tema claro');
  const calF = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, hoy = hoyAR(), dia = n => fmtDate(new Date(parseDate(hoy).getTime() + n * 864e5));
    out.mal = /emisión mal cargada/.test(altasMarca('2027-11-30', '2027-03-12')) && /fecha-mal/.test(altasMarca('2027-11-30', '2027-03-12'));
    out.liquidar = /por liquidar/.test(altasMarca(dia(5), dia(400))) && altasMarca(dia(-3), dia(400)) === '' && altasMarca('', dia(400)) === '';
    const al = window.alert; let avisos = 0; window.alert = () => { avisos++; };
    try { out.valida = fechasAltaMal('2027-11-30', '2027-03-12') === true && fechasAltaMal('2026-11-30', '2027-03-12') === false && avisos === 1; }
    finally { window.alert = al; }
    out.formularios = [saveModal, cerSaveModal, tamarSaveModal, dlkSaveModal, bopSaveModal].every(f => String(f).includes('fechasAltaMal('));
    // Tema claro
    const previo = localStorage.getItem('bonosAR_theme') || 'dark';
    const negro = el => !!el && getComputedStyle(el).color === 'rgb(7, 16, 7)';
    try {
      setTheme('light');
      switchSection('pesos'); switchTab('lecap'); await espera(400);
      const tr = document.querySelector('#table-body tr');
      out.tf = !!tr && negro(tr.querySelector('.c-ticker')) && negro(tr.querySelector('.c-date')) && negro(tr.querySelector('.c-muted'))
        && (!tr.querySelector('.c-green') || negro(tr.querySelector('.c-green')));
      const v = tr && tr.querySelector('.c-chg-pos,.c-chg-neg');
      out.variacion = !v || !negro(v);
      switchTab('dlk'); await espera(300);
      const trd = document.querySelector('#dlk-table-body tr');
      out.dlk = !trd || negro(trd.querySelector('.c-dato'));
      switchSection('usd'); switchUsdTab('usd-globales'); await espera(600);
      const tru = document.querySelector('#glo-summary-table tbody tr');
      out.usd = !tru || (negro(tru.querySelector('td.usd-tk')) && [...tru.querySelectorAll('td.usd-dato')].every(negro));
      setTheme('dark'); await espera(100);
      out.oscuro = !tru || !negro(tru.querySelector('td.usd-tk'));
    } catch (e) { out.err = e.message; }
    finally { setTheme(previo === 'mid' || previo === 'light' ? previo : 'dark'); switchSection('pesos'); switchTab('breakeven'); }
    return out;
  });
  check(calF.mal && calF.liquidar, 'una emisión posterior al vencimiento se marca "emisión mal cargada", no "por liquidar"', JSON.stringify(calF));
  check(calF.valida && calF.formularios, 'los cinco formularios de alta piden la emisión antes del vencimiento', JSON.stringify(calF));
  check(calF.tf && calF.variacion && calF.dlk && calF.usd && calF.oscuro && !calF.err,
        'tema claro: el dato de las calculadoras en negro, la variación con su color, y el tema oscuro sin cambios', JSON.stringify(calF));

  // T+0 del contado de BYMA, con su hora, y la variación de cada dólar y plazo
  // contra el cierre de la rueda anterior en ese plazo.
  const fxv = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, bk = { libro: FX.libro, ci: FX.ci, ciHora: FX.ciHora, ciErr: FX.ciErr, cb: FX.cierreByma, hist: FX.hist, fuente: FX.fuente, sp: A3500_LIVE };
    const n2 = v => v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const f = (x, pp) => (x >= 0 ? '+' : '') + n2(x) + (pp ? ' pp' : '%');
    for (let k = 0; k < 120 && FX.pidiendo; k++) await espera(250);
    const traer = fxTraer; fxTraer = async () => {};
    try {
      const it = (s, st, bid, ask, trade, prev, hora) => ({ symbol: s, settlementType: st, bidPrice: bid, offerPrice: ask, trade, previousClosingPrice: prev, tradeHour: hora });
      const by = fxDeByma([it('AL30', '1', 1010, 1020, 1015, 1000, '11:20:05'), it('AL30D', '1', 0.5, 0.51, 0.505, 0.5, '11:27:01'), it('AL30C', '1', 0.48, 0.49, 0.485, 0.47, '11:25'),
        it('AL30', '2', 1000, 1010, 1005, 990, '11:27'), it('AL30D', '2', 0.49, 0.5, 0.495, 0.49, '11:27'), it('AL30C', '2', 0.47, 0.48, 0.475, 0.46, '11:27'), it('GD30', '1', 1, 2, 1, 1, '11:59')]);
      out.byma = by.hora === '11:27' && by.ci.al30.bid === 1010 && by.h24.al30c.ask === 0.48 && by.cierre[0].al30 === 1000 && by.cierre[1].al30d === 0.49 && !by.ci.gd30;
      FX.libro = { al30: { bid: 1000, ask: 1010, c: 1005 }, al30d: { bid: 0.5, ask: 0.51, c: 0.505 }, al30c: { bid: 0.48, ask: 0.49, c: 0.485 } };
      FX.fuente = 'data912'; FX.ci = by.ci; FX.ciHora = by.hora; FX.ciErr = null; FX.cierreByma = by.cierre;
      FX.hist = { ant: cantRuedaAnt(), m: { al30: 980, al30d: 0.5, al30c: 0.47 } };
      A3500_LIVE = { valor: 1500, hora: '12:00', plazo: '000', variacion: 0.5 };
      switchSection('pesos'); switchTab('fx'); await espera(200); fxPintar();
      const caja = k => document.querySelector(`#page-fx .fx-caja[data-fx="${k}"]`);
      const celdas = (k, i) => [...caja(k).querySelectorAll('tbody tr')[i].cells];
      const v = (k, i) => celdas(k, i)[3].textContent.trim();
      // El medio de las puntas contra el mismo cruce con los cierres: en 24 hs
      // los del histórico de data912; en contado, los de BYMA.
      const spC = 1500 / 1.005;
      out.var = { mep1: v('mep', 1), mep1e: f(((1000 / 0.51 + 1010 / 0.5) / 2 / (980 / 0.5) - 1) * 100),
        mep0: v('mep', 0), mep0e: f(((1010 / 0.51 + 1020 / 0.5) / 2 / (1000 / 0.5) - 1) * 100),
        cj1: v('canje', 1), cj1e: f(((0.5 / 0.49 - 1 + 0.51 / 0.48 - 1) / 2 - (0.5 / 0.47 - 1)) * 100, true),
        br: v('brecha', 0), bre: f(((1010 / 0.51 + 1020 / 0.5) / 2 / 1500 - 1 - (1000 / 0.5 / spC - 1)) * 100, true),
        th: [...caja('cable').querySelectorAll('thead th')].map(x => x.textContent).join('|') };
      out.var.ok = out.var.mep1 === out.var.mep1e && out.var.mep0 === out.var.mep0e && out.var.cj1 === out.var.cj1e && out.var.br === out.var.bre && out.var.th === 'Plazo|Bid|Offer|Var.';
      out.t0 = celdas('mep', 0)[0].textContent.includes('BYMA 11:27') && !caja('mep').querySelector('tbody tr').classList.contains('fx-vacio')
        && /20 minutos/.test(celdas('mep', 0)[0].title) && caja('al30').querySelectorAll('tbody tr')[0].cells[1].textContent.trim() === '1.010,00';
      out.spot = /\+0,50%/.test(caja('spot').textContent) && caja('spot').textContent.includes(n2(spC));
      out.globo = /medio de las puntas/.test(celdas('mep', 1)[3].title) && /histórico de data912/.test(celdas('mep', 1)[3].title) && /BYMA/.test(celdas('mep', 0)[3].title);
      // Sin el histórico de esa rueda, el cierre de 24 hs de BYMA.
      FX.hist = { ant: '2000-01-03', m: { al30: 1, al30d: 1, al30c: 1 } }; fxPintar();
      out.respaldo = v('mep', 1) === f(((1000 / 0.51 + 1010 / 0.5) / 2 / (990 / 0.49) - 1) * 100) && /BYMA/.test(celdas('mep', 1)[3].title);
      switchSection('usd'); switchUsdTab('usd-fx'); await espera(200); fxPintar();
      out.usd = document.querySelectorAll('#page-usd-fx .fx-caja td.fx-var').length === 7;
    } catch (e) { out.err = e.message; }
    finally {
      fxTraer = traer;
      Object.assign(FX, { libro: bk.libro, ci: bk.ci, ciHora: bk.ciHora, ciErr: bk.ciErr, cierreByma: bk.cb, hist: bk.hist, fuente: bk.fuente });
      A3500_LIVE = bk.sp; fxPintar(); switchSection('pesos'); switchTab('breakeven');
    }
    return out;
  });
  check(fxv.byma && fxv.t0, 'FX: T+0 sale del contado de BYMA, con la hora del último operado a la vista', JSON.stringify(fxv));
  check(fxv.var && fxv.var.ok && fxv.spot && fxv.globo && fxv.respaldo && fxv.usd,
        'FX: cada dólar y plazo varía contra el cierre anterior de ese plazo (canje y brecha en pp), también en dólares', JSON.stringify(fxv));
  // T+0 en vivo del Trader de la mesa: sólo para el equipo, mientras llegue, y
  // sin mezclar especies con BYMA.
  const fxw = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, bk = { libro: FX.libro, ci: FX.ci, ciHora: FX.ciHora, ciErr: FX.ciErr, cb: FX.cierreByma, hist: FX.hist, fuente: FX.fuente, vivo: FX.vivo, vivoErr: FX.vivoErr, eq: BRIEF_EQUIPO, sp: A3500_LIVE };
    const n2 = v => v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const f = x => (x >= 0 ? '+' : '') + n2(x) + '%';
    for (let k = 0; k < 120 && FX.pidiendo; k++) await espera(250);
    // Ni el pedido real ni el reloj de 10 segundos pisan los datos de prueba.
    const traer = fxTraer, leer = fxLeerVivo, tic = fxVivoTic, enRueda = fxEnRueda;
    let pedidos = 0, filas = [];
    fxTraer = async () => {}; fxVivoTic = async () => {};
    fxLeerVivo = async () => { pedidos++; return filas.map(x => ({ ...x })); };
    try {
      FX.libro = { al30: { bid: 1000, ask: 1010, c: 1005 }, al30d: { bid: 0.5, ask: 0.51, c: 0.505 }, al30c: { bid: 0.48, ask: 0.49, c: 0.485 } };
      FX.fuente = 'data912'; FX.hist = null; A3500_LIVE = null;
      FX.ci = { al30: { bid: 1010, ask: 1020, c: 1015 }, al30d: { bid: 0.5, ask: 0.51, c: 0.505 }, al30c: { bid: 0.48, ask: 0.49, c: 0.485 } };
      FX.ciHora = '11:27'; FX.ciErr = null; FX.cierreByma = { 0: { al30: 1000, al30d: 0.5, al30c: 0.47 }, 1: {} };
      const ahora = new Date().toISOString(), viejo = new Date(Date.now() - 5 * 60000).toISOString();
      filas = [
        { especie: 'AL30', bid: 1100, offer: 1110, ultimo: 1105, cierre_ant: 1050, operado: '2026-11-30T17:52:40+00:00', recibido: ahora },
        { especie: 'AL30D', bid: 0.55, offer: 0.56, ultimo: 0.555, cierre_ant: 0.54, operado: '2026-11-30T17:52:30+00:00', recibido: ahora },
        { especie: 'AL30C', bid: 0.53, offer: 0.54, ultimo: 0.535, cierre_ant: 0.52, operado: '2026-11-30T17:51:00+00:00', recibido: ahora },
      ];
      // Fuera del equipo ni se pide: T+0 es el de BYMA.
      BRIEF_EQUIPO = false;
      await fxTraerVivo();
      out.fuera = pedidos === 0 && FX.vivo === null && fxLibro(0) === FX.ci;
      // Del equipo, con las tres especies recién llegadas: T+0 en vivo, con sus cierres.
      BRIEF_EQUIPO = true;
      const cambio = await fxTraerVivo();
      switchSection('pesos'); switchTab('fx'); await espera(200); fxPintar();
      const caja = k => document.querySelector(`#page-fx .fx-caja[data-fx="${k}"]`);
      const celdas = (k, i) => [...caja(k).querySelectorAll('tbody tr')[i].cells];
      out.vivo = { cambio, pedidos, plazo: celdas('mep', 0)[0].textContent.replace(/\s+/g, ' ').trim(),
        bid: celdas('mep', 0)[1].textContent.trim(), bide: n2(1100 / 0.56),
        v: celdas('mep', 0)[3].textContent.trim(), ve: f(((1100 / 0.56 + 1110 / 0.55) / 2 / (1050 / 0.54) - 1) * 100),
        globo: celdas('mep', 0)[3].title, al30: caja('al30').querySelectorAll('tbody tr')[0].cells[1].textContent.trim(),
        t1: celdas('mep', 1)[1].textContent.trim(), hora: document.querySelector('#page-fx .fx-hora').textContent };
      out.vivo.ok = cambio && pedidos === 1 && /en vivo 14:52:40/.test(out.vivo.plazo) && !/BYMA/.test(out.vivo.plazo)
        && out.vivo.bid === out.vivo.bide && out.vivo.v === out.vivo.ve && /Trader/.test(out.vivo.globo)
        && out.vivo.al30 === '1.100,00' && out.vivo.t1 === n2(1000 / 0.51) && /T\+0 en vivo del Trader, último operado 14:52:40/.test(out.vivo.hora);
      // Lo mismo otra vez no repinta.
      out.quieto = (await fxTraerVivo()) === false;
      switchSection('usd'); switchUsdTab('usd-fx'); await espera(200); fxPintar();
      out.usd = /en vivo/.test(document.querySelector('#page-usd-fx .fx-caja[data-fx="mep"] tbody tr').cells[0].textContent);
      switchSection('pesos'); switchTab('fx'); await espera(200);
      // El de 24 hs, con las mismas especies y " 24HS": T+1 en vivo, aparte del contado, con sus cierres.
      const f24 = [
        { especie: 'AL30 24HS', bid: 1200, offer: 1210, ultimo: 1205, cierre_ant: 1150, operado: '2026-11-30T17:52:45+00:00', recibido: ahora },
        { especie: 'AL30D 24HS', bid: 0.6, offer: 0.61, ultimo: 0.605, cierre_ant: 0.59, operado: '2026-11-30T17:52:35+00:00', recibido: ahora },
        { especie: 'AL30C 24HS', bid: 0.58, offer: 0.59, ultimo: 0.585, cierre_ant: 0.57, operado: '2026-11-30T17:51:05+00:00', recibido: ahora },
      ];
      const t0Solo = filas;
      filas = t0Solo.concat(f24);
      const t1 = out.t1vivo = { cambio: await fxTraerVivo() };
      fxPintar();
      t1.plazo = celdas('mep', 1)[0].textContent.replace(/\s+/g, ' ').trim();
      t1.bid = celdas('mep', 1)[1].textContent.trim(); t1.bide = n2(1200 / 0.61);
      t1.v = celdas('mep', 1)[3].textContent.trim(); t1.ve = f(((1200 / 0.61 + 1210 / 0.6) / 2 / (1150 / 0.59) - 1) * 100);
      t1.t0 = celdas('mep', 0)[1].textContent.trim(); t1.hora = document.querySelector('#page-fx .fx-hora').textContent;
      t1.ok = t1.cambio === true && fxLibro(1) === FX.vivo.p24.libro && fxLibro(0) === FX.vivo.libro && /en vivo 14:52:45/.test(t1.plazo)
        && t1.bid === t1.bide && t1.v === t1.ve && t1.t0 === n2(1100 / 0.56) && /T\+1 en vivo del Trader, último operado 14:52:45/.test(t1.hora);
      // Si el de 24 hs deja de llegar, T+1 vuelve a data912 y el contado sigue en vivo.
      filas = t0Solo.concat(f24.map(x => ({ ...x, recibido: viejo })));
      await fxTraerVivo(); fxPintar();
      t1.vuelve = fxLibro(1) === FX.libro && fxLibro(0) === FX.vivo.libro && celdas('mep', 1)[1].textContent.trim() === n2(1000 / 0.51)
        && !/en vivo/.test(celdas('mep', 1)[0].textContent) && /en vivo/.test(celdas('mep', 0)[0].textContent);
      filas = t0Solo;
      await fxTraerVivo();
      // Una especie que dejó de llegar: T+0 vuelve entero a BYMA.
      filas = filas.map(x => x.especie === 'AL30C' ? { ...x, recibido: viejo } : x);
      out.mezcla = (await fxTraerVivo()) === true && fxLibro(0) === FX.ci;
      // La hoja congelada: BYMA con su demora, y arriba dice desde cuándo no llega.
      filas = filas.map(x => ({ ...x, recibido: viejo }));
      await fxTraerVivo(); fxPintar();
      out.cortado = { plazo: celdas('mep', 0)[0].textContent, hora: document.querySelector('#page-fx .fx-hora').textContent };
      out.cortado.ok = /BYMA 11:27/.test(out.cortado.plazo) && !/en vivo/.test(out.cortado.plazo) && /cortado desde las \d\d:\d\d:\d\d/.test(out.cortado.hora)
        && /BYMA/.test(celdas('mep', 0)[3].title);
      // En plena rueda, más de 5 minutos sin llegar: el aviso arriba, en pesos y
      // en dólares, con el día si el corte es de otro día; fuera de la rueda, no.
      const aviso = sel => { const a = document.querySelector(`${sel} .fx-aviso-vivo`); return a ? a.textContent : null; };
      fxEnRueda = () => false; await fxTraerVivo(); fxPintar();
      out.aviso = { fuera: aviso('#page-fx') };
      fxEnRueda = () => true;
      filas = filas.map(x => ({ ...x, recibido: new Date(Date.now() - 10 * 60000).toISOString() }));
      out.aviso.cambia = await fxTraerVivo(); fxPintar();
      out.aviso.hoy = aviso('#page-fx');
      filas = filas.map(x => ({ ...x, recibido: '2026-12-09T20:05:00Z' }));
      await fxTraerVivo(); fxPintar();
      out.aviso.otroDia = aviso('#page-fx'); out.aviso.hora = document.querySelector('#page-fx .fx-hora').textContent;
      switchSection('usd'); switchUsdTab('usd-fx'); await espera(200); fxPintar();
      out.aviso.usd = aviso('#page-usd-fx');
      switchSection('pesos'); switchTab('fx'); await espera(200);
      filas = filas.map(x => ({ ...x, recibido: new Date().toISOString() }));
      await fxTraerVivo(); fxPintar();
      out.aviso.vuelve = aviso('#page-fx');
      fxEnRueda = enRueda;
      out.aviso.ok = out.aviso.fuera === null && out.aviso.cambia === true
        && /no llega desde las \d\d:\d\d:\d\d: T\+0 sale de BYMA/.test(out.aviso.hoy || '')
        && /no llega desde el \S+ 09\/12 a las 17:05/.test(out.aviso.otroDia || '')
        && /cortado desde el \S+ 09\/12 a las 17:05/.test(out.aviso.hora)
        && /no llega desde el/.test(out.aviso.usd || '') && out.aviso.vuelve === null;
      filas = filas.map(x => ({ ...x, recibido: viejo }));
      // Sin la tabla todavía, el equipo ve qué falta.
      fxLeerVivo = async () => { throw new Error(fxVivoErr({ message: 'relation "public.fx_t0" does not exist' })); };
      await fxTraerVivo(); fxPintar();
      out.sinTabla = /supabase\/fx-t0\.sql/.test(document.querySelector('#page-fx .fx-hora').textContent) && fxLibro(0) === FX.ci;
      // Fuera del equipo (o al cerrar sesión) se olvida.
      fxLeerVivo = async () => { pedidos++; return filas; };
      BRIEF_EQUIPO = false; filas = filas.map(x => ({ ...x, recibido: ahora }));
      await fxTraerVivo(); fxPintar();
      out.olvido = FX.vivo === null && fxLibro(0) === FX.ci && !/Trader|en vivo/.test(document.querySelector('#page-fx .fx-hora').textContent);
    } catch (e) { out.err = e.message; }
    finally {
      fxTraer = traer; fxLeerVivo = leer; fxVivoTic = tic; fxEnRueda = enRueda; BRIEF_EQUIPO = bk.eq;
      Object.assign(FX, { libro: bk.libro, ci: bk.ci, ciHora: bk.ciHora, ciErr: bk.ciErr, cierreByma: bk.cb, hist: bk.hist, fuente: bk.fuente, vivo: bk.vivo, vivoErr: bk.vivoErr });
      A3500_LIVE = bk.sp; fxPintar(); switchSection('pesos'); switchTab('breakeven');
    }
    return out;
  });
  check(fxw.fuera && fxw.vivo && fxw.vivo.ok && fxw.quieto && fxw.usd,
        'FX: para el equipo, T+0 en vivo del Trader de la mesa, con la hora del último operado y sus cierres; afuera ni se pide', JSON.stringify(fxw));
  check(fxw.t1vivo && fxw.t1vivo.ok && fxw.t1vivo.vuelve,
        'FX: para el equipo, T+1 también en vivo del Trader (las especies de 24 hs), aparte del contado; si deja de llegar, vuelve a data912', JSON.stringify(fxw.t1vivo || fxw.err));
  check(fxw.mezcla && fxw.cortado && fxw.cortado.ok && fxw.sinTabla && fxw.olvido,
        'FX: si el Trader deja de mandar (aunque sea una especie) T+0 vuelve entero a BYMA, y al equipo se le dice por qué', JSON.stringify(fxw));
  check(fxw.aviso && fxw.aviso.ok,
        'FX: en plena rueda, con el vivo cortado más de 5 minutos, el equipo ve un aviso con desde cuándo (y el día si no es hoy), en pesos y en dólares', JSON.stringify(fxw.aviso || fxw.err));
  // Con BYMA de verdad: el contado tiene que andar cerca del 24 hs.
  const fxr = await page.evaluate(async () => {
    try { await Promise.race([fxTraer(true), new Promise(r => setTimeout(r, 30000))]); } catch (e) {}
    const c0 = fxCalc(fxLibro(0), null), c1 = fxCalc(fxLibro(1), null), m0 = fxRef(c0.mep), m1 = fxRef(c1.mep);
    return { ci: !!FX.ci, err: FX.ciErr, hora: FX.ciHora, m0, m1 };
  });
  if (!fxr.ci) omitir('FX: el contado real de BYMA', 'BYMA no respondió: ' + fxr.err);
  else if (!(fxr.m0 > 0 && fxr.m1 > 0)) omitir('FX: el contado real de BYMA', 'sin puntas ni operaciones de contado ahora');
  else check(Math.abs(fxr.m0 / fxr.m1 - 1) < 0.03 && /^\d\d:\d\d$/.test(fxr.hora || ''),
        'FX: el contado real de BYMA llega, con su hora, y su MEP anda cerca del de 24 hs', JSON.stringify(fxr));

  // Comentario: el Morning Brief, privado del equipo. Lo da la base (RLS); acá
  // se reemplaza la lectura para no depender de Supabase ni de una sesión.
  console.log('\nComentario: el Morning Brief del equipo');
  const brf = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const real = { ultimo: briefLeerUltimo, fechas: briefLeerFechas, dia: briefLeerDia, isAdmin: window.isAdmin, user: SUPA_USER, equipo: BRIEF_EQUIPO, lectTraer: briefLectoresTraer };
    const guard = { data: BRIEF_DATA, hist: BRIEF_HIST, ver: BRIEF_VER, lect: BRIEF_LECT };
    const md = ['Actualizado: prueba. **Negrita** <script>window.__brief=1</script> <img src=x onerror="window.__brief=2">', '',
      '## 1. Global Market Overview', '', '- Uno con [fuente](https://www.reuters.com/a?b=1&c=2)', '- Dos con [malo](javascript:alert(1))', '',
      '## 4. Rates', '', '| Bono | Nivel | 1D |', '|---|---:|---:|', '| UST 10Y | 4,11% | +1 pb |', '| UST 2Y | 3,52% | −2 pb |'].join('\n');
    const fila = (f, m) => ({ fecha: f, generado: f + 'T12:35:00+00:00', actualizado: f.split('-').reverse().join('/') + ' 09:35 ART', palabras: 40, markdown: m,
      fuentes: [{ titulo: 'Reuters', url: 'https://www.reuters.com/' }, { titulo: 'malo', url: 'javascript:alert(1)' }], modelo: 'x' });
    // La base de mentira: cuatro días, el último hoy.
    const hoy = hoyAR(), dia = n => fmtDate(new Date(parseDate(hoy).getTime() - n * 864e5));
    let base = { [hoy]: fila(hoy, md), [dia(1)]: fila(dia(1), '## Del ayer'), [dia(4)]: fila(dia(4), '## Del de hace cuatro') };
    let falla = null;
    briefLeerUltimo = async () => { if (falla) throw new Error(falla); const k = Object.keys(base).sort().pop(); return k ? base[k] : null; };
    briefLeerFechas = async () => { if (falla) throw new Error(falla); return Object.keys(base).sort().reverse(); };
    briefLeerDia = async f => base[f] || null;
    try {
      // Sin sesión: la solapa no se ve, y aunque se abra no muestra el brief
      SUPA_USER = null; BRIEF_EQUIPO = false; authUpdateAdminUI();
      out.oculta = getComputedStyle(document.getElementById('nav-comentario')).display === 'none' && getComputedStyle(document.getElementById('nav-usd-comentario')).display === 'none';
      BRIEF_DATA = null; switchSection('pesos'); switchTab('comentario'); await espera(200);
      const box = () => document.querySelector('#page-comentario > .brief');
      out.sinAcceso = /es del equipo/.test(box().textContent) && !box().querySelector('.brief-md');
      // Una cuenta de la lista: se ve la solapa y el brief, pero no la lista de lectores
      SUPA_USER = { id: 'x', email: 'equipo@ejemplo.com' }; BRIEF_EQUIPO = true; authUpdateAdminUI();
      out.equipoVe = getComputedStyle(document.getElementById('nav-comentario')).display !== 'none';
      await briefCargar('ars', true); await espera(100);
      const b = box();
      out.render = b.querySelectorAll('.brief-md h2').length === 2 && b.querySelectorAll('.brief-md tbody tr').length === 2
        && b.querySelectorAll('.brief-md td.num').length === 4 && !b.querySelector('[data-b="aviso"]').textContent
        && b.querySelector('[data-b="lect"]').hidden === true;
      out.seguro = window.__brief === undefined && !b.querySelector('.brief-md script, .brief-md img')
        && [...b.querySelectorAll('a')].every(a => /^https:\/\//.test(a.getAttribute('href'))) && b.querySelectorAll('a').length === 2;
      // Los anteriores: uno por día, sin repetir el último
      const sel = () => document.getElementById('brief-sel-ars');
      const opciones = () => [...sel().options].filter(o => !o.disabled).map(o => o.value || 'ultimo');
      out.lista = opciones().join('|') === ['ultimo', dia(1), dia(4)].join('|');
      await briefVer(dia(4));
      out.anterior = /Del de hace cuatro/.test(box().querySelector('.brief-md').textContent) && /anterior/.test(box().querySelector('[data-b="aviso"]').textContent);
      await briefVer('');
      out.vuelve = box().querySelectorAll('.brief-md h2').length === 2 && !/anterior/.test(box().querySelector('[data-b="aviso"]').textContent);
      // Antes de correr el SQL: lo dice
      falla = 'falta crear la tabla en Supabase: corré supabase/brief.sql'; BRIEF_DATA = null;
      await briefCargar('ars', true);
      out.sinTabla = /supabase\/brief\.sql/.test(box().textContent);
      falla = null;
      // Sin briefs todavía
      base = {}; await briefCargar('ars', true);
      out.falta = /Todavía no hay brief/.test(box().textContent);
      // El admin ve la lista de lectores
      window.isAdmin = () => true;
      briefLectoresTraer = async () => { BRIEF_LECT = [{ email: 'uno@ejemplo.com' }, { email: 'dos@ejemplo.com' }]; };
      await briefLectoresPintar('ars', true);
      const lect = box().querySelector('[data-b="lect"]');
      out.lectores = lect.hidden === false && lect.querySelectorAll('.brief-lect-fila').length === 2 && /uno@ejemplo\.com/.test(lect.textContent);
      window.isAdmin = real.isAdmin;
      // Al cerrar sesión se olvida: la cuenta deja de ser del equipo y el brief se borra de la página
      briefOlvidar();
      out.olvida = BRIEF_DATA === null && BRIEF_EQUIPO === false && !document.querySelector('#page-comentario > .brief .brief-md');
      // El mismo en dólares
      base = { [hoy]: fila(hoy, '## Uno') }; BRIEF_EQUIPO = true; BRIEF_DATA = null;
      switchSection('usd'); switchUsdTab('usd-comentario'); await espera(300);
      out.usd = !!document.querySelector('#page-usd-comentario > .brief .brief-md h2');
    } catch (e) { out.err = e.message; }
    finally {
      briefLeerUltimo = real.ultimo; briefLeerFechas = real.fechas; briefLeerDia = real.dia; briefLectoresTraer = real.lectTraer;
      window.isAdmin = real.isAdmin; SUPA_USER = real.user; BRIEF_EQUIPO = real.equipo;
      BRIEF_DATA = guard.data; BRIEF_HIST = guard.hist; BRIEF_VER = guard.ver; BRIEF_LECT = guard.lect;
      authUpdateAdminUI(); switchSection('pesos'); switchTab('breakeven');
    }
    return out;
  });
  check(brf.oculta && brf.sinAcceso, 'el brief es del equipo: sin sesión la solapa no se ve, y abierta igual no lo muestra', JSON.stringify(brf));
  check(brf.equipoVe && brf.render, 'una cuenta de la lista ve la solapa y el brief, con sus secciones y sus tablas', JSON.stringify(brf));
  check(brf.seguro === true, 'el brief no ejecuta nada de lo que trae, y sus links son sólo http o https', JSON.stringify(brf));
  check(brf.lista && brf.anterior && brf.vuelve, 'los briefs anteriores, uno por día: elegir uno lo muestra y «Último» vuelve', JSON.stringify(brf));
  check(brf.sinTabla && brf.falta, 'antes de crear la tabla lo dice, y sin briefs también', JSON.stringify(brf));
  check(brf.lectores && brf.olvida, 'sólo el admin ve la lista de lectores; al cerrar sesión el brief se olvida', JSON.stringify(brf));
  check(brf.usd === true, 'el mismo brief en Comentario de dólares', JSON.stringify(brf));

  // Descuento: el conversor TNA ⇄ TEA ⇄ TEM, intercambiable, en las dos secciones.
  console.log('\nDescuento: conversor de tasas');
  const conv = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, antes = JSON.parse(JSON.stringify(DESC_CONV));
    const cerca = (a, b) => Math.abs(parseFloat(a) - b) < 1e-3;
    try {
      switchSection('pesos'); switchTab('descuento'); await espera(300);
      const $ = x => document.getElementById('desc-' + x + '-pesos');
      const escribir = (x, v) => { $(x).value = String(v); $(x).dispatchEvent(new Event('input', { bubbles: true })); };
      // Las mismas cuentas que la tasa fija: calcTIR y calcTEM
      escribir('cdias', 30); escribir('ctna', 30);
      const tea = calcTIR(30, 30), tem = calcTEM(tea);
      out.desdeTna = cerca($('ctea').value, tea) && cerca($('ctem').value, tem) && $('ctea').classList.contains('desc-calc') && !$('ctna').classList.contains('desc-calc');
      // Desde la TEM: 2% mensual es 26,82% anual
      escribir('ctem', 2);
      const tea2 = temToTIR(2);
      out.desdeTem = cerca($('ctea').value, tea2) && Math.abs(tea2 - 26.8242) < 1e-3 && cerca($('ctna').value, tirToTNA(tea2, 30)) && $('ctna').classList.contains('desc-calc');
      // Desde la TEA, y de ida y vuelta da lo mismo
      escribir('ctea', 40);
      const tnaV = parseFloat($('ctna').value);
      escribir('ctna', tnaV);
      out.idaVuelta = cerca($('ctea').value, 40);
      // Cambiar los días recalcula desde la última escrita (la TNA): la TEA cambia
      const tea30 = parseFloat($('ctea').value);
      escribir('cdias', 90);
      out.dias = cerca($('ctna').value, tnaV) && cerca($('ctea').value, calcTIR(tnaV, 90)) && parseFloat($('ctea').value) < tea30;
      // Vacío, vacía las otras
      escribir('ctna', '');
      out.vacio = $('ctea').value === '' && $('ctem').value === '';
      switchSection('usd'); switchUsdTab('usd-descuento'); await espera(300);
      const u = x => document.getElementById('desc-' + x + '-usd');
      u('ctem').value = '1'; u('ctem').dispatchEvent(new Event('input', { bubbles: true }));
      out.usd = cerca(u('ctea').value, temToTIR(1));
    } catch (e) { out.err = e.message; }
    finally { DESC_CONV = antes; switchSection('pesos'); switchTab('breakeven'); }
    return out;
  });
  check(conv.desdeTna && conv.desdeTem && conv.idaVuelta, 'Descuento: el conversor pasa entre TNA, TEA y TEM desde cualquiera, con las cuentas de la tasa fija', JSON.stringify(conv));
  check(conv.dias && conv.vacio, 'Descuento: cambiar los días recalcula desde la última escrita, y borrar la vacía', JSON.stringify(conv));
  check(conv.usd === true, 'Descuento: el conversor también en dólares', JSON.stringify(conv));

  // Un día sin mayorista de contado (feriado en EE.UU.) va el de 24 hs, dicho.
  console.log('\nMayorista de 24 hs cuando no hay contado');
  const m24 = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, real = { get: maeGet, live: A3500_LIVE, over: dlkTCOverride, idx: DLK_INDEX };
    try {
      dlkTCOverride = null; DLK_INDEX = real.idx.filter(x => x.fecha < hoyAR());
      maeGet = async () => [{ ticker: 'USMEP', plazo: '000', ultimo: 1598 }, { ticker: 'UST$T', plazo: '001', ultimo: 1599, datosGrafico: { precios: [{ time: 1764160860 }] } }];
      const s = await maeFetchSpot();
      out.toma = !!s && s.valor === 1599 && s.plazo === '001' && maeSpot24();
      a3500Pintar();
      const f = dlkTCFuente();
      out.etiqueta = /24 hs/.test(f.etiqueta) && /no operó el mayorista de contado/.test(f.titulo);
      switchSection('pesos'); switchTab('fx'); await espera(200); fxPintar();
      const caja = document.querySelector('#page-fx .fx-caja[data-fx="spot"]');
      out.fx = !!caja && /T\+1/.test(caja.querySelector('.fx-caja-tit').textContent) && /24 hs: hoy el MAE no operó contado/.test(caja.textContent);
      // Con contado, el de siempre
      maeGet = async () => [{ ticker: 'UST$T', plazo: '000', ultimo: 1601 }, { ticker: 'UST$T', plazo: '001', ultimo: 1603 }];
      const c = await maeFetchSpot(); fxPintar();
      out.contado = c.valor === 1601 && c.plazo === '000' && !maeSpot24() && !/24 hs/.test(dlkTCFuente().etiqueta)
        && !/24 hs/.test(document.querySelector('#page-fx .fx-caja[data-fx="spot"]').textContent);
    } catch (e) { out.err = e.message; }
    finally { maeGet = real.get; A3500_LIVE = real.live; dlkTCOverride = real.over; DLK_INDEX = real.idx; a3500Pintar(); fxPintar(); switchTab('breakeven'); }
    return out;
  });
  check(m24.toma && m24.etiqueta && m24.fx, 'sin mayorista de contado va el de 24 hs, y la barra y FX lo dicen', JSON.stringify(m24));
  check(m24.contado === true, 'con contado va el de contado, sin aviso', JSON.stringify(m24));

  console.log('\nHigiene');
  const undef = req400.filter(r => r.includes('/undefined'));
  check(undef.length === 0, 'sin peticiones a /undefined', undef.join(', '));
  const graves = errores.filter(e =>
    /is not defined|is not a function|before initialization|Cannot read/.test(e));
  check(graves.length === 0, 'sin ReferenceError/TypeError', graves.slice(0, 3).join(' | '));

  if (req400.length) {
    console.log('\n  peticiones con status >= 400:');
    for (const r of [...new Set(req400)].slice(0, 8)) console.log('    ' + r);
  }

  // Va después de Higiene a propósito: ONs es otra página (gmacap/ons), y un error
  // de ella no es un error de ésta. Lo que se prueba acá es ir y volver.
  console.log('\nSección ONs');
  await page.evaluate(() => { switchSection('pesos'); switchSection('ons'); });
  const onsAbre = await page.waitForFunction(() => document.body.classList.contains('en-ons'), null, { timeout: 30000 })
    .then(() => true, () => false);
  const onsDonde = await page.evaluate(() => ({ hash: location.hash, nav: document.getElementById('nav-ons').style.display,
    marco: (document.getElementById('ons-marco') || document.body).getBoundingClientRect().top, barras: document.getElementById('usd-bar').getBoundingClientRect().bottom,
    letra: document.documentElement.style.getPropertyValue('--esc'), fuente: PRECIOS_FUENTE.fuente }));
  check(onsAbre && onsDonde.hash === '#ons' && onsDonde.nav === 'flex' && onsDonde.marco >= onsDonde.barras - 1,
    'ONs se abre debajo de las barras y queda en la dirección', JSON.stringify(onsDonde));
  if (onsAbre) {
    const ons = page.frames().find(f => f.url().startsWith('https://gmacap.github.io/ons/'));
    // Dos cambios seguidos de letra o de tema: queda el último, en las dos páginas.
    await page.evaluate(() => { setLetra('grande'); setLetra('normal'); setTheme('light'); setTheme('dark'); });
    await page.waitForTimeout(1500);
    const esc = () => [getComputedStyle(document.documentElement).getPropertyValue('--esc').trim(), document.body.classList.contains('theme-light')].join();
    const apar = [await page.evaluate(esc), await ons.evaluate(esc)];
    check(apar.every(x => x === '1,false'), 'la letra y el tema quedan iguales en ONs aunque se cambien dos veces seguidas', apar.join(' · '));
    // La barra maneja las vistas de ONs, y las solapas comunes se abren sin salir de la sección.
    await page.evaluate(() => switchOnsTab('fci'));
    const vista = await ons.waitForFunction(() => document.body.classList.contains('fci-mode'), null, { timeout: 20000 }).then(() => true, () => false);
    const comunes = await page.evaluate(() => {
      const out = {}, ver = t => document.getElementById('page-' + t).getBoundingClientRect().height > 0;
      comunIr('proyecciones');
      out.ons = ver('proyecciones') && currentSection === 'ons' && !document.body.classList.contains('en-ons');
      switchSection('usd'); comunIr('calendario');
      out.usd = ver('calendario') && !ver('proyecciones') && currentUsdTab === 'usd-calendario' && document.getElementById('nav-usd-calendario').classList.contains('active');
      switchUsdTab('usd-resumen');
      out.sale = !ver('calendario') && location.hash === '#usd';
      return out;
    });
    check(vista && comunes.ons && comunes.usd && comunes.sale, 'la barra maneja ONs; Proyecciones y Calendario se abren sin salir de la sección', JSON.stringify({ vista, ...comunes }));
    // Los datos que se pasan las dos páginas.
    const datos = await page.evaluate(async () => {
      const espera = ms => new Promise(r => setTimeout(r, ms));
      onsPedirDatos();
      for (let i = 0; i < 120 && !ONS_BONOS; i++) await espera(250);
      return ONS_BONOS ? { n: ONS_BONOS.size, conFlujos: [...ONS_BONOS.values()].filter(o => o.flujos.length).length } : null;
    });
    check(datos && datos.n > 50 && datos.conFlujos === datos.n, 'ONs manda su lista con los flujos', JSON.stringify(datos));
    const tc = await page.evaluate(() => { onsCompartir(); return dlkTCHoy(); });
    const a3500 = await ons.waitForFunction(v => DE_BONOSAR.a3500 && Math.abs(DE_BONOSAR.a3500.valor - v) < 1e-6 && DE_BONOSAR.soberanos.length > 0, tc, { timeout: 5000 })
      .then(() => true, () => false);
    check(a3500, 'ONs recibe el A3500 y los bonos del Tesoro de acá');
    // Lo demás que es común: la liquidación, los feriados y el dólar de Proyecciones.
    const comun = await page.evaluate(() => {
      document.getElementById('g-plazo').value = 2; updateSettlement();
      _FERIADOS_EXTRA.push({ fecha: '2027-03-10', desc: 'Prueba' }); feriadosRebuildSet();
      onsCompartir();
      return { liq: fmtDate(G_LIQ), dolar: dlkTCProy('2027-05-10') };
    });
    const llega = await ons.waitForFunction(c => dkey(liquidacion()) === c.liq && isHoliday(new Date('2027-03-10T12:00:00'))
      && Math.abs(dolarProy('2027-05-10') - c.dolar) < 1e-6, comun, { timeout: 5000 }).then(() => true, () => false);
    check(llega, 'ONs usa la liquidación, los feriados y el dólar proyectado de acá', JSON.stringify(comun));
    await page.evaluate(() => {
      document.getElementById('g-plazo').value = 1; updateSettlement();
      _FERIADOS_EXTRA = _FERIADOS_EXTRA.filter(f => f.fecha !== '2027-03-10'); feriadosRebuildSet();
    });
    const agenda = await page.waitForFunction(() => ONS_AGENDA.eventos.length > 50 && calAutoEventos().some(e => e.tipo === 'pago_on'), null, { timeout: 30000 })
      .then(() => true, () => false);
    check(agenda, 'los pagos y las licitaciones de ONs están en el calendario');
    const uso = await page.evaluate(async () => {
      const out = {}, real = ONS_BONOS, liq = fmtDate(addHabiles(parseDate(hoyAR()), 1));
      const en = a => fmtDate(new Date(parseDate(liq).getTime() + a * 365 * 86400000));
      try {
        ONS_BONOS = new Map([['PRUEO', { ticker: 'PRUEO', emisor: 'Prueba', dl: false, vto: en(2), precio: 100, tir: 8, md: 1.85, mercado: true, flujos: [[en(1), 8], [en(2), 108]] }]]);
        const e = cartEvaluar({ inst: 'ON|PRUEO', vn: 1000 }, liq);
        out.cartera = e.precio === 100 && e.moneda === 'USD' && e.propia.v === 8 && e.flujos.length === 2 && !e.error;
        out.lista = cartCatalogo().some(x => x.inst === 'ON|PRUEO' && /Prueba/.test(x.l));
        const f = await curvasFetchSnapshot(hoyAR(), 'ON');
        out.curva = f.length === 1 && f[0].tir === 8 && f[0].sector === 'ON';
        // Un cupón de 8 baja el precio de 108 a 100: no es una pérdida. Se paga el 13/11 y el
        // precio a 24 horas del 12 ya no lo incluye. El 13 no operó: repite.
        const m = onsSerie({ flujos: [['2026-11-13', 8]] }, [['2026-11-11', 108], ['2026-11-12', 100]], ['2026-11-11', '2026-11-12', '2026-11-13']);
        out.serie = m.get('2026-11-11').p === 108 && m.get('2026-11-12').p === 108 && m.get('2026-11-12').px === 100 && m.get('2026-11-13').px === 100;
        out.feriados = FERIADOS_ONS.length > 10 && FERIADOS_ONS.every(d => FERIADOS_FECHA.has(d));
      } catch (e) { out.err = e.message; } finally { ONS_BONOS = real; }
      return out;
    });
    check(uso.cartera && uso.lista, 'una ON se valúa en Cartera y está en la lista', JSON.stringify(uso));
    check(uso.curva === true, 'las ONs están en las curvas en dólares', JSON.stringify(uso));
    check(uso.serie === true, 'ONs: el corte de cupón no cuenta como pérdida', JSON.stringify(uso));
    check(uso.feriados === true, 'los feriados cargados en ONs valen acá', JSON.stringify(uso));
    await page.evaluate(() => switchSection('pesos'));
  }

  // Monitor NY (USD): Globales, provincias y ONs de ley Nueva York en clean cable. Primero con
  // precios armados, para ver las cuentas: el bid se pasa con el offer del dólar y el offer con el
  // bid, a limpio cada 100 de residual, y la TIR al medio. Después, con lo que manda Crédito USD.
  console.log('\nMonitor NY');
  const mny = await page.evaluate(async () => {
    const espera = ms => new Promise(r => setTimeout(r, ms));
    const out = {}, traer = mnyTraer, bk = { px: MNY.px, ts: MNY.ts, cred: MNY.cred, credLiq: MNY.credLiq, credTs: MNY.credTs, credErr: MNY.credErr, todos: MNY.todos,
      f: { ...MNY.f, emis: [...MNY.f.emis] }, tablas: { ...MNY.tablas } };
    let lsBk = null; try { lsBk = localStorage.getItem('mnyPref'); } catch (e) {}
    const bkFx = { ci: FX.ci, ciHora: FX.ciHora, ciErr: FX.ciErr, vivo: FX.vivo };
    const n2 = v => v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    try {
      mnyTraer = async () => {};
      switchSection('usd'); switchUsdTab('usd-monitor'); await espera(300);
      const liq = mnyLiq(), liqD = parseDate(liq);
      const en = a => fmtDate(new Date(liqD.getTime() + a * 365 * 86400000));
      const it = (symbol, b, a) => ({ symbol, px_bid: b, px_ask: a, c: b || a });
      MNY.px = new Map([it('AL30', 86000, 86100), it('AL30D', 52.0, 52.1), it('AL30C', 49.2, 49.3),
        it('GD30', 89300, 89400), it('GD30C', 51.1, 51.2), it('GD30D', 54.1, 54.2), it('PRUEB', 0, 104000), it('PRUBC', 49, 50)]
        .map(x => [x.symbol, x]));
      MNY.ts = Date.now(); MNY.todos = false; MNY.f = mnyFiltroVacio(); MNY.tablas = { sob: true, prov: true, on: true };
      // El contado (T+0) de la solapa FX, distinto del de 24 hs: va en su fila y no pasa los bonos
      FX.vivo = null; FX.ciErr = null; FX.ciHora = '11:27';
      FX.ci = { al30: { bid: 85000, ask: 85200, c: 85100 }, al30d: { bid: 51.5, ask: 51.7, c: 51.6 }, al30c: { bid: 48.8, ask: 49.0, c: 48.9 } };
      MNY.cred = [
        { ticker: 'PRUEB', tipo: 'PROV', emisor: 'Prueba', venc: en(2), simbolos: { ars: 'PRUEB', mep: 'PRUBD', cable: 'PRUBC' }, saldo: 50, corrido: 1, flujos: [[en(1), 5], [en(2), 55]] },
        { ticker: 'SINPO', tipo: 'ON', emisor: 'Sin precio', venc: en(3), simbolos: { ars: 'SINPO', mep: 'SINPD', cable: 'SINPC' }, saldo: 100, corrido: 0, flujos: [[en(3), 108]] },
      ];
      MNY.credLiq = liq; MNY.credTs = Date.now(); MNY.credErr = null;
      mnyPintar();
      const pg = document.getElementById('page-usd-monitor');
      out.listas = [...pg.querySelectorAll('.mny-lista-tit')].map(x => x.firstChild.textContent).join('|');
      out.visible = getComputedStyle(pg).display !== 'none' && getComputedStyle(document.getElementById('usd-subbar')).display === 'none'
        && document.getElementById('nav-usd-monitor').classList.contains('active');
      // El dólar de la franja: los cruces del AL30, como en FX, en T+0 (contado de BYMA, con su
      // hora) y en T+1 (la tanda de data912 de los bonos)
      const fxTxt = (pl, k) => pg.querySelector(`.mny-fx tr[data-plazo="${pl}"] [data-fx="${k}"]`).textContent;
      const fila0 = pg.querySelector('.mny-fx tr[data-plazo="0"]').textContent;
      out.fx = fxTxt(1, 'cable').includes(n2(86000 / 49.3)) && fxTxt(1, 'cable').includes(n2(86100 / 49.2)) && fxTxt(1, 'canje').includes(n2((52.0 / 49.3 - 1) * 100) + '%')
        && fxTxt(0, 'cable') === n2(85000 / 49.0) + '/' + n2(85200 / 48.8) && fxTxt(0, 'mep') === n2(85000 / 51.7) + '/' + n2(85200 / 51.5)
        && fxTxt(0, 'canje').includes(n2((51.5 / 49.0 - 1) * 100) + '%') && /^T\+0/.test(fila0) && fila0.includes('BYMA 11:27')
        && /^T\+1/.test(pg.querySelector('.mny-fx tr[data-plazo="1"]').textContent) && !!pg.querySelector('.mny-fx [data-fx="spot"]') && !!pg.querySelector('.mny-fx [data-fx="riesgo"]');
      // GD30: pesos con el cable, MEP con el canje; el bid con el offer y el offer con el bid
      const gd = GLO_BONDS.find(b => b.ticker === 'GD30'), fl = bopGenFlows(gd);
      const saldo = bopGetOutstanding(fl, liqD), cc = bopAccrued(gd, liqD, fl), lim = v => n2(v * 100 / saldo - cc);
      const celdas = (tk, lib) => [...pg.querySelectorAll(`tbody[data-tk="${tk}"] tr[data-lib="${lib}"] td.mny-px`)].map(x => x.textContent);
      out.gd30 = { ars: celdas('GD30', 'ars').join('/'), arsE: [lim(89300 / (86100 / 49.2)), lim(89400 / (86000 / 49.3))].join('/'),
        mep: celdas('GD30', 'mep').join('/'), mepE: [lim(54.1 / (52.1 / 49.2)), lim(54.2 / (52.0 / 49.3))].join('/'),
        cable: celdas('GD30', 'cable').join('/'), cableE: [lim(51.1), lim(51.2)].join('/') };
      out.gd30.ok = out.gd30.ars === out.gd30.arsE && out.gd30.mep === out.gd30.mepE && out.gd30.cable === out.gd30.cableE && saldo > 0 && saldo < 100;
      // La provincia de prueba: residual 50 y corrido 1; sin bid en pesos y sin MEP
      const pb = celdas('PRUEB', 'cable'), pa = celdas('PRUEB', 'ars'), pm = celdas('PRUEB', 'mep');
      out.prov = pb.join('/') === [n2(49 * 2 - 1), n2(50 * 2 - 1)].join('/') && pa[0] === '—' && pa[1] === n2(104000 / (86000 / 49.3) * 2 - 1) && pm.join('/') === '—/—';
      // TIR al medio, contra una cuenta hecha acá: sucio cada 100 de VN original, ACT/365
      const sucio = ((49 * 2 - 1 + 50 * 2 - 1) / 2 + 1) * 0.5, d1 = diasACT(liqD, parseDate(en(1))) / 365, d2 = diasACT(liqD, parseDate(en(2))) / 365;
      let lo = -0.5, hi = 5;
      for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; (5 / Math.pow(1 + m, d1) + 55 / Math.pow(1 + m, d2) > sucio) ? lo = m : hi = m; }
      const tir = t => pg.querySelector(`tbody[data-tk="${t}"] tr[data-lib="cable"] td.mny-tir`).textContent;
      out.tir = { ver: tir('PRUEB'), esp: n2(lo * 100) + '%' };
      out.tir.ok = out.tir.ver === out.tir.esp && pg.querySelector('tbody[data-tk="PRUEB"] tr[data-lib="ars"] td.mny-tir').textContent === '—';
      // El mejor bid y el mejor offer del bono, resaltados
      const mejor = (tk, i) => [...pg.querySelectorAll(`tbody[data-tk="${tk}"] tr`)].map(tr => tr.querySelectorAll('td.mny-px')[i]).filter(td => td.classList.contains('mny-mejor')).map(td => td.closest('tr').dataset.lib);
      out.mejor = mejor('GD30', 0).join() + ' · ' + mejor('GD30', 1).join();
      const bids = ['ars', 'cable', 'mep'].map(l => +celdas('GD30', l)[0].replace(/\./g, '').replace(',', '.')), asks = ['ars', 'cable', 'mep'].map(l => +celdas('GD30', l)[1].replace(/\./g, '').replace(',', '.'));
      out.mejorOk = mejor('GD30', 0).length >= 1 && mejor('GD30', 0).every(l => +celdas('GD30', l)[0].replace(/\./g, '').replace(',', '.') === Math.max(...bids))
        && mejor('GD30', 1).every(l => +celdas('GD30', l)[1].replace(/\./g, '').replace(',', '.') === Math.min(...asks));
      // Lo que no cotiza no se ve, salvo que se pida
      out.sinPx = !pg.querySelector('tbody[data-tk="SINPO"]') && /1 sin precio/.test(pg.querySelector('[data-grupo="on"] .mny-lista-tit').textContent);
      MNY.todos = true; mnyPintar();
      out.sinPx = out.sinPx && !!pg.querySelector('tbody[data-tk="SINPO"].mny-sinpx');
      // Intercalado por bono: las tres filas de un bono con el mismo fondo y el de al lado con otro
      // (dos bonos seguidos que no estén bajo el mouse). Y la columna del bono, angosta y fija: 9em, no un
      // porcentaje que crece con la tabla.
      const fondo = el => getComputedStyle(el).backgroundColor, tbs = [...pg.querySelectorAll('[data-grupo="sob"] tbody.mny-bono')];
      let zi = 0; while (zi < tbs.length - 2 && (tbs[zi].matches(':hover') || tbs[zi + 1].matches(':hover'))) zi++;
      const filasZ = tb => tb ? [...tb.querySelectorAll('td.mny-lib')].map(fondo) : [];
      const z1 = filasZ(tbs[zi]), z2 = filasZ(tbs[zi + 1]);
      out.cebra = { z1, z2, bono: Math.round(pg.querySelector('[data-grupo="sob"] thead th').getBoundingClientRect().width),
        tabla: Math.round(pg.querySelector('[data-grupo="sob"] table').getBoundingClientRect().width), fs: parseFloat(getComputedStyle(pg.querySelector('[data-grupo="sob"] table')).fontSize) };
      out.cebra.ok = tbs.length >= 2 && z1.length === 3 && new Set(z1).size === 1 && new Set(z2).size === 1 && z1[0] !== z2[0] && Math.abs(out.cebra.bono - 9 * out.cebra.fs) <= 2;
      // El dólar en orden cable, MEP y canje; la explicación, detrás del ? hasta que se pasa por arriba
      const colsFx = k => [...pg.querySelectorAll(`.mny-fx tr[data-plazo="${k}"] td[data-fx]`)].map(x => x.dataset.fx).slice(0, 3).join();
      const ayT = pg.querySelector('.mny-ayuda-txt'), ayB = pg.querySelector('.mny-ayuda-b'), ayVis = () => ayT ? getComputedStyle(ayT).visibility : null;
      const ay = out.ayuda = { th: [...pg.querySelectorAll('.mny-fx thead th')].map(x => x.textContent).join('|'), t0: colsFx(0), t1: colsFx(1),
        nota: !!pg.querySelector('.mny-nota'), texto: !!(ayT && /cada 100 de residual/.test(ayT.textContent) && /mejor offer/.test(ayT.textContent)), quieta: ayVis() };
      if (ayB) { ayB.focus(); await new Promise(r => setTimeout(r, 250)); ay.foco = ayVis(); ayB.blur(); }
      ay.ok = ay.th === '|CABLE|MEP|CANJE|SPOT|RIESGO PAÍS' && ay.t0 === 'cable,mep,canje' && ay.t1 === 'cable,mep,canje'
        && !ay.nota && ay.texto && ay.quieta === 'hidden' && ay.foco === 'visible';
      // Filtros, para las tres tablas: ticker, emisor y mes de vencimiento
      const tks = g => [...pg.querySelectorAll(`[data-grupo="${g}"] tbody.mny-bono`)].map(t => t.dataset.tk).join();
      const fil = out.filtros = {}, m3 = en(3).slice(0, 7);
      MNY.f = { tk: 'gd30, prueb', emis: [], desde: '', hasta: '' }; mnyPintar();
      fil.tk = [tks('sob'), tks('prov'), tks('on')];
      MNY.f = { tk: '', emis: ['Prueba'], desde: '', hasta: '' }; mnyPintar();
      fil.emi = [tks('sob'), tks('prov'), tks('on'), (pg.querySelector('[data-grupo="on"] .mny-vacio') || {}).textContent, pg.querySelector('#mny-emi .msel-btn').textContent];
      fil.panel = pg.querySelector('#mny-emi .msel-panel').textContent;
      MNY.f = { tk: '', emis: [], desde: m3, hasta: m3 }; mnyPintar();
      fil.vto = [tks('sob'), tks('prov'), tks('on')];
      // Desde la pantalla: lo que se escribe filtra y queda guardado; Limpiar lo borra todo
      MNY.f = mnyFiltroVacio(); mnyPintar();
      const inp = pg.querySelector('.mny-filtros input[data-f="tk"]'), limB = pg.querySelector('.mny-limpiar');
      inp.value = 'GD30'; inp.dispatchEvent(new Event('input', { bubbles: true }));
      fil.ui = [tks('sob'), limB.hidden, (JSON.parse(localStorage.getItem('mnyPref') || '{}').f || {}).tk];
      limB.click();
      fil.limpio = inp.value === '' && limB.hidden && !mnyFiltrando() && tks('sob').split(',').length === tbs.length;
      fil.ok = fil.tk.join('|') === 'GD30|PRUEB|' && fil.emi.slice(0, 3).join('|') === '|PRUEB|' && /con estos filtros/.test(fil.emi[3] || '')
        && /Prueba/.test(fil.emi[4]) && ['Tesoro Nacional', 'Prueba', 'Sin precio'].every(x => fil.panel.includes(x))
        && fil.vto[1] === '' && fil.vto[2] === 'SINPO' && fil.vto[0].split(',').filter(Boolean).every(t => { const b = GLO_BONDS.find(x => x.ticker === t); return b && b.vencimiento.slice(0, 7) === m3; })
        && fil.ui.join('|') === 'GD30|false|GD30' && fil.limpio;
      // Una tabla entera se saca (con la cruz del título) y se vuelve a poner (con su botón), y queda guardado
      const tab = out.tablas = {}, grupos = () => [...pg.querySelectorAll('.mny-lista')].map(s => s.dataset.grupo).join();
      pg.querySelector('[data-grupo="prov"] .mny-quitar').click();
      tab.sin = grupos(); tab.cols = getComputedStyle(pg.querySelector('.mny-cuerpo')).gridTemplateColumns.split(' ').length;
      tab.boton = pg.querySelector('.mny-tablas [data-g="prov"]').getAttribute('aria-pressed');
      tab.guardado = (JSON.parse(localStorage.getItem('mnyPref') || '{}').tablas || {}).prov;
      tab.emi = pg.querySelector('#mny-emi .msel-panel').textContent.includes('Prueba');
      pg.querySelector('.mny-tablas [data-g="prov"]').click();
      tab.con = grupos();
      tab.ok = tab.sin === 'sob,on' && tab.cols === 2 && tab.boton === 'false' && tab.guardado === false && !tab.emi && tab.con === 'sob,prov,on';
      // Entra un precio con la tabla bajada: queda donde estaba, también si un bono de más arriba se
      // queda sin puntas (sale de la lista) o las recupera. Un filtro nuevo sí la lleva arriba.
      const baj = out.bajar = {}, pxAntes = MNY.px, credAntes = MNY.cred, todosAntes = MNY.todos, cuadro = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const tkn = i => 'ZZ' + String(i).padStart(2, '0');
      MNY.cred = [...credAntes, ...Array.from({ length: 40 }, (_, i) => ({ ticker: tkn(i), tipo: 'ON', emisor: 'Zeta', venc: en(1 + i / 10), simbolos: { ars: tkn(i), mep: tkn(i) + 'D', cable: tkn(i) + 'C' }, saldo: 100, corrido: 0, flujos: [[en(1 + i / 10), 105]] }))];
      const tanda = (cable, sin) => { MNY.px = new Map(pxAntes); MNY.px.set('AL30C', it('AL30C', cable, cable + 0.1));
        for (let i = 0; i < 40; i++) if (i !== sin) MNY.px.set(tkn(i), it(tkn(i), 170000 + 100 * i, 171000 + 100 * i)); };
      MNY.todos = false; tanda(49.2); mnyPintar(); await cuadro();
      const caja = () => pg.querySelector('[data-grupo="on"] .mny-scroll'), c0 = caja(), donde = tk => c0.querySelector(`tbody[data-tk="${tk}"]`).getBoundingClientRect().top;
      c0.scrollTop = 900; await cuadro();
      const arr = c0.getBoundingClientRect().top + 40, mira = [...c0.querySelectorAll('tbody.mny-bono')].find(t => t.getBoundingClientRect().top > arr).dataset.tk;
      const px0 = c0.querySelector(`tbody[data-tk="${mira}"] td.mny-px`).textContent, y0 = donde(mira), s0 = c0.scrollTop;
      tanda(49.6); mnyPintar(); await cuadro();
      baj.precio = [s0 > 800, caja() === c0, c0.scrollTop - s0, c0.querySelector(`tbody[data-tk="${mira}"] td.mny-px`).textContent !== px0].join();
      tanda(49.9, 2); mnyPintar(); await cuadro();
      baj.sale = [!c0.querySelector(`tbody[data-tk="${tkn(2)}"]`), Math.round(donde(mira) - y0)].join();
      tanda(49.2); mnyPintar(); await cuadro();
      baj.entra = [!!c0.querySelector(`tbody[data-tk="${tkn(2)}"]`), Math.round(donde(mira) - y0)].join();
      // Lo que queda armado de a partes es lo mismo que si se rehiciera entero
      const cu = pg.querySelector('.mny-cuerpo'), deAPartes = cu.cloneNode(true);
      cu.innerHTML = ''; mnyPintar();
      baj.igual = cu.isEqualNode(deAPartes);
      caja().scrollTop = 900; MNY.f = { ...mnyFiltroVacio(), tk: 'zz' }; mnyPintar(); await cuadro();
      baj.filtro = caja().scrollTop;
      MNY.f = mnyFiltroVacio(); MNY.px = pxAntes; MNY.cred = credAntes; MNY.todos = todosAntes; mnyPintar();
      baj.ok = baj.precio === 'true,true,0,true' && baj.sale === 'true,0' && baj.entra === 'true,0' && baj.igual && baj.filtro === 0;
      // Para el equipo, con el 24 hs del Trader llegando: T+1 en vivo, y los bonos pasan a cable con
      // ése; el contado sigue siendo el de BYMA, que el vivo de 24 hs no lo toca.
      const eq = BRIEF_EQUIPO, ya = new Date().toISOString();
      try {
        BRIEF_EQUIPO = true;
        FX.vivo = fxDeVivo([['AL30 24HS', 86500, 86600], ['AL30D 24HS', 52.3, 52.4], ['AL30C 24HS', 49.5, 49.6]]
          .map(([especie, bid, offer]) => ({ especie, bid, offer, ultimo: bid, cierre_ant: bid, operado: '2026-12-17T17:00:05+00:00', recibido: ya })));
        mnyPintar();
        const v = out.vivo = { t1: pg.querySelector('.mny-fx tr[data-plazo="1"]').textContent, t0: pg.querySelector('.mny-fx tr[data-plazo="0"]').textContent,
          cable: fxTxt(1, 'cable'), cableE: n2(86500 / 49.6) + '/' + n2(86600 / 49.5),
          ars: celdas('GD30', 'ars').join('/'), arsE: [lim(89300 / (86600 / 49.5)), lim(89400 / (86500 / 49.6))].join('/'),
          estado: pg.querySelector('.mny-estado').textContent };
        v.ok = /en vivo 14:00:05/.test(v.t1) && v.cable === v.cableE && v.ars === v.arsE && v.t0.includes('BYMA 11:27') && !/en vivo/.test(v.t0)
          && /dólar en vivo del Trader/.test(v.estado);
      } finally { BRIEF_EQUIPO = eq; FX.vivo = null; }
      mnyPintar();
      // Con Crédito USD caído, las listas lo dicen y los Globales siguen
      MNY.cred = null; MNY.credErr = 'la página de ONs no contestó'; mnyPintar();
      out.caido = /no contestó/.test(pg.querySelector('[data-grupo="prov"] .mny-vacio').textContent) && !!pg.querySelector('tbody[data-tk="GD30"]');
    } catch (e) { out.err = e.message; }
    finally {
      mnyTraer = traer; Object.assign(MNY, bk); Object.assign(FX, bkFx); MNY.emiFirma = null;
      try { if (lsBk == null) localStorage.removeItem('mnyPref'); else localStorage.setItem('mnyPref', lsBk); } catch (e) {}
    }
    // Lo de verdad: provincias y ONs de ley Nueva York desde Crédito USD
    try {
      MNY.credErr = null; MNY.credTs = 0; MNY.credPidiendo = false;
      await mnyTraerCred(mnyLiq());
      const c = MNY.cred || [], ba = c.find(x => x.ticker === 'BA37D');
      out.cred = { n: c.length, prov: c.filter(x => x.tipo === 'PROV').length, on: c.filter(x => x.tipo === 'ON').length, err: MNY.credErr,
        ba: ba && { saldo: ba.saldo, corrido: ba.corrido, sim: ba.simbolos, f: ba.flujos.length } };
      out.cred.ok = out.cred.prov >= 10 && out.cred.on >= 20 && !!ba && ba.saldo > 0 && ba.saldo <= 100 && ba.corrido >= 0 && ba.corrido < 6.625 / 2
        && ba.simbolos.ars === 'BA37D' && ba.flujos.length > 5 && c.every(x => x.flujos.every(([f]) => f > mnyLiq()));
    } catch (e) { out.credErr = e.message; }
    mnyPintar(); switchSection('pesos'); switchTab('breakeven');
    return out;
  });
  check(mny.listas === 'SOVS|PROVS|CORPO LEY NY' && mny.visible && mny.fx, 'Monitor NY: el dólar arriba en T+0 y T+1, y tres listas, SOVS, PROVS y CORPO LEY NY', JSON.stringify(mny));
  check(mny.gd30 && mny.gd30.ok, 'Monitor NY: pesos con el cable y MEP con el canje de T+1, el bid con el offer y el offer con el bid, a limpio cada 100 de residual', JSON.stringify(mny.gd30 || mny));
  check(mny.prov && mny.tir && mny.tir.ok, 'Monitor NY: provincias y ONs con el residual y el corrido de Crédito USD, y la TIR al medio de cada libro', JSON.stringify({ prov: mny.prov, tir: mny.tir }));
  check(mny.vivo && mny.vivo.ok, 'Monitor NY: para el equipo, el T+1 en vivo del Trader, y los bonos pasan a cable con ése', JSON.stringify(mny.vivo || mny));
  check(mny.mejorOk && mny.sinPx && mny.caido, 'Monitor NY: resalta la mejor punta, esconde lo que no cotiza y sigue sin Crédito USD', JSON.stringify({ mejor: mny.mejor, sinPx: mny.sinPx, caido: mny.caido }));
  check(mny.cebra && mny.cebra.ok, 'Monitor NY: los bonos van intercalados (las tres filas de un bono con el mismo fondo, el de al lado con otro) y la columna del bono es angosta, de ancho fijo', JSON.stringify(mny.cebra || mny));
  check(mny.ayuda && mny.ayuda.ok, 'Monitor NY: el dólar en orden cable, MEP y canje, y la explicación detrás del ?, que se abre al pasar por arriba', JSON.stringify(mny.ayuda || mny));
  check(mny.filtros && mny.filtros.ok, 'Monitor NY: filtros por ticker, emisor y mes de vencimiento, para las tres tablas, que se limpian y quedan guardados', JSON.stringify(mny.filtros || mny));
  check(mny.tablas && mny.tablas.ok, 'Monitor NY: cada tabla se saca y se vuelve a poner entera, y queda guardado', JSON.stringify(mny.tablas || mny));
  check(mny.bajar && mny.bajar.ok, 'Monitor NY: al entrar un precio cada tabla queda donde estaba, y vuelve arriba sólo con un filtro nuevo', JSON.stringify(mny.bajar || mny));
  check(mny.cred && mny.cred.ok, 'Monitor NY: Crédito USD manda las provincias y las ONs de ley Nueva York', JSON.stringify(mny.cred || mny.credErr));

  // El mail de la mañana enlaza a #liquidez: es donde se lee el comentario del
  // semáforo en Outlook de escritorio, que no lo despliega adentro del mail.
  console.log('\nEnlace a Liquidez');
  {
    const p2 = await browser.newPage({ timezoneId: 'America/Argentina/Buenos_Aires' });
    await p2.goto(APP.replace(/#.*$/, '') + '#liquidez', { waitUntil: 'domcontentloaded' });
    const abre = await p2.waitForFunction(() => typeof currentTab !== 'undefined' && currentTab === 'liquidez'
      && document.getElementById('page-liquidez').style.display === 'block', null, { timeout: 30000 }).then(() => true, () => false);
    const donde = await p2.evaluate(() => `${currentSection}/${currentTab}`).catch(e => e.message);
    check(abre, '#liquidez abre la solapa Liquidez', donde);
    await p2.close();
  }

  console.log(`\n${ok} OK · ${bad} fallas\n`);
  await browser.close();
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('\n✗', e.message, '\n'); process.exit(1); });
