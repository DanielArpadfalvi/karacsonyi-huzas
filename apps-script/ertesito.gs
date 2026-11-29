// Karácsonyi húzás – e-mail értesítő (Google Apps Script).
// 1. script.google.com → Új projekt, illeszd be ezt, írd át a címet, mentsd.
// 2. Telepítés → Új telepítés → Webalkalmazás; Végrehajtás: én; Hozzáférés: bárki.
// 3. A kapott …/exec címet írd be az app Admin fülén az „E-mail értesítő” részbe.
// A cím titkos: aki ismeri, tud vele e-mailt küldetni neked.

var CIMZETT = 'IDE_IRD_A_CIMEDET';
var OLDAL = 'https://danielarpadfalvi.github.io/karacsonyi-huzas/';

function doPost(e) {
  var adat = JSON.parse(e.postData.contents);
  var nev = String(adat.name || 'Valaki').slice(0, 40);

  var targy = adat.test ? 'Karácsonyi húzás: teszt e-mail' : 'Karácsonyi húzás: ' + nev + ' elfelejtette a PIN-kódját';
  var szoveg = adat.test
    ? 'Az értesítő működik.'
    : nev + ' PIN-törlést kért.\n\nNyisd meg a saját linkeden az oldalt, és az Admin fülön hagyd jóvá vagy utasítsd el:\n' + OLDAL;
  if (!adat.test && adat.isAdmin) {
    szoveg += '\n\nAdmin kérte: ha nincs másik admin, a Supabase SQL szerkesztőjében töröld a PIN-t:\n'
      + "update karacsony.people set pin_hash = null, reset_requested_at = null where name = '" + nev.replace(/'/g, "''") + "';";
  }

  MailApp.sendEmail(CIMZETT, targy, szoveg);
  return ContentService.createTextOutput('ok');
}

// Ezt egyszer futtasd le a szerkesztőből, hogy engedélyezd az e-mail küldést.
function engedelyezes() {
  MailApp.sendEmail(CIMZETT, 'Karácsonyi húzás: engedélyezve', 'Az értesítő be van állítva.');
}
