-- =====================================================================
-- Team music: also accept YouTube video and playlist links.
-- Replaces the url check from 20261222000100_music.sql.
-- =====================================================================
alter table public.music_links drop constraint if exists music_links_url_check;
alter table public.music_links add constraint music_links_url_check check (
  url ~ '^https://((www\.|play\.)?anghami\.com/(playlist|song|album)/[0-9]+|www\.youtube\.com/(watch\?v=[A-Za-z0-9_-]{11}|playlist\?list=[A-Za-z0-9_-]{10,64}))'
);
