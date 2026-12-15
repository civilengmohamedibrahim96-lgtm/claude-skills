-- =====================================================================
-- Google Drive: uploads from the platform go straight to the team's Drive.
-- drive_connection holds the one Google refresh token. No client policy:
-- only the edge function (service role) can read or write it.
-- project_files lists the uploaded files; every member reads and adds them.
-- =====================================================================
alter table public.projects add column if not exists drive_folder_id text not null default '';

create table if not exists public.drive_connection (
  id            int primary key default 1 check (id = 1),
  refresh_token text not null,
  connected_by  text not null default '',
  connected_at  timestamptz not null default now()
);
alter table public.drive_connection enable row level security;
revoke all on public.drive_connection from anon, authenticated;

create table if not exists public.project_files (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references public.projects (id) on delete cascade,
  drive_file_id text not null,
  name          text not null,
  mime          text not null default '',
  size          bigint not null default 0,
  web_link      text not null default '',
  uploaded_by   text not null default '',
  created_at    timestamptz not null default now()
);
create index if not exists project_files_project_idx on public.project_files (project_id);

alter table public.project_files enable row level security;
revoke all on public.project_files from anon;
grant select, insert, delete on public.project_files to authenticated;
create policy project_files_select on public.project_files for select to authenticated using (public.is_member());
create policy project_files_insert on public.project_files for insert to authenticated with check (public.is_member());
create policy project_files_delete on public.project_files for delete to authenticated using (public.is_member());

-- @supabase-only begin
alter publication supabase_realtime add table public.project_files;
-- @supabase-only end
