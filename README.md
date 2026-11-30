# Ajándékhúzó

Titkos ajándékhúzó webapp és Android app: statikus oldal (`docs/`) + Supabase adatbázis + TWA Android csomag (`android/`).
Egy telepítés tetszőleges számú, egymástól teljesen elkülönülő eseményt (húzást) szolgál ki; minden eseményt
a saját adminja állít be az appon belül, kódot vagy adatbázist érintenie nem kell.

## Mit tud?

- **Új húzás bárkinek:** a nyitóoldalon eseményt hozhat létre (név + PIN), ő lesz az admin.
- **Admin felület** (Admin fül) – minden beállítás egy helyen:
  - résztvevők felvétele, átnevezése, törlése, admin jog adása, személyes meghívó linkek, PIN-törlés jóváhagyása;
  - csoportok (egy csoport tagjai nem húzhatják egymást);
  - közös listák (pl. egy kisbaba kívánságai; legfeljebb 5), tételenként „többen is választhatják”;
  - esemény neve, megjelenés (karácsony / általános / születésnap), ajándékozás napja, keret, üzenet a résztvevőknek;
  - hány tételt választhat egy ember egy közös listáról, legfeljebb hány tétel lehet egy listán;
  - képfeltöltés be/ki, névválasztós belépés be/ki, csatlakozási kód és csoportlink, új kód;
  - sorsolás indítása / törlése, haladás; bejelentett tételek moderálása; az esemény végleges törlése.
- **Résztvevők:** kívánságlista (link, megjegyzés, kép), egyszeri húzás animációval, „beszereztem” pipák (csak ő látja),
  közös listákról választás, értesítés új kívánságról, ⚑ Jelentés, PIN-csere, fiók törlése.
- **Belépés:** első alkalommal a személyes meghívó linkkel (PIN megadása), utána a csatlakozási kóddal / csoportlinkkel,
  név + PIN. Hibás PIN-ek után zárolás. E-mail cím nem kell.
- **Adatvédelem:** a húzás eredményét senki nem látja (az admin sem), a közös listán nem látszik, ki mit választott;
  13 hónap tétlenség után az esemény törlődik (`huzas_cleanup`).

## Telepítés (üzemeltető, egyszer)

1. Supabase projekt → SQL Editor: `supabase/schema.sql`, majd `supabase/push.sql` (meglévő projektben is futtatható, a `huzas` sémát használja).
2. `docs/config.js`: projekt URL, publishable kulcs, az app neve, **az üzemeltető neve és e-mail címe** (az adatvédelmi oldalakon jelenik meg).
3. Statikus tárhely a `docs/` mappára (pl. GitHub Pages saját domainnel – az Android apphoz saját domain kell, lásd `ANDROID.md`).
4. Push értesítés (nem kötelező): telepítsd a `supabase/functions/huzas-push` Edge Functiont (`PUSH_CONTACT` titok: `mailto:…` cím), majd:

   ```sql
   update huzas.push_config set push_url = 'https://PROJEKT.supabase.co/functions/v1/huzas-push', push_auth = 'ANON_KULCS';
   ```

   és hívd meg egyszer a függvényt (ekkor készül el a VAPID kulcspár).
5. Ajánlott napi karbantartás (pg_cron): `select cron.schedule('huzas-cleanup', '0 3 * * *', 'select public.huzas_cleanup()');`
6. Android és Google Play: lásd [ANDROID.md](ANDROID.md).

Ezután minden további beállítás az appban történik.

## Tudnivalók

- A táblákat a böngésző nem éri el közvetlenül, csak a `public.huzas_*` függvényeken keresztül; minden függvény ellenőrzi, hogy a hívó a saját eseményében dolgozik.
- Visszaélés elleni korlát: egy forrásról naponta 5 új esemény (az IP-t csak egyirányú lenyomatként, 24 órán át tároljuk).
- A jogi oldalak (`adatvedelem.html`, `feltetelek.html`, `fiok-torlese.html`) sablonok – éles indulás előtt érdemes jogásszal átnézetni.
- Bemutató: `…/#demo` (húzás animáció) és `…/#demo-utana` (a húzás utáni nézet), szerver nélkül.
- Teljes törlés: `drop schema huzas cascade;` és a `public.huzas_*` függvények eldobása.
