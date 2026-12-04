# GLASHAUS

Padel-App der Gruppe am TCW Wettswil: Trainings, Matches, Levels, Clubs, Turniere, Chats, Coach-Bereich.

## Aufbau

| Ordner | Inhalt | Läuft bei |
|---|---|---|
| `app/` | Die App (statische Dateien). `config.js` enthält Supabase-URL, anon key und Worker-Adresse. | Cloudflare Pages, Ausgabeordner `app` |
| `supabase/schema.sql` | Tabellen, Zugriffsregeln, Funktionen, Foto-Speicher | Supabase SQL Editor, einmalig |
| `supabase/import.sql` | Daten aus der Claude-App | Supabase SQL Editor, einmalig nach schema.sql |
| `worker/index.js` | Wetter (stündlich), Turniere, Wochenbericht, Sicherung (Sonntag), KI-Zusammenfassung | Cloudflare Worker |

## Geheim

Nie ins Repository: service_role key, Anthropic-Schlüssel, Brevo-Schlüssel. Diese gehören nur in die Secrets des Workers.
Der anon key in `app/config.js` darf öffentlich sein, die Zugriffsregeln in der Datenbank schützen die Daten.

## Änderungen

Änderungen an `app/` gehen nach einem Push auf GitHub automatisch online (Cloudflare Pages).
Änderungen an der Datenbank kommen als SQL-Datei für den Supabase SQL Editor.
Änderungen am Worker: Code in Cloudflare unter Workers > glashaus-jobs > Edit code ersetzen.
