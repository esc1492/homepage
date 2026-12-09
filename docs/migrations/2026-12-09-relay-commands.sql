-- /mqtt 릴레이 제어 명령 큐
--
-- Supabase SQL Editor 에서 한 번 실행합니다.
-- 페이지(인증 사용자)는 INSERT/SELECT 만 하고, 상태 변경(sent/acked/failed/expired)은
-- Vercel 함수가 서비스 롤로 수행합니다. Pi 는 Supabase 자격증명을 갖지 않습니다.

create table if not exists public.relay_commands (
  id uuid primary key default gen_random_uuid(),
  device text not null
    check (device ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  relay text not null
    check (relay ~ '^[1-9][0-9]?$'),
  action text not null
    check (action in ('ON', 'OFF')),
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'acked', 'failed', 'expired')),
  requested_by uuid default auth.uid(),
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 seconds',
  claimed_at timestamptz,
  acked_at timestamptz,
  result_state text
    check (result_state is null or result_state in ('ON', 'OFF')),
  detail text
);

create index if not exists relay_commands_pending_idx
  on public.relay_commands (device, status, requested_at);

alter table public.relay_commands enable row level security;

-- 로그인한 사용자는 자신이 요청한 명령만 볼 수 있습니다.
drop policy if exists relay_commands_select_own on public.relay_commands;
create policy relay_commands_select_own
  on public.relay_commands
  for select
  to authenticated
  using (requested_by = auth.uid());

-- 명령 생성은 페이지가 Supabase 로 직접 INSERT 합니다.
drop policy if exists relay_commands_insert_own on public.relay_commands;
create policy relay_commands_insert_own
  on public.relay_commands
  for insert
  to authenticated
  with check (requested_by = auth.uid());

-- /mqtt 페이지가 명령 상태 변화(pending → sent → acked/failed)를 실시간으로 받습니다.
do $$
begin
  alter publication supabase_realtime add table public.relay_commands;
exception
  when duplicate_object then null;
end $$;
