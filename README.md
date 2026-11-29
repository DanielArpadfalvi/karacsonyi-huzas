# Karácsonyi húzás

Családi ajándékhúzó webapp: statikus oldal (`docs/`, GitHub Pages) + Supabase adatbázis.

## Működés

- Belépés: mindenki saját meghívó linket kap az admintól; az első belépéskor PIN-kódot ad meg, utána azzal lép be.
- Az admin veszi fel az embereket, állítja be a párokat (ők nem húzhatják egymást), majd elindítja a sorsolást.
- Mindenki egyszer „húz”, és látja a kihúzott ember kívánságlistáját.
- A baba listája mindenkinek megjelenik: egy tételt csak egy ember választhat, egy ember legfeljebb kettőt.

- Elfelejtett PIN: a családtag kérést küld, az admin hagyja jóvá. E-mail értesítő: `apps-script/ertesito.gs` (Supabase `pg_net` bővítmény kell hozzá).

## Telepítés

1. Supabase SQL Editor: futtasd le a `supabase/schema.sql` fájlt (meglévő projektben is futtatható).
2. Vedd fel az első admint és a babát:

   ```sql
   insert into karacsony.people (name, is_admin) values ('Admin neve', true);
   insert into karacsony.people (name, is_baby) values ('Baba neve', true);
   ```

3. Kérdezd le az admin linkjének kulcsát, és nyisd meg az oldalt `…/#u=KULCS` címmel:

   ```sql
   select name, link_key from karacsony.people where is_admin;
   ```

4. A projekt URL-jét és publishable kulcsát írd a `docs/config.js` fájlba.
5. GitHub: Settings → Pages → `main` ág, `/docs` mappa.

## Tudnivalók

- A táblákat a böngésző nem éri el közvetlenül, csak a `public.kari_*` függvényeken keresztül.
- A Supabase ingyenes projekt egy hét tétlenség után elaludhat.
- Törlés karácsony után: `drop schema karacsony cascade;` és a `public.kari_*` függvények eldobása.
