-- bonos-ar · Las puntas del cierre en el histórico de curvas
--
-- Corré esto en el editor SQL de Supabase (proyecto hxkxyawsstivjsxmafge). Es
-- aditivo: no toca ninguna fila existente, no cambia policies y se puede correr
-- dos veces. Las columnas quedan en null para las filas que ya están: de esas
-- ruedas no se guardaron las puntas y no se pueden reconstruir.
--
-- Por qué: el precio que se guarda es el último operado, y una operación suelta
-- lejos del valor del bono "revierte" sola al día siguiente. En el backtest de
-- valor relativo del 01/12/2026 casi toda la reversión de los desvíos contra la
-- curva era ese ruido. Con el medio de las puntas desaparece, y en unos meses el
-- backtest se puede repetir con datos limpios.
--
--   bid        punta compradora del cierre, en la misma base que price (los
--              bonos en dólares, en MEP)
--   ask        punta vendedora del cierre, en la misma base
--   tir_medio  la tasa del sector calculada al medio de las dos puntas, con la
--              misma función que tir: TNA en tasa fija, TIR real en CER, margen
--              en TAMAR, TNA en dólares en DLK, TIR en los bonos en dólares
--
-- La app las manda sólo si las columnas existen: hasta que corras esto, guarda
-- las fotos igual que siempre, sin ellas.

alter table public.bond_price_snapshots
  add column if not exists bid       numeric,
  add column if not exists ask       numeric,
  add column if not exists tir_medio numeric;

comment on column public.bond_price_snapshots.bid is
  'Punta compradora del cierre, en la base de price (MEP en los bonos en dolares).';
comment on column public.bond_price_snapshots.ask is
  'Punta vendedora del cierre, en la base de price (MEP en los bonos en dolares).';
comment on column public.bond_price_snapshots.tir_medio is
  'Tasa del sector al medio de las puntas ((bid + ask) / 2), con la misma definicion que tir.';

-- Verificación: las columnas existen y las filas viejas quedaron intactas.
select
  count(*)          as filas,
  count(price)      as con_precio,
  count(bid)        as con_bid,
  count(tir_medio)  as con_tir_medio
from public.bond_price_snapshots;
