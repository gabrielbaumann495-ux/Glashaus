-- Gelöschte Chats für alle Geräte: jeder Spieler hat ein eigenes Dokument prefs/<Spieler-ID>, das nur er selbst lesen und schreiben kann.
-- Einmal im Supabase SQL Editor ausführen. Ändert nur zwei Zugriffsregeln, keine Daten.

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

drop policy if exists docs_self on public.docs;
create policy docs_self on public.docs for all
  using (coll in ('signups','profiles','hosted','joins','clubratings','extclubs','prefs') and id = public.my_pid())
  with check (coll in ('signups','profiles','hosted','joins','clubratings','extclubs','prefs') and id = public.my_pid());
