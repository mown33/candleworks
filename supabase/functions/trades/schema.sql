-- "내 매매 기록": closed OKX positions, one row per position lifecycle (posId is reused, so posId + cTime).
-- Run once in Supabase > SQL Editor.
create table if not exists public.okx_trades (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  pos_id text not null,
  c_time bigint not null,
  u_time bigint not null,
  inst_id text not null,
  direction text,
  lever numeric, open_px numeric, close_px numeric,
  contracts numeric, qty numeric,
  realized_pnl numeric, pnl numeric, fee numeric, funding_fee numeric, liq_penalty numeric,
  type text,
  raw jsonb,
  primary key (user_id, pos_id, c_time)
);
alter table public.okx_trades enable row level security;
grant select, insert, update on public.okx_trades to authenticated;
drop policy if exists "own rows read" on public.okx_trades;
drop policy if exists "own rows insert" on public.okx_trades;
drop policy if exists "own rows update" on public.okx_trades;
create policy "own rows read" on public.okx_trades for select to authenticated using (auth.uid() = user_id);
create policy "own rows insert" on public.okx_trades for insert to authenticated with check (auth.uid() = user_id);
create policy "own rows update" on public.okx_trades for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index if not exists okx_trades_user_time on public.okx_trades (user_id, u_time desc);
