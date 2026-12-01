-- =====================================================================
-- Team chat: one-to-one messages and "send to everyone".
--
-- messages: recipient_id null = a message to everyone on the team.
--   A person sees messages to everyone and their own one-to-one messages.
-- chat_reads: when a person last read a conversation, for unread counts.
--   thread = the other person's id (as text) or 'all' for the team-wide chat.
-- Every write goes through the rpc_* functions below.
-- =====================================================================

create table public.messages (
  id           uuid primary key default gen_random_uuid(),
  sender_id    uuid not null references public.people (id) on delete cascade,
  recipient_id uuid references public.people (id) on delete cascade,   -- null = everyone
  body         text not null check (char_length(btrim(body)) between 1 and 4000),
  created_at   timestamptz not null default now(),
  constraint messages_not_self check (recipient_id is null or recipient_id <> sender_id)
);
create index messages_created_idx on public.messages (created_at desc);
create index messages_pair_idx on public.messages (sender_id, recipient_id, created_at desc);
create index messages_recipient_idx on public.messages (recipient_id, created_at desc);

alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;
grant select on public.messages to authenticated;
create policy messages_select on public.messages for select to authenticated
  using (public.is_member() and (recipient_id is null or public.current_person_id() in (sender_id, recipient_id)));

create table public.chat_reads (
  person_id  uuid not null references public.people (id) on delete cascade,
  thread     text not null check (thread = 'all' or thread ~ '^[0-9a-f-]{36}$'),
  read_at    timestamptz not null default now(),
  primary key (person_id, thread)
);
alter table public.chat_reads enable row level security;
revoke all on public.chat_reads from anon, authenticated;
grant select on public.chat_reads to authenticated;
create policy chat_reads_select on public.chat_reads for select to authenticated
  using (person_id = public.current_person_id());

-- Send a message. p_to null = everyone. Returns the message id.
create or replace function public.rpc_send_message(p_to uuid, p_body text)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_me uuid := public.current_person_id();
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  if v_me is null then raise exception 'Your account is not on the team' using errcode = '42501'; end if;
  if v_body = '' then raise exception 'Write a message first' using errcode = '22023'; end if;
  if char_length(v_body) > 4000 then raise exception 'That message is too long (4000 characters at most)' using errcode = '22023'; end if;
  if p_to = v_me then raise exception 'You cannot message yourself' using errcode = '22023'; end if;
  if p_to is not null and not exists (select 1 from public.people where id = p_to and active) then
    raise exception 'That person is not on the team' using errcode = '22023';
  end if;
  insert into public.messages (sender_id, recipient_id, body) values (v_me, p_to, v_body) returning id into v_id;
  -- your own message counts as read
  insert into public.chat_reads (person_id, thread, read_at)
    values (v_me, coalesce(p_to::text, 'all'), now())
    on conflict (person_id, thread) do update set read_at = excluded.read_at;
  return v_id;
end $$;

-- Mark a conversation as read up to now. p_thread = a person id or 'all'.
create or replace function public.rpc_mark_chat_read(p_thread text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_me uuid := public.current_person_id();
begin
  if v_me is null then raise exception 'Your account is not on the team' using errcode = '42501'; end if;
  if p_thread is null or not (p_thread = 'all' or p_thread ~ '^[0-9a-f-]{36}$') then
    raise exception 'bad conversation' using errcode = '22023';
  end if;
  insert into public.chat_reads (person_id, thread, read_at) values (v_me, p_thread, now())
    on conflict (person_id, thread) do update set read_at = excluded.read_at;
end $$;

revoke all on function public.rpc_send_message(uuid, text) from public, anon;
revoke all on function public.rpc_mark_chat_read(text) from public, anon;
grant execute on function public.rpc_send_message(uuid, text) to authenticated;
grant execute on function public.rpc_mark_chat_read(text) to authenticated;

-- @supabase-only begin
alter publication supabase_realtime add table public.messages;
-- @supabase-only end
