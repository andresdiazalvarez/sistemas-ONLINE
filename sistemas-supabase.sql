create table if not exists public.sistemas_projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  revision integer not null default 1 check (revision > 0)
);

alter table public.sistemas_projects enable row level security;
revoke all on public.sistemas_projects from anon, authenticated;
grant select, insert, update, delete on public.sistemas_projects to authenticated;

drop policy if exists sistemas_owner on public.sistemas_projects;
create policy sistemas_owner on public.sistemas_projects
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
