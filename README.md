# Karácsonyi húzás

Családi ajándékhúzó webapp: statikus oldal (`docs/`, GitHub Pages) + Supabase adatbázis.

## Működés

- Belépés: az első alkalommal a saját meghívó linkkel, ott PIN-kódot ad meg. Utána a főoldalon név + PIN is elég.
  A nevek listája a főoldalon bárkinek látszik, aki ismeri a címet; a hibás PIN-ek zárolnak.
- Az admin veszi fel az embereket, állítja be a csoportokat (egy csoport tagjai nem húzhatják egymást), majd elindítja a sorsolást.
- Mindenki egyszer „húz”, és látja a kihúzott ember kívánságlistáját; kipipálhatja, mit szerzett már be (ezt csak ő látja).
- Ha a kihúzott ember új kívánságot vesz fel, az ajándékozója jelzést kap az appban.
- Telepíthető a telefon kezdőképernyőjére; kérésre push értesítést küld (iPhone-on csak telepítve, iOS 16.4-től).
- Kívánsághoz kép is feltölthető (a böngésző lekicsinyíti, az adatbázisban tárolódik).
- A baba listája mindenkinek megjelenik: egy ember legfeljebb kettőt választhat; egy tételt csak egy ember, kivéve ha az admin többek számára is megnyitja.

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
6. Push értesítés (nem kötelező): futtasd le a `supabase/push.sql` fájlt, telepítsd a `supabase/functions/kari-push`
   Edge Functiont, majd add meg a címét, és hívd meg egyszer (ekkor készül el a kulcspár):

   ```sql
   update karacsony.settings set push_url = 'https://PROJEKT.supabase.co/functions/v1/kari-push', push_auth = 'ANON_KULCS';
   ```

## Tudnivalók

- A táblákat a böngésző nem éri el közvetlenül, csak a `public.kari_*` függvényeken keresztül.
- A Supabase ingyenes projekt egy hét tétlenség után elaludhat.
- Törlés karácsony után: `drop schema karacsony cascade;` és a `public.kari_*` függvények eldobása.
