# Karácsonyi húzás

Családi ajándékhúzó webapp: statikus oldal (`docs/`, GitHub Pages) + Supabase adatbázis.

## Működés

- Belépés: az első alkalommal a saját meghívó linkkel, ott PIN-kódot ad meg. Utána a főoldalon név + PIN is elég.
  A nevek listája a főoldalon bárkinek látszik, aki ismeri a címet; a hibás PIN-ek zárolnak.
- Az admin veszi fel az embereket, állítja be a párokat (ők nem húzhatják egymást), majd elindítja a sorsolást.
- Mindenki egyszer „húz”, és látja a kihúzott ember kívánságlistáját.
- Ha a kihúzott ember új kívánságot vesz fel, az ajándékozója jelzést kap az appban.
- A baba listája mindenkinek megjelenik: egy tételt csak egy ember választhat, egy ember legfeljebb kettőt.

- Elfelejtett PIN: a családtag kérést küld, az admin hagyja jóvá. Az admin az appban kap róla jelzést (a nyitott oldal fél percenként ellenőrzi).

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
