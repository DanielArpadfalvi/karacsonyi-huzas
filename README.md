# Karácsonyi húzás

Családi ajándékhúzó webapp: statikus oldal (`docs/`, GitHub Pages) + Supabase adatbázis.

## Működés

- Belépés: családi kód, név, saját PIN-kód (az első belépéskor kell megadni).
- Az admin veszi fel az embereket, állítja be a párokat (ők nem húzhatják egymást), majd elindítja a sorsolást.
- Mindenki egyszer „húz”, és látja a kihúzott ember kívánságlistáját.
- A baba listája mindenkinek megjelenik: egy tételt csak egy ember választhat, egy ember legfeljebb kettőt.

## Telepítés

1. Supabase SQL Editor: futtasd le a `supabase/schema.sql` fájlt (meglévő projektben is futtatható).
2. Vedd fel a családi kódot és az első admint:

   ```sql
   insert into karacsony.settings (family_code) values ('valami-hosszu-kod');
   insert into karacsony.people (name, is_admin) values ('Admin neve', true);
   insert into karacsony.people (name, is_baby) values ('Baba neve', true);
   ```

3. A projekt URL-jét és publishable kulcsát írd a `docs/config.js` fájlba.
4. GitHub: Settings → Pages → `main` ág, `/docs` mappa.

## Tudnivalók

- A táblákat a böngésző nem éri el közvetlenül, csak a `public.kari_*` függvényeken keresztül.
- A Supabase ingyenes projekt egy hét tétlenség után elaludhat.
- Törlés karácsony után: `drop schema karacsony cascade;` és a `public.kari_*` függvények eldobása.
