-- =====================================================================
-- Assets: shared Google Drive links (template folders and files).
-- Every team member can see, add, rename, relink and remove them.
-- kind = 'auto' means the app guesses the icon from the link / name.
-- =====================================================================
create table public.assets (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) > 0),
  url         text not null check (url ~ '^https://[^[:space:]]+$'),
  kind        text not null default 'auto'
              check (kind in ('auto','folder','excel','word','ppt','pdf','cad','image','video','zip','file')),
  note        text not null default '',
  updated_by  text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.assets enable row level security;
revoke all on public.assets from anon;
grant select, insert, update, delete on public.assets to authenticated;
create policy assets_select on public.assets for select to authenticated using (public.is_member());
create policy assets_insert on public.assets for insert to authenticated with check (public.is_member());
create policy assets_update on public.assets for update to authenticated using (public.is_member()) with check (public.is_member());
create policy assets_delete on public.assets for delete to authenticated using (public.is_member());

-- @supabase-only begin
alter publication supabase_realtime add table public.assets;
-- @supabase-only end
