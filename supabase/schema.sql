-- GLASHAUS: Datenbank für Supabase
-- Einmal im SQL Editor ausführen. Danach import.sql.

-- Mitglieder: verbindet das Login (auth.users) mit der Spieler-ID (pid) der App
create table if not exists public.members (
  auth_id uuid primary key references auth.users on delete cascade,
  pid text unique not null,
  role text not null default 'player' check (role in ('player','coach','owner')),
  email text,
  created_at timestamptz not null default now()
);

create table if not exists public.app_settings (
  key text primary key,
  value text not null
);
insert into public.app_settings(key, value) values ('invite_code', 'GLASHAUS-2027')
  on conflict (key) do nothing;

-- Alle App-Daten als Dokumente, gleiches Modell wie bisher: Sammlung + ID + Inhalt
create table if not exists public.docs (
  coll text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (coll, id)
);
alter table public.docs replica identity full;

-- Hilfsfunktionen für die Zugriffsregeln
create or replace function public.my_pid() returns text
  language sql stable security definer set search_path = public
  as $$ select pid from members where auth_id = auth.uid() $$;
create or replace function public.my_role() returns text
  language sql stable security definer set search_path = public
  as $$ select role from members where auth_id = auth.uid() $$;
create or replace function public.is_member() returns boolean
  language sql stable as $$ select public.my_pid() is not null $$;
create or replace function public.is_coach() returns boolean
  language sql stable as $$ select coalesce(public.my_role() in ('coach','owner'), false) $$;
create or replace function public.is_owner() returns boolean
  language sql stable as $$ select coalesce(public.my_role() = 'owner', false) $$;

-- Darf ich den Chat dieses Matches sehen? Organisator oder eingetragen
create or replace function public.in_match(k text) returns boolean
  language sql stable security definer set search_path = public
  as $$
    select split_part(k, '~', 1) = my_pid()
      or exists (select 1 from docs where coll = 'joins' and id = my_pid() and data->'j' ? k)
      or (is_owner() and (split_part(k, '~', 1) like 'test-%'
          or exists (select 1 from docs where coll = 'joins' and id like 'test-%' and data->'j' ? k)))
  $$;

-- Registrierung: Einladungscode prüfen, Mitglied anlegen, optional altes Profil übernehmen
create or replace function public.redeem_invite(code text, claim text default null) returns text
  language plpgsql security definer set search_path = public
  as $$
  declare
    p text; r text := 'player'; cfg jsonb; first boolean;
  begin
    if auth.uid() is null then raise exception 'not_signed_in'; end if;
    select pid into p from members where auth_id = auth.uid();
    if p is not null then return p; end if;
    if code is distinct from (select value from app_settings where key = 'invite_code') then
      raise exception 'invalid_code';
    end if;
    p := auth.uid()::text;
    if claim is not null and claim <> '' then
      if claim like 'test-%' or exists (select 1 from members where pid = claim)
         or not exists (select 1 from docs where coll = 'profiles' and id = claim) then
        raise exception 'claim_not_available';
      end if;
      p := claim;
    end if;
    select data into cfg from docs where coll = 'config' and id = 'main';
    select not exists (select 1 from members) into first;
    if first or (cfg->>'owner') = p then r := 'owner';
    elsif coalesce(cfg->'coaches', '[]'::jsonb) ? p then r := 'coach';
    end if;
    insert into members(auth_id, pid, role, email)
      values (auth.uid(), p, r, (select email from auth.users where id = auth.uid()));
    return p;
  end $$;

-- Alte Profile aus der Claude-App, die noch niemand übernommen hat
create or replace function public.unclaimed_profiles() returns table(id text, nick text)
  language sql stable security definer set search_path = public
  as $$
    select d.id, coalesce(d.data->>'nick', '') from docs d
    where d.coll = 'profiles' and d.id not like 'test-%'
      and not exists (select 1 from members m where m.pid = d.id)
  $$;

-- Rolle ändern (nur Besitzer)
create or replace function public.set_role(target_pid text, new_role text) returns void
  language plpgsql security definer set search_path = public
  as $$
  begin
    if not is_owner() then raise exception 'not_allowed'; end if;
    if new_role not in ('player','coach','owner') then raise exception 'bad_role'; end if;
    update members set role = new_role where pid = target_pid;
  end $$;

grant select, insert, update, delete on public.docs to authenticated;
grant select on public.members to authenticated;
grant execute on function public.redeem_invite(text, text) to authenticated;
grant execute on function public.unclaimed_profiles() to authenticated;
grant execute on function public.set_role(text, text) to authenticated;

-- Zugriffsregeln
alter table public.members enable row level security;
alter table public.app_settings enable row level security;
alter table public.docs enable row level security;

drop policy if exists members_read on public.members;
create policy members_read on public.members for select
  using (auth_id = auth.uid() or public.is_coach());

drop policy if exists settings_owner on public.app_settings;
create policy settings_owner on public.app_settings for all
  using (public.is_owner()) with check (public.is_owner());

-- Lesen
drop policy if exists docs_read on public.docs;
create policy docs_read on public.docs for select using (
  public.is_member() and (
    coll not in ('coachdata','dm','mchat','sessions','prefs')
    or (coll = 'coachdata' and public.is_coach())
    or (coll = 'prefs' and id = public.my_pid())
    or (coll = 'dm' and (data->>'u' = public.my_pid() or data->>'to' = public.my_pid()
        or (public.is_owner() and (data->>'u' like 'test-%' or data->>'to' like 'test-%'))))
    or (coll = 'mchat' and public.in_match(data->>'k'))
    or (coll = 'sessions' and (coalesce((data->>'private')::boolean, false) = false
        or public.is_coach() or data->'invited' ? public.my_pid()))
  )
);

-- Schreiben: Besitzer darf alles (auch für die Test-Spieler)
drop policy if exists docs_owner on public.docs;
create policy docs_owner on public.docs for all
  using (public.is_owner()) with check (public.is_owner());

-- Coaches: Trainings, Einstellungen, Auswertungen
drop policy if exists docs_coach on public.docs;
create policy docs_coach on public.docs for all
  using (public.is_coach() and coll in ('sessions','config','coachdata'))
  with check (public.is_coach() and coll in ('sessions','config','coachdata'));

-- Eigene Dokumente: id = eigene Spieler-ID
drop policy if exists docs_self on public.docs;
create policy docs_self on public.docs for all
  using (coll in ('signups','profiles','hosted','joins','clubratings','extclubs','prefs') and id = public.my_pid())
  with check (coll in ('signups','profiles','hosted','joins','clubratings','extclubs','prefs') and id = public.my_pid());

-- Chats und Americano
drop policy if exists docs_msg_insert on public.docs;
create policy docs_msg_insert on public.docs for insert with check (
  public.is_member() and (
    (coll = 'chat' and data->>'u' = public.my_pid())
    or (coll = 'dm' and data->>'u' = public.my_pid())
    or (coll = 'mchat' and data->>'u' = public.my_pid() and public.in_match(data->>'k'))
    or coll = 'amer'
  )
);
drop policy if exists docs_msg_delete on public.docs;
create policy docs_msg_delete on public.docs for delete using (
  (coll in ('chat','dm','mchat') and data->>'u' = public.my_pid())
  or (coll = 'chat' and public.is_coach())
  or (coll = 'amer' and (data->>'by' = public.my_pid() or public.is_coach()))
);
drop policy if exists docs_amer_update on public.docs;
create policy docs_amer_update on public.docs for update
  using (coll = 'amer' and public.is_member()) with check (coll = 'amer' and public.is_member());

-- Live-Updates
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

-- Fotos: öffentlich lesbar über zufällige Namen, Hochladen nur für Mitglieder
insert into storage.buckets (id, name, public) values ('fotos', 'fotos', true)
  on conflict (id) do nothing;
drop policy if exists fotos_upload on storage.objects;
create policy fotos_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and public.is_member());
