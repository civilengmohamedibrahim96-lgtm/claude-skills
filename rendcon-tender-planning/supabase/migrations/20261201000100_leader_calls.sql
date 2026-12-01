-- =====================================================================
-- Team leader + in-office calls ("come to my desk").
--
-- people.is_leader: at most one active leader, set by an admin. The leader oversees every
--   project and date and assigns work, so they have no board column and no projects.
-- calls: one row per call. The caller rings, the callee replies
--   (accepted = "on the way") or rejects; no reply within 45 s = missed.
--   A missed call stays on the callee's screen until seen_at is set.
-- Every change goes through the rpc_* functions below so a call can only
-- move ringing → accepted | rejected | missed | cancelled, by the right person.
-- =====================================================================

-- ---------- leader ----------
alter table public.people add column if not exists is_leader boolean not null default false;
create unique index if not exists people_one_leader on public.people ((true)) where is_leader and active;

-- non-admins may still edit only their own name, colour and notification prefs
create or replace function public.people_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if public.current_email() <> '' and not public.is_admin() then
    if new.email is distinct from old.email or new.role is distinct from old.role
       or new.board_order is distinct from old.board_order or new.has_column is distinct from old.has_column
       or new.active is distinct from old.active or new.is_leader is distinct from old.is_leader then
      raise exception 'Only an admin can change email, access, leader, board order or columns' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- Make one person the leader (null = no leader). Admin only.
create or replace function public.rpc_set_leader(p_person uuid)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  update public.people set is_leader = false where is_leader and (p_person is null or id <> p_person);
  if p_person is not null then
    -- the leader watches every project and assigns work; they get no column and no projects
    update public.people set is_leader = true, has_column = false where id = p_person and active;
    insert into public.project_tags (project_id, tag_id)
      select id, 'un' from public.projects where assignee_id = p_person on conflict do nothing;
    update public.projects set assignee_id = null where assignee_id = p_person;
  end if;
end $$;

-- the leader cannot be given a board column
create or replace function public.rpc_set_column(p_person uuid, p_on boolean)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if p_on and exists (select 1 from public.people where id = p_person and is_leader) then
    raise exception 'The team leader oversees all projects and has no column' using errcode = '22023';
  end if;
  update public.people set has_column = p_on where id = p_person;
  if not p_on then
    insert into public.project_tags (project_id, tag_id)
      select id, 'un' from public.projects where assignee_id = p_person on conflict do nothing;
    update public.projects set assignee_id = null where assignee_id = p_person;
  end if;
end $$;

-- ---------- calls ----------
create table public.calls (
  id           uuid primary key default gen_random_uuid(),
  caller_id    uuid not null references public.people (id) on delete cascade,
  callee_id    uuid not null references public.people (id) on delete cascade,
  status       text not null default 'ringing'
               check (status in ('ringing', 'accepted', 'rejected', 'missed', 'cancelled')),
  created_at   timestamptz not null default now(),
  answered_at  timestamptz,
  seen_at      timestamptz,               -- callee acknowledged the missed call
  constraint calls_not_self check (caller_id <> callee_id)
);
create index calls_callee_idx on public.calls (callee_id, created_at desc);
create index calls_caller_idx on public.calls (caller_id, created_at desc);

alter table public.calls enable row level security;
revoke all on public.calls from anon, authenticated;
grant select on public.calls to authenticated;
-- only the two people on a call can see it; all writes go through the functions below
create policy calls_select on public.calls for select to authenticated
  using (public.is_member() and public.current_person_id() in (caller_id, callee_id));

-- Ring someone. Returns the call id. A second ring to the same person replaces the first.
create or replace function public.rpc_start_call(p_callee uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_me uuid := public.current_person_id();
  v_id uuid;
begin
  if v_me is null then raise exception 'Your account is not on the team' using errcode = '42501'; end if;
  if p_callee = v_me then raise exception 'You cannot call yourself' using errcode = '22023'; end if;
  if not exists (select 1 from public.people where id = p_callee and active) then
    raise exception 'That person is not on the team' using errcode = '22023';
  end if;
  update public.calls set status = 'cancelled', answered_at = now()
    where caller_id = v_me and callee_id = p_callee and status = 'ringing';
  insert into public.calls (caller_id, callee_id) values (v_me, p_callee) returning id into v_id;
  return v_id;
end $$;

-- The callee replies: 'accepted' (on the way) or 'rejected'.
create or replace function public.rpc_answer_call(p_call uuid, p_answer text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_answer not in ('accepted', 'rejected') then raise exception 'bad answer' using errcode = '22023'; end if;
  update public.calls set status = p_answer, answered_at = now(), seen_at = now()
    where id = p_call and callee_id = public.current_person_id() and status = 'ringing';
  if not found then raise exception 'This call has already ended' using errcode = 'P0002'; end if;
end $$;

-- The caller hangs up before an answer.
create or replace function public.rpc_cancel_call(p_call uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  update public.calls set status = 'cancelled', answered_at = now()
    where id = p_call and caller_id = public.current_person_id() and status = 'ringing';
end $$;

-- No reply after 45 s: either person (or a reload) turns the ring into a missed call.
create or replace function public.rpc_expire_call(p_call uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  update public.calls set status = 'missed'
    where id = p_call and status = 'ringing' and created_at < now() - interval '40 seconds'
      and public.current_person_id() in (caller_id, callee_id);
end $$;

-- The callee has seen their missed call(s). p_call null = all of them.
create or replace function public.rpc_ack_calls(p_call uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  update public.calls set seen_at = now()
    where callee_id = public.current_person_id() and seen_at is null
      and status in ('missed', 'rejected', 'cancelled') and (p_call is null or id = p_call);
end $$;

revoke all on function public.rpc_set_leader(uuid) from public, anon;
revoke all on function public.rpc_start_call(uuid) from public, anon;
revoke all on function public.rpc_answer_call(uuid, text) from public, anon;
revoke all on function public.rpc_cancel_call(uuid) from public, anon;
revoke all on function public.rpc_expire_call(uuid) from public, anon;
revoke all on function public.rpc_ack_calls(uuid) from public, anon;
grant execute on function public.rpc_set_leader(uuid) to authenticated;
grant execute on function public.rpc_start_call(uuid) to authenticated;
grant execute on function public.rpc_answer_call(uuid, text) to authenticated;
grant execute on function public.rpc_cancel_call(uuid) to authenticated;
grant execute on function public.rpc_expire_call(uuid) to authenticated;
grant execute on function public.rpc_ack_calls(uuid) to authenticated;

-- @supabase-only begin
alter publication supabase_realtime add table public.calls;
-- @supabase-only end
