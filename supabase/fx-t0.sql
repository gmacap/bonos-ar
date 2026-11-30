-- ═══════════════════════════════════════════════════════════════════════════
-- bonos-ar · T+0 en vivo del Trader de la mesa
--
-- El contado inmediato (0001) del AL30, el AL30D y el AL30C, como lo ve la
-- terminal de negociación de la mesa. Lo manda un puente en la PC de la mesa
-- (tools/t0-puente.ps1) al Worker (POST /t0, con T0_TOKEN), y el Worker lo
-- guarda acá con la service_role, que saltea RLS: desde la app nadie escribe.
--
-- Es dato de BYMA que GMA recibe como agente. Compliance aprobó mostrarlo
-- adentro del equipo (30/11/2026): lo leen los mismos que el Morning Brief, el
-- admin y los mails de brief_lectores. Sin sesión no se ve.
--
-- Una fila por especie: cada envío pisa la anterior. No guarda historia.
--
-- CÓMO EJECUTARLO
--   Supabase Dashboard → SQL Editor → New query → pegar todo → Run.
--   Es idempotente: se puede correr varias veces sin romper nada.
--   Requiere public.es_lector_brief(), de supabase/brief.sql.
-- ═══════════════════════════════════════════════════════════════════════════


-- ── 0. Diagnóstico ─────────────────────────────────────────────────────────
do $diag$
begin
  if to_regprocedure('public.es_lector_brief()') is null then
    raise exception 'Falta public.es_lector_brief(): corré antes supabase/brief.sql (¿el SQL Editor está en el proyecto hxkxyawsstivjsxmafge?)';
  end if;
end
$diag$;


-- ── 1. Tabla ───────────────────────────────────────────────────────────────
-- Precios en la moneda de cada especie: pesos el AL30, dólares el AL30D y el
-- AL30C. Sin punta, null. operado es la hora del último operado que informa
-- Trader; recibido, cuándo llegó al Worker (con eso la app sabe si está vivo).
create table if not exists public.fx_t0 (
  especie     text primary key check (especie in ('AL30', 'AL30D', 'AL30C')),
  bid         numeric check (bid > 0),
  offer       numeric check (offer > 0),
  ultimo      numeric check (ultimo > 0),
  cierre_ant  numeric check (cierre_ant > 0),
  operado     timestamptz,
  recibido    timestamptz not null default now()
);
alter table public.fx_t0 enable row level security;


-- ── 2. Políticas ───────────────────────────────────────────────────────────
-- Sólo lectura, y sólo el equipo. Sin políticas de escritura: escribe el
-- Worker con la service_role.
drop policy if exists "fx_t0 · lectura del equipo" on public.fx_t0;
create policy "fx_t0 · lectura del equipo"
  on public.fx_t0 for select
  to authenticated
  using (public.es_lector_brief());


-- ── 3. Verificación ────────────────────────────────────────────────────────
-- Tiene que listar la tabla con RLS activo y una política.
select c.relname as tabla, c.relrowsecurity as rls,
       (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = 'fx_t0') as politicas
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'fx_t0';
