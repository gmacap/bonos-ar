-- ═══════════════════════════════════════════════════════════════════════════
-- bonos-ar · Crédito $ · archivo de ruedas de Operaciones
--
-- Una fila por bono y rueda: el cierre en BYMA, los nominales operados y la
-- TIR de ese día, para los bonos en pesos de credito_pesos.json (ONs,
-- provincias y municipios). Con esto la solapa Operaciones de Crédito $ abre
-- con una sola consulta, en vez de pedirle a BYMA la historia bono por bono.
--
-- El precio se guarda SIN el ajuste que BYMA le aplica a su histórico en cada
-- pago de cupón y amortización: es el cierre que se operó, cada 100 de valor
-- nominal original (los UVA, cada 100 UVA). La app lo corrige antes de
-- guardar (croDesajustar en index.html).
--
-- Lo escribe .github/workflows/credito-ruedas.yml con la cuenta del bot, que
-- completa todos los días hábiles las ruedas cerradas que falten. Cada rueda
-- se guarda una vez y no se pisa: BYMA después ajusta esos precios, y lo
-- guardado es lo que se operó. Lectura pública, como bond_price_snapshots.
--
-- CÓMO EJECUTARLO
--   Supabase Dashboard → SQL Editor → New query → pegar todo → Run.
--   Es idempotente: se puede correr varias veces sin romper nada.
--   Requiere public.puede_escribir_snapshots(), de supabase/policies.sql.
-- ═══════════════════════════════════════════════════════════════════════════


-- ── 0. Diagnóstico ─────────────────────────────────────────────────────────
do $diag$
begin
  if to_regprocedure('public.puede_escribir_snapshots()') is null then
    raise exception 'Falta public.puede_escribir_snapshots(): corré antes supabase/policies.sql (¿el SQL Editor está en el proyecto hxkxyawsstivjsxmafge?)';
  end if;
end
$diag$;


-- ── 1. Tabla ───────────────────────────────────────────────────────────────
-- precio: cierre en pesos, ya sin el ajuste por pagos de BYMA.
-- vn:     nominales operados en la rueda (BYMA los da en nominales).
-- monto:  vn × precio / 100, en pesos.
-- tir, tna, md: como las calcula la calculadora de Crédito $ con los índices
--         de ese día. La app las recalcula al mostrar; quedan para consultas.
create table if not exists public.credito_ruedas (
  fecha     date        not null,
  ticker    text        not null,
  precio    numeric     not null check (precio > 0),
  vn        numeric     not null check (vn > 0),
  monto     numeric,
  tir       numeric,
  tna       numeric,
  md        numeric,
  guardado  timestamptz not null default now(),
  primary key (fecha, ticker)
);
alter table public.credito_ruedas enable row level security;


-- ── 2. Políticas ───────────────────────────────────────────────────────────
-- Lectura pública: Operaciones se ve sin sesión.
-- Alta: admin o la cuenta del bot (la misma función que bond_price_snapshots).
-- Sin modificación ni borrado desde el cliente: una rueda guardada no se pisa.
drop policy if exists "credito_ruedas · lectura pública" on public.credito_ruedas;
create policy "credito_ruedas · lectura pública"
  on public.credito_ruedas for select
  to anon, authenticated
  using (true);

drop policy if exists "credito_ruedas · alta admin o bot" on public.credito_ruedas;
create policy "credito_ruedas · alta admin o bot"
  on public.credito_ruedas for insert
  to authenticated
  with check (public.puede_escribir_snapshots());

grant select on public.credito_ruedas to anon, authenticated;
grant insert on public.credito_ruedas to authenticated;


-- ── 3. Verificación ────────────────────────────────────────────────────────
-- Tiene que devolver una fila con rls = true y politicas = 2.
select c.relname                                 as tabla,
       c.relrowsecurity                          as rls,
       count(p.policyname)                       as politicas
from pg_class c
join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
left join pg_policies p on p.schemaname = 'public' and p.tablename = c.relname
where c.relname = 'credito_ruedas'
group by c.relname, c.relrowsecurity;
