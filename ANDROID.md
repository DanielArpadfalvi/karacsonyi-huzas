# Android app és Google Play kiadás

Az Android app egy **Trusted Web Activity (TWA)**: a telefonon a Chrome motorjával, címsor nélkül, teljes képernyőn
futtatja a weboldalt (`docs/`). Előnye, hogy minden módosítás a weboldalon azonnal megjelenik az appban is (nem kell
új verziót feltölteni), és a push értesítések az app nevében érkeznek.

## 1. Előfeltételek

| Mi kell | Miért |
|---|---|
| **Saját domain** (pl. `ajandekhuzo.hu`) HTTPS-sel | A TWA csak akkor fut címsor nélkül, ha a domain gyökerében (`/.well-known/assetlinks.json`) igazolja, hogy az app hozzá tartozik. GitHub Pages projektoldalon (`felhasznalo.github.io/repo`) ez nem megoldható, saját domainnel igen (GitHub Pages → Custom domain). |
| Supabase projekt | `supabase/schema.sql`, `supabase/push.sql`, Edge Function – lásd README. |
| Google Play fejlesztői fiók | Egyszeri 25 USD. Magánszemélyként regisztrált új fióknál **zárt teszt kell legalább 12 tesztelővel, 14 napon át folyamatosan**, mielőtt nyilvánosan kiadható. Cégként (D-U-N-S számmal) regisztrált fióknál ez nem kell. |
| JDK 17+ és Android SDK (API 36) | A fordításhoz. |

## 2. Beállítás

1. `docs/config.js`: Supabase cím és kulcs, az app neve, **az üzemeltető neve és e-mail címe** (ez kerül az adatvédelmi oldalra).
2. `android/twa.properties`: `applicationId` (pl. `hu.ajandekhuzo.app` – kiadás után nem módosítható), `host` (a saját domain), `appName`.
3. Ikonok: `docs/icon-*.png` és `android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png`, nyitókép: `res/drawable-nodpi/splash.png`.

## 3. Feltöltési kulcs (egyszer)

A Play App Signing miatt a Google tárolja a végső aláíró kulcsot; neked csak egy *feltöltési kulcs* kell.
Ezt te hozod létre, és **soha ne kerüljön gitbe**:

```powershell
keytool -genkeypair -v -keystore C:\kulcsok\ajandekhuzo-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
```

Utána hozd létre az `android/keystore.properties` fájlt (a `.gitignore` kizárja):

```properties
storeFile=C:/kulcsok/ajandekhuzo-upload.jks
storePassword=...
keyAlias=upload
keyPassword=...
```

## 4. Fordítás

```bash
android/build.sh            # debug APK próbára (Drive „Mobile games” mappába is felkerül)
android/build.sh release    # app-release.aab a Play Store-ba
```

Minden új Play feltöltés előtt növeld a `versionCode` értékét a `twa.properties`-ben.
Webes módosításhoz nem kell új app-verzió.

## 5. Digital Asset Links (a címsor eltüntetése)

1. Play Console → az app → *Tesztelés és kiadás → App integritás → App-aláírás*: másold ki az **alkalmazás-aláíró kulcs SHA-256** ujjlenyomatát
   (és ha helyben is tesztelsz, a feltöltési kulcsét: `keytool -list -v -keystore ...jks`).
2. Töltsd ki a `docs/.well-known/assetlinks.json` fájlt (`package_name` és ujjlenyomatok), és tedd ki, hogy a
   `https://DOMAIN/.well-known/assetlinks.json` címen elérhető legyen. A `docs/.nojekyll` fájl kell, hogy a GitHub Pages kiszolgálja a pontos mappát.
3. Ellenőrzés: `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://DOMAIN&relation=delegate_permission/common.handle_all_urls`

## 6. Play Console ellenőrzőlista

**Alapadatok**
- Alkalmazás típusa: App · Ingyenes (vagy fizetős – a fizetős appot a Google számlázza, kódot nem igényel)
- Kategória: *Életmód*; címkék: ajándék, kívánságlista
- Elérhetőség: e-mail cím (kötelező), webhely

**Szabályzatok (App content)**
- *Adatvédelmi irányelvek URL:* `https://DOMAIN/adatvedelem.html`
- *Fióktörlés:* az appban (Saját listám → Fiókom → Fiók törlése) és weben: `https://DOMAIN/fiok-torlese.html`
- *Hirdetések:* Nincs
- *Alkalmazás-hozzáférés:* bejelentkezés kell → adj meg a bírálóknak egy teszteseményt: a csatlakozási kódot, egy nevet és PIN-kódot (hozz létre külön „Play bírálat” eseményt)
- *Célközönség:* 18+ (a szervező); nem gyerekeknek szól → így nem vonatkozik rá a Családi szabályzat
- *Tartalom-besorolás (IARC kérdőív):* felhasználók közötti interakció: **igen** (zárt csoportban, megosztott szöveg/kép), helymegosztás: nem, vásárlás: nem
- *Felhasználói tartalom (UGC):* van; moderálás: ⚑ Jelentés gomb minden tételen → az esemény adminja kapja, törölheti a tételt és a résztvevőt; feltételek: `https://DOMAIN/feltetelek.html`
- *Kormányzati app / pénzügyi funkciók / egészség:* nem

**Adatbiztonság (Data safety) – javasolt válaszok**

| Kérdés | Válasz |
|---|---|
| Gyűjt vagy megoszt felhasználói adatot? | Gyűjt: igen · Megoszt harmadik féllel: nem |
| Titkosítás átvitel közben | Igen (HTTPS) |
| Kérheti a törlést? | Igen (appban és weben) |
| Személyes adatok → Név | Gyűjtött; cél: az app működése, fiókkezelés; kötelező |
| Fotók | Gyűjtött; cél: az app működése; nem kötelező (kívánsághoz kép) |
| Egyéb, felhasználó által létrehozott tartalom | Gyűjtött (kívánságlista szövegek, linkek); az app működése |
| Alkalmazás-tevékenység / egyéb interakciók | Gyűjtött (sorsolás, választások); az app működése |
| Eszköz- vagy egyéb azonosítók | Gyűjtött (push feliratkozás); cél: az app működése (értesítés); nem kötelező |
| Hely, kapcsolatok, pénzügyi adatok, analitika, hirdetési azonosító | Nem |

**Áruházi adatlap**
- Rövid leírás (≤ 80 karakter): *Titkos ajándékhúzás kívánságlistákkal – családnak, barátoknak, munkahelynek.*
- Teljes leírás (javaslat):
  > Szervezd meg idén egyszerűen az ajándékhúzást! Hozz létre egy eseményt, vedd fel a résztvevőket, és küldd el
  > mindenkinek a saját meghívó linkjét. Mindenki megírja a kívánságlistáját (linkkel, megjegyzéssel, képpel), a
  > sorsolás után pedig csak azt látja, akit ő húzott – egy kis animációval és konfettivel.
  >
  > • Csoportok: párok, családok tagjai nem húzhatják egymást
  > • Közös listák (pl. egy kisbaba kívánságai), amiről mindenki néhány dolgot választhat, ütközés nélkül
  > • „Beszereztem” pipák, értesítés, ha akit ajándékozol, új kívánságot ír
  > • Ajándékkeret, dátum és üzenet a szervezőtől, többféle megjelenés
  > • Nem kell e-mail cím vagy regisztráció: név és PIN-kód elég. Nincs reklám.
- Grafika: ikon 512×512 PNG, kiemelt grafika 1024×500, legalább 2 telefonos képernyőkép (pl. a `#demo` és `#demo-utana` oldalról)

**Technikai követelmények (2026)**
- `targetSdk 36` (Android 16) – új appoknál és frissítéseknél 2026. augusztus 31-től kötelező; a projekt már ezt célozza.
- AAB formátum, Play App Signing.
- Android 13+: értesítési engedély (`POST_NOTIFICATIONS`) – a manifestben benne van, a TWA a Chrome-on keresztül kéri.

## 7. Kiadás menete

1. Belső teszt (azonnal, max. 100 tesztelő) → telepítés a Play Store-ból, push és meghívó link kipróbálása.
2. Zárt teszt ≥ 12 tesztelővel, 14 napig (magánszemélyes fióknál kötelező) – a családi húzás résztvevői ideálisak erre.
3. Gyártási hozzáférés kérése → éles kiadás.
