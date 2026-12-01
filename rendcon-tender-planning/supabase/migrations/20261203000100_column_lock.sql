-- =====================================================================
-- Column lock: an engineer locks their own board column with a password.
--
-- While a column is locked, nobody can change the projects in it (or their
-- sub-tasks, links, tags or date history), move projects into or out of it,
-- or add a project to it, except the admin and the team leader.
-- The owner unlocks it again with their lock password. If the password is
-- forgotten, the admin or the team leader resets it (unlocks and clears it).
-- Comments and reminders stay open to everyone, and email sync (service role)
-- still updates locked projects, so new dates from email are never lost.
--
-- column_locks         : who is locked (readable by every member, realtime)
-- column_lock_secrets  : the bcrypt hash + wrong-try counter. No grants at all:
--                        only the security-definer functions below touch it.
-- The plain password is never stored; nothing can read the hash back.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.column_locks (
  person_id     uuid primary key references public.people (id) on delete cascade,
  locked        boolean not null default false,
  has_password  boolean not null default false,
  changed_at    timestamptz not null default now(),
  changed_by    text not null default ''
);

create table if not exists public.column_lock_secrets (
  person_id     uuid primary key references public.people (id) on delete cascade,
  pw_hash       text not null,
  failed_count  integer not null default 0,
  failed_at     timestamptz
);

alter table public.column_locks        enable row level security;
alter table public.column_lock_secrets enable row level security;
revoke all on public.column_locks        from anon, authenticated;
revoke all on public.column_lock_secrets from anon, authenticated;
grant select on public.column_locks to authenticated;
create policy column_locks_select on public.column_locks for select to authenticated using (public.is_member());
-- column_lock_secrets: RLS on, no policy, no grant → invisible to every signed-in user

-- ---------- helpers ----------
create or replace function public.is_leader() returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.current_email() <> '' and exists (
    select 1 from public.people p
    where p.active and p.is_leader and p.email is not null and lower(p.email) = public.current_email())
$$;

-- true when the signed-in user may change projects in this column (null = Unassigned).
-- No JWT email = service role / edge function (email sync) → allowed.
create or replace function public.can_edit_column(p_person uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_person is null
      or public.current_email() = ''
      or public.is_admin()
      or public.is_leader()
      or not coalesce((select l.locked from public.column_locks l where l.person_id = p_person), false)
$$;

create or replace function public.column_locked_error(p_person uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
declare v_name text;
begin
  select name into v_name from public.people where id = p_person;
  raise exception '%''s column is locked. Only the admin or the team leader can change it.', coalesce(v_name, 'This')
    using errcode = '42501';
end $$;

revoke all on function public.is_leader() from public, anon;
revoke all on function public.can_edit_column(uuid) from public, anon;
revoke all on function public.column_locked_error(uuid) from public, anon;
grant execute on function public.is_leader() to authenticated, service_role;
grant execute on function public.can_edit_column(uuid) to authenticated, service_role;
grant execute on function public.column_locked_error(uuid) to authenticated, service_role;   -- only raises

-- ---------- guards (triggers: a blocked change fails with a clear message) ----------
create or replace function public.projects_lock_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and not public.can_edit_column(old.assignee_id) then
    -- a comment or sub-task "touch" only bumps updated_at / updated_by: let it through
    if tg_op = 'UPDATE'
       and (to_jsonb(new) - array['updated_at', 'updated_by', 'search_norm'])
         = (to_jsonb(old) - array['updated_at', 'updated_by', 'search_norm']) then
      return new;
    end if;
    perform public.column_locked_error(old.assignee_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') and not public.can_edit_column(new.assignee_id) then
    perform public.column_locked_error(new.assignee_id);
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

drop trigger if exists projects_lock_guard on public.projects;
-- name sorts after projects_before_write, so updated_at is already set when this runs
create trigger projects_lock_guard before insert or update or delete on public.projects
  for each row execute function public.projects_lock_guard();

create or replace function public.project_child_lock_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare v_pid uuid; v_assignee uuid;
begin
  v_pid := case when tg_op = 'DELETE' then old.project_id else new.project_id end;
  select assignee_id into v_assignee from public.projects where id = v_pid;
  if not public.can_edit_column(v_assignee) then
    perform public.column_locked_error(v_assignee);
  end if;
  if tg_op = 'UPDATE' and new.project_id is distinct from old.project_id then
    select assignee_id into v_assignee from public.projects where id = old.project_id;
    if not public.can_edit_column(v_assignee) then perform public.column_locked_error(v_assignee); end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

drop trigger if exists subtasks_lock_guard on public.subtasks;
drop trigger if exists links_lock_guard on public.links;
drop trigger if exists project_tags_lock_guard on public.project_tags;
drop trigger if exists date_changes_lock_guard on public.date_changes;
create trigger subtasks_lock_guard before insert or update or delete on public.subtasks
  for each row execute function public.project_child_lock_guard();
create trigger links_lock_guard before insert or update or delete on public.links
  for each row execute function public.project_child_lock_guard();
create trigger project_tags_lock_guard before insert or update or delete on public.project_tags
  for each row execute function public.project_child_lock_guard();
create trigger date_changes_lock_guard before insert or update or delete on public.date_changes
  for each row execute function public.project_child_lock_guard();

-- ---------- RPCs ----------
-- Lock my own column. The first time (or to change it while unlocked) pass a new password;
-- after that, locking needs no password.
create or replace function public.rpc_lock_column(p_new_password text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_me uuid := public.current_person_id();
  v_locked boolean;
begin
  if v_me is null then raise exception 'Your account is not on the team' using errcode = '42501'; end if;
  if not exists (select 1 from public.people where id = v_me and has_column) then
    raise exception 'You have no board column to lock' using errcode = '22023';
  end if;
  select locked into v_locked from public.column_locks where person_id = v_me;
  if p_new_password is not null then
    if coalesce(v_locked, false) then
      raise exception 'Unlock your column first, then choose a new password' using errcode = '22023';
    end if;
    if length(p_new_password) < 4 then
      raise exception 'Use at least 4 characters for the lock password' using errcode = '22023';
    end if;
    if length(p_new_password) > 72 then
      raise exception 'Use at most 72 characters for the lock password' using errcode = '22023';
    end if;
    insert into public.column_lock_secrets (person_id, pw_hash, failed_count, failed_at)
      values (v_me, extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)), 0, null)
      on conflict (person_id) do update set pw_hash = excluded.pw_hash, failed_count = 0, failed_at = null;
  elsif not exists (select 1 from public.column_lock_secrets where person_id = v_me) then
    raise exception 'Choose a lock password first' using errcode = '22023';
  end if;
  insert into public.column_locks (person_id, locked, has_password, changed_at, changed_by)
    values (v_me, true, true, now(), coalesce(public.current_person_name(), ''))
    on conflict (person_id) do update
      set locked = true, has_password = true, changed_at = now(), changed_by = excluded.changed_by;
end $$;

-- Unlock a column. The owner needs their lock password; the admin and the leader do not.
-- Returns 'ok', 'wrong' (bad password) or 'wait' (5 wrong tries: wait 5 minutes).
-- Returns instead of raising so the wrong-try counter is kept.
create or replace function public.rpc_unlock_column(p_person uuid, p_password text default null)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  v_me uuid := public.current_person_id();
  s public.column_lock_secrets;
begin
  if v_me is null then raise exception 'Your account is not on the team' using errcode = '42501'; end if;
  if not (public.is_admin() or public.is_leader()) then
    if p_person is distinct from v_me then
      raise exception 'Only the owner, the admin or the team leader can unlock this column' using errcode = '42501';
    end if;
    select * into s from public.column_lock_secrets where person_id = v_me for update;
    if found then
      if s.failed_count >= 5 and s.failed_at > now() - interval '5 minutes' then
        return 'wait';
      end if;
      if p_password is null or extensions.crypt(p_password, s.pw_hash) <> s.pw_hash then
        update public.column_lock_secrets
          set failed_count = case when failed_at is null or failed_at < now() - interval '5 minutes' then 1 else failed_count + 1 end,
              failed_at = now()
          where person_id = v_me;
        return 'wrong';
      end if;
      update public.column_lock_secrets set failed_count = 0, failed_at = null where person_id = v_me;
    end if;
  end if;
  update public.column_locks
    set locked = false, changed_at = now(), changed_by = coalesce(public.current_person_name(), '')
    where person_id = p_person;
  return 'ok';
end $$;

-- Forgotten password: the admin or the leader unlocks the column and clears its password.
create or replace function public.rpc_reset_column_lock(p_person uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not (public.is_admin() or public.is_leader()) then
    raise exception 'Only the admin or the team leader can reset a lock password' using errcode = '42501';
  end if;
  delete from public.column_lock_secrets where person_id = p_person;
  update public.column_locks
    set locked = false, has_password = false, changed_at = now(), changed_by = coalesce(public.current_person_name(), '')
    where person_id = p_person;
end $$;

revoke all on function public.rpc_lock_column(text) from public, anon;
revoke all on function public.rpc_unlock_column(uuid, text) from public, anon;
revoke all on function public.rpc_reset_column_lock(uuid) from public, anon;
grant execute on function public.rpc_lock_column(text) to authenticated;
grant execute on function public.rpc_unlock_column(uuid, text) to authenticated;
grant execute on function public.rpc_reset_column_lock(uuid) to authenticated;

-- @supabase-only begin
alter publication supabase_realtime add table public.column_locks;
-- @supabase-only end
