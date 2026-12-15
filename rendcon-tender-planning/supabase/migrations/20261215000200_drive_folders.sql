-- =====================================================================
-- Every new project gets its own folder in the team's Google Drive, whether it
-- is created in the app or by the email sync. A trigger asks the drive edge
-- function (with the cron secret) to create the folder in the background.
-- If Drive is not connected yet the function answers 409 and nothing happens;
-- uploads still create the folder on first use.
-- =====================================================================

-- @supabase-only begin
create or replace function public.rendcon_drive_folder_for_new_project()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  perform net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'rendcon_functions_url') || '/drive',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'rendcon_cron_secret')),
    body := jsonb_build_object('action', 'ensure_folder', 'projectId', new.id),
    timeout_milliseconds := 30000);
  return new;
exception when others then
  -- never block creating a project because Drive is unavailable
  return new;
end;
$fn$;

drop trigger if exists projects_drive_folder on public.projects;
create trigger projects_drive_folder
  after insert on public.projects
  for each row execute function public.rendcon_drive_folder_for_new_project();
-- @supabase-only end
