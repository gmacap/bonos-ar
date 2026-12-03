-- ═══════════════════════════════════════════════════════════════════════════
-- bonos-ar · Cartera de la mesa (solapa Riesgo)
--
-- Una sola cartera, con pesos y dólares juntos, que la app lee en la solapa
-- Riesgo desde las dos secciones. La carga y la modifica sólo el admin; la ven
-- el admin y el equipo: los mails de brief_lectores, los mismos que ven el
-- Morning Brief (la lista se edita desde la solapa Comentario).
--
-- Es una sola fila (id = 'mesa') con las posiciones en jsonb:
--   [{"inst": "BON|AL30", "vn": 1000000}, {"inst": "TF|S30J7", "vn": -5000000}]
-- vn negativo es una posición vendida. capital es lo disponible para operar,
-- en dólares.
--
-- CÓMO EJECUTARLO
--   Supabase Dashboard → SQL Editor → New query → pegar todo → Run.
--   Es idempotente: se puede correr varias veces sin romper nada.
--   Requiere public.es_admin() (supabase/policies.sql) y
--   public.es_lector_brief() (supabase/brief.sql).
-- ═══════════════════════════════════════════════════════════════════════════


-- ── 0. Diagnóstico ─────────────────────────────────────────────────────────
do $diag$
begin
  if to_regprocedure('public.es_admin()') is null then
    raise exception 'Falta public.es_admin(): corré antes supabase/policies.sql (¿el SQL Editor está en el proyecto hxkxyawsstivjsxmafge?)';
  end if;
  if to_regprocedure('public.es_lector_brief()') is null then
    raise exception 'Falta public.es_lector_brief(): corré antes supabase/brief.sql';
  end if;
end
$diag$;


-- ── 1. La tabla ────────────────────────────────────────────────────────────
create table if not exists public.mesa_cartera (
  id              text primary key default 'mesa' check (id = 'mesa'),
  posiciones      jsonb not null default '[]'::jsonb check (jsonb_typeof(posiciones) = 'array'),
  capital         numeric not null default 20000000 check (capital > 0),
  actualizado     timestamptz not null default now(),
  actualizado_por text
);
alter table public.mesa_cartera enable row level security;


-- ── 2. Políticas ───────────────────────────────────────────────────────────
drop policy if exists "mesa_cartera · lectura del equipo" on public.mesa_cartera;
drop policy if exists "mesa_cartera · escritura del admin" on public.mesa_cartera;

-- La ven el admin y el equipo.
create policy "mesa_cartera · lectura del equipo"
  on public.mesa_cartera for select
  to authenticated
  using (public.es_lector_brief());

-- La escribe sólo el admin.
create policy "mesa_cartera · escritura del admin"
  on public.mesa_cartera for all
  to authenticated
  using (public.es_admin())
  with check (public.es_admin());


-- ── 3. Verificación ────────────────────────────────────────────────────────
-- Tiene que listar la tabla con RLS activo y sus dos políticas.
select c.relname as tabla, c.relrowsecurity as rls,
       (select count(*) from pg_policies p where p.tablename = 'mesa_cartera') as politicas
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'mesa_cartera';
