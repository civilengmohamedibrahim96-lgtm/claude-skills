-- =====================================================================
-- Team music: "listen together" invitations. A member picks a link and
-- invites some team members. Each invitee accepts or declines; an accepted
-- invitation starts the link on that person's own device. Nothing is synced.
-- =====================================================================
create table public.music_listen_requests (
  id           uuid primary key default gen_random_uuid(),
  link_id      uuid not null references public.music_links(id) on delete cascade,
  host_id      uuid not null references public.people(id) on delete cascade,
  invitee_id   uuid not null references public.people(id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at   timestamptz not null default now(),
  responded_at timestamptz,
  check (host_id <> invitee_id)
);

alter table public.music_listen_requests enable row level security;
revoke all on public.music_listen_requests from anon;
grant select, insert, delete on public.music_listen_requests to authenticated;
-- Invitees can only change the answer, nothing else on the row.
grant update (status, responded_at) on public.music_listen_requests to authenticated;

create policy music_listen_select on public.music_listen_requests for select to authenticated
  using (public.is_member() and (host_id = public.current_person_id() or invitee_id = public.current_person_id()));
create policy music_listen_insert on public.music_listen_requests for insert to authenticated
  with check (public.is_member() and host_id = public.current_person_id());
create policy music_listen_answer on public.music_listen_requests for update to authenticated
  using (invitee_id = public.current_person_id()) with check (invitee_id = public.current_person_id());
create policy music_listen_delete on public.music_listen_requests for delete to authenticated
  using (host_id = public.current_person_id());

-- @supabase-only begin
alter publication supabase_realtime add table public.music_listen_requests;
-- @supabase-only end
