// Az üzemeltető beállításai – telepítéskor egyszer kell kitölteni, minden más az appban állítható.
// A "publishable" (anon) kulcs nyilvános lehet, a táblákhoz nem ad hozzáférést.
// A service_role / secret kulcsot SOHA ne írd ide.
window.HUZAS_CONFIG = {
  url: '',                 // pl. 'https://abcdefgh.supabase.co'
  key: '',                 // a projekt publishable kulcsa (sb_publishable_…)
  appName: 'Ajándékhúzó',  // az app neve a felületen
  operator: '',            // az üzemeltető (adatkezelő) neve, pl. 'Minta Kft.' – az adatvédelmi oldalon jelenik meg
  contact: '',             // az üzemeltető e-mail címe – az adatvédelmi és a fióktörlési oldalon jelenik meg
  updated: '2026. november 30.'  // a jogi oldalak hatályba lépésének napja
};
