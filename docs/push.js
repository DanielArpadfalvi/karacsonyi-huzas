'use strict';
// Telepítés a kezdőképernyőre és push értesítések. Az app.js segédfüggvényeit használja.

const PUSH_OWNER = 'huzas_push_owner'; // melyik ember kérte ezen az eszközön
let pushState = 'unknown'; // unsupported | ios-install | denied | off | on
let installPrompt = null;
let pushBusy = false;

const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyBytes(base64url) {
  const text = atob(base64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((base64url.length + 3) % 4));
  return Uint8Array.from(text, c => c.charCodeAt(0));
}

async function currentSubscription() {
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

function saveSubscription(sub) {
  const { endpoint, keys } = sub.toJSON();
  return rpc('huzas_push_subscribe', { p_token: store.token, p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth });
}

// Belépés után megnézi, hol tartunk, és ha kell, újra beküldi a feliratkozást.
async function updatePush() {
  if (!state) return;
  const before = pushState;
  try {
    if (isIos && !isInstalled()) pushState = 'ios-install';
    else if (!pushSupported()) pushState = 'unsupported';
    else if (Notification.permission === 'denied') pushState = 'denied';
    else {
      const sub = Notification.permission === 'granted' && await currentSubscription();
      const mine = localStorage.getItem(PUSH_OWNER) === String(state.me.id);
      if (sub && mine) await saveSubscription(sub);
      pushState = sub && mine ? 'on' : 'off';
    }
  } catch {
    pushState = 'off';
  }
  if (before !== pushState && state && tab === 'draw' && !revealing && !typing()) render();
}

async function enablePush() {
  if (pushBusy) return;
  pushBusy = true;
  try {
    // az engedélykérésnek közvetlenül a kattintásból kell indulnia (iPhone)
    if (await Notification.requestPermission() !== 'granted') {
      toast('Az értesítés nincs engedélyezve.');
      return;
    }
    const { key } = await rpc('huzas_push_key', {});
    if (!key) throw new Error('Az értesítés még nincs beállítva a szerveren.');
    const registration = await navigator.serviceWorker.ready;
    const sub = await registration.pushManager.getSubscription()
      || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    await saveSubscription(sub);
    localStorage.setItem(PUSH_OWNER, String(state.me.id));
    toast('Értesítések bekapcsolva.');
  } catch (e) {
    toast(e.message || 'Nem sikerült bekapcsolni.');
  } finally {
    pushBusy = false;
    await updatePush();
  }
}

// keepChoice: kilépéskor megjegyezzük, hogy ennek az embernek ezen az eszközön kell majd
async function disablePush(keepChoice) {
  try {
    if (!pushSupported()) return;
    const sub = Notification.permission === 'granted' && await currentSubscription();
    if (sub) await rpc('huzas_push_unsubscribe', { p_token: store.token, p_endpoint: sub.endpoint });
    if (!keepChoice) {
      localStorage.removeItem(PUSH_OWNER);
      if (sub) await sub.unsubscribe();
    }
  } catch (e) {
    if (!keepChoice) toast(e.message);
  }
}

async function testPush() {
  try {
    await rpc('huzas_push_test', { p_token: store.token });
    toast('Elküldtem, pár másodpercen belül meg kell érkeznie.');
  } catch (e) {
    toast(e.message);
  }
}

async function installApp() {
  const prompt = installPrompt;
  if (!prompt) return;
  installPrompt = null;
  prompt.prompt();
  await prompt.userChoice;
  if (state) render();
}

function pushCard() {
  const install = installPrompt && !isInstalled()
    && h('button', { class: 'small', onclick: installApp }, '📲 Telepítés a kezdőképernyőre');
  const card = (title, text, ...buttons) => h('section', { class: 'card push' },
    cardHead('🔔', title, text),
    h('div', { class: 'row' }, ...buttons));

  switch (pushState) {
    case 'on':
      return card('Értesítések bekapcsolva', 'Szólunk, ha akit ajándékozol, új kívánságot vesz fel (adminként: ha teendőd van).',
        h('button', { class: 'small', onclick: testPush }, 'Teszt értesítés'),
        h('button', { class: 'small', onclick: async () => { await disablePush(false); await updatePush(); } }, 'Kikapcsolás'),
        install);
    case 'off':
      return card('Kérsz értesítést?', 'Szólunk a telefonodon, ha akit ajándékozol, új kívánságot vesz fel.',
        h('button', { class: 'small primary', onclick: enablePush }, 'Értesítések bekapcsolása'),
        install);
    case 'ios-install':
      return card('Tedd ki a telefonodra',
        'Safariban: Megosztás gomb → „Főképernyőhöz adás”. Utána az ikonról nyisd meg, lépj be, és itt bekapcsolhatod az értesítést.');
    case 'denied':
      return card('Az értesítés le van tiltva', 'A böngésző vagy a telefon beállításaiban engedélyezheted ennek az oldalnak.', install);
    default:
      return install ? card('Tedd ki a telefonodra', 'Saját ikonnal, egy koppintással nyílik.', install) : null;
  }
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  if (state && tab === 'draw' && !revealing && !typing()) render();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
