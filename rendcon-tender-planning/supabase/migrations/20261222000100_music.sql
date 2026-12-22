-- =====================================================================
-- Team music: shared list of Anghami playlist / song / album links.
-- Every team member can see, add and remove them. Playback happens in
-- the browser (embedded player); nothing is synced between devices.
-- =====================================================================
create table public.music_links (
  id          uuid primary key default gen_random_uuid(),
  title       text not null default '' check (length(btrim(title)) <= 120),
  url         text not null check (url ~ '^https://(www\.|play\.)?anghami\.com/(playlist|song|album)/[0-9]+'),
  added_by    text not null default '',
  created_at  timestamptz not null default now()
);

alter table public.music_links enable row level security;
revoke all on public.music_links from anon;
grant select, insert, delete on public.music_links to authenticated;
create policy music_links_select on public.music_links for select to authenticated using (public.is_member());
create policy music_links_insert on public.music_links for insert to authenticated with check (public.is_member());
create policy music_links_delete on public.music_links for delete to authenticated using (public.is_member());

-- @supabase-only begin
alter publication supabase_realtime add table public.music_links;
-- @supabase-only end
