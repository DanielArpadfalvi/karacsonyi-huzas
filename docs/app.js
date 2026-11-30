'use strict';

const cfg = window.HUZAS_CONFIG || {};
const APP_NAME = cfg.appName || 'Ajándékhúzó';
const app = document.getElementById('app');
const tabsEl = document.getElementById('tabs');
const userEl = document.getElementById('user');
const titleEl = document.getElementById('title');
const noticeEl = document.getElementById('notice');
const toastEl = document.getElementById('toast');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const stored = name => ({
  get() { return localStorage.getItem(name) || ''; },
  set(v) { v ? localStorage.setItem(name, v) : localStorage.removeItem(name); }
});
const keyStore = stored('huzas_key');     // ki vagyok (meghívó link kulcsa vagy "id:N")
const tokenStore = stored('huzas_token'); // belépés
const codeStore = stored('huzas_code');   // melyik eseményhez csatlakoztam
const store = {
  get key() { return keyStore.get(); }, set key(v) { keyStore.set(v); },
  get token() { return tokenStore.get(); }, set token(v) { tokenStore.set(v); },
  get code() { return codeStore.get(); }, set code(v) { codeStore.set(v); }
};

const THEMES = {
  karacsony: { icon: '🎄', label: 'Karácsony (hó, égősor)' },
  altalanos: { icon: '🎁', label: 'Általános' },
  szulinap: { icon: '🎂', label: 'Születésnap, ünnepség' }
};

let state = null;
let tab = 'draw';
let busy = false;
let revealing = false; // fut vagy még látszik a húzás animációja
const openPeople = new Set(); // az adminban lenyitott személyek
const freshWishes = new Set(); // e látogatás alatt érkezett tételek („ÚJ” címke)

// ---------- segédek ----------

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return el;
}

function avatar(name, extra = '') {
  const hue = [...name].reduce((n, c) => n + c.codePointAt(0) * 37, 0) % 360;
  return h('span', { class: `avatar ${extra}`, style: `--hue:${hue}`, 'aria-hidden': 'true' }, [...name][0].toUpperCase());
}

function empty(icon, text) {
  return h('div', { class: 'empty' }, h('span', { 'aria-hidden': 'true' }, icon), h('p', null, text));
}

function cardHead(icon, title, subtitle) {
  return h('div', { class: 'card-head' },
    h('span', { class: 'card-icon', 'aria-hidden': 'true' }, icon),
    h('div', null, h('h2', null, title), subtitle && h('p', { class: 'muted' }, subtitle)));
}

let toastTimer;
function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 4000);
}

// Téma és cím: a belépés előtt az esemény adataiból, utána az állapotból.
function applyTheme(theme, title) {
  const t = THEMES[theme] ? theme : 'altalanos';
  document.body.dataset.theme = t;
  titleEl.textContent = `${THEMES[t].icon} ${title || APP_NAME}`;
  document.title = title ? `${title} – ${APP_NAME}` : APP_NAME;
  snow(t === 'karacsony');
}

async function rpc(fn, args) {
  const headers = { 'Content-Type': 'application/json', apikey: cfg.key };
  // a régi típusú anon kulcs JWT, azt az Authorization fejlécben is küldeni kell
  if (cfg.key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + cfg.key;
  let res;
  try {
    res = await fetch(`${cfg.url}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
  } catch {
    throw new Error('Nem sikerült elérni a szervert. Van internet?');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.message) || 'Hiba történt, próbáld újra.');
  if (data && data.error) throw new Error(data.error);
  return data;
}

// Bejelentkezett művelet: a válasz mindig a friss állapot.
async function act(fn, args = {}) {
  if (busy) return false;
  busy = true;
  try {
    state = await rpc(fn, { p_token: store.token, ...args });
    render();
    return true;
  } catch (e) {
    if (e.message === 'SESSION') {
      store.token = '';
      showLogin();
    } else {
      toast(e.message);
      await refresh();
    }
    return false;
  } finally {
    busy = false;
  }
}

async function refresh() {
  if (!store.token) return;
  try {
    state = await rpc('huzas_state', { p_token: store.token });
    render();
    updatePush();
  } catch (e) {
    if (e.message === 'SESSION') { store.token = ''; showLogin(); }
    else toast(e.message);
  }
}

// ---------- belépés előtti oldalak ----------

function screen(...children) {
  state = null;
  freshWishes.clear();
  imageCache.clear();
  tabsEl.hidden = true;
  noticeEl.hidden = true;
  userEl.replaceChildren();
  app.replaceChildren(h('section', { class: 'card narrow' }, ...children), legalLinks());
}

function hero(icon, title, text) {
  return h('div', { class: 'hero' },
    h('span', { class: 'hero-icon', 'aria-hidden': 'true' }, icon),
    h('h2', null, title),
    text && h('p', { class: 'muted' }, text));
}

function legalLinks() {
  return h('p', { class: 'legal' },
    h('a', { href: 'adatvedelem.html' }, 'Adatvédelem'), ' · ',
    h('a', { href: 'feltetelek.html' }, 'Felhasználási feltételek'), ' · ',
    h('a', { href: 'fiok-torlese.html' }, 'Fiók törlése'));
}

function pinInput(autocomplete = 'off') {
  return h('input', { class: 'pin', type: 'password', inputMode: 'numeric', pattern: '[0-9]{4,6}', minLength: 4, maxLength: 6, required: true, autocomplete });
}

// Nyitóoldal: új esemény vagy csatlakozás kóddal.
function showLanding(message) {
  store.key = '';
  store.code = '';
  applyTheme('altalanos');
  screen(
    hero('🎁', APP_NAME, 'Titkos ajándékhúzás családnak, baráti társaságnak, munkahelynek. Mindenki megírja a kívánságlistáját, a sorsolás után pedig csak a sajátját látja.'),
    message && h('p', { class: 'error' }, message),
    h('button', { class: 'primary wide', onclick: showCreate }, '✨ Új húzás indítása'),
    h('button', { class: 'wide', onclick: showJoin }, '🔑 Csatlakozom kóddal'),
    h('ol', { class: 'steps' },
      h('li', null, 'Létrehozod az eseményt, és felveszed a résztvevőket.'),
      h('li', null, 'Mindenkinek elküldöd a saját meghívó linkjét.'),
      h('li', null, 'Elindítod a sorsolást, mindenki húz egyet.')),
    h('button', { class: 'link', onclick: () => { location.hash = '#demo'; } }, 'Megnézem a bemutatót'));
}

function showCreate() {
  const title = h('input', { type: 'text', required: true, maxLength: 60, placeholder: 'pl. Családi karácsony 2026' });
  const name = h('input', { type: 'text', required: true, maxLength: 40, autocomplete: 'given-name', placeholder: 'ahogy a többiek ismernek' });
  const pin = pinInput('new-password');
  const pin2 = pinInput('new-password');
  const accept = h('input', { type: 'checkbox', required: true });
  let sending = false;
  screen(
    hero('✨', 'Új húzás', 'Te leszel az esemény adminja: te veszed fel a résztvevőket és indítod a sorsolást.'),
    h('form', {
      onsubmit: async e => {
        e.preventDefault();
        if (pin.value !== pin2.value) return toast('A két PIN-kód nem egyezik.');
        if (sending) return;
        sending = true;
        try {
          const r = await rpc('huzas_create_event', { p_title: title.value, p_name: name.value, p_pin: pin.value });
          store.key = r.key;
          store.code = r.code;
          store.token = r.token;
          tab = 'admin';
          await refresh();
          scrollTo(0, 0);
          toast('Elkészült! Vedd fel a résztvevőket.');
        } catch (err) {
          toast(err.message);
        } finally {
          sending = false;
        }
      }
    },
      h('label', null, 'Az esemény neve', title),
      h('label', null, 'A neved', name),
      h('label', null, 'PIN-kód (4–6 számjegy, ezzel lépsz majd be)', pin),
      h('label', null, 'PIN-kód még egyszer', pin2),
      h('label', { class: 'check' }, accept,
        h('span', null, 'Elfogadom a ', h('a', { href: 'feltetelek.html', target: '_blank' }, 'feltételeket'),
          ' és az ', h('a', { href: 'adatvedelem.html', target: '_blank' }, 'adatkezelési tájékoztatót'), '.')),
      h('button', { class: 'primary wide' }, 'Létrehozom')),
    h('button', { class: 'link', onclick: () => showLanding() }, 'Vissza'));
  title.focus();
}

function showJoin() {
  const code = h('input', { type: 'text', required: true, maxLength: 12, autocapitalize: 'characters', autocomplete: 'off', class: 'code', placeholder: 'pl. K7PM3QXA' });
  screen(
    hero('🔑', 'Csatlakozás', 'Írd be a csatlakozási kódot, amit a szervezőtől kaptál. Ha személyes meghívó linket kaptál, elég azt megnyitni.'),
    h('form', {
      onsubmit: async e => {
        e.preventDefault();
        const ok = await showNames(code.value.replace(/\s/g, ''));
        if (ok === false) code.focus();
      }
    }, h('label', null, 'Csatlakozási kód', code), h('button', { class: 'primary wide' }, 'Tovább')),
    h('button', { class: 'link', onclick: () => showLanding() }, 'Vissza'));
  code.focus();
}

// Az esemény névválasztója: aki nem a linkjéről érkezik, kiválasztja a nevét.
async function showNames(code = store.code, message) {
  if (!code) return showLanding(message);
  let ev;
  try {
    ev = await rpc('huzas_event', { p_code: code });
  } catch (e) {
    if (e.message === 'CODE') {
      if (store.code) return showLanding('Ez az esemény már nem létezik, vagy megváltozott a kódja.');
      toast('Nincs ilyen kódú esemény.');
      return false;
    }
    return screen(hero('📡', 'Nem sikerült betölteni', e.message),
      h('button', { class: 'primary wide', onclick: () => showNames(code) }, 'Újra'));
  }
  store.code = ev.code;
  applyTheme(ev.theme, ev.title);
  const other = h('button', { class: 'link', onclick: () => showLanding() }, 'Másik esemény');
  if (!ev.allowNameLogin) {
    return screen(hero('✉️', ev.title, 'Ebbe az eseménybe a személyes meghívó linkeddel tudsz belépni. Ha elveszett, kérd el újra a szervezőtől.'),
      message && h('p', { class: 'error' }, message), other);
  }
  screen(
    hero(THEMES[ev.theme]?.icon || '🎁', 'Ki vagy?', `${ev.title} – válaszd ki a neved, és lépj be a PIN-kódoddal.`),
    message && h('p', { class: 'error' }, message),
    ev.members.length
      ? h('div', { class: 'names' }, ev.members.map(m => h('button', {
          onclick: () => { store.key = `id:${m.id}`; showLogin(); }
        }, avatar(m.name), m.name)))
      : empty('📋', 'Még nincs résztvevő.'),
    other);
}

function switchPerson() {
  store.key = '';
  store.token = '';
  history.replaceState(null, '', location.pathname + location.search);
  showNames();
}

// A link vagy a választott név megmondja, ki vagy; már csak a PIN-kód kell.
async function showLogin() {
  if (!store.key) return showNames();
  let who;
  try {
    who = await rpc('huzas_whoami', { p_key: store.key });
  } catch (e) {
    if (e.message === 'LINK') {
      store.key = '';
      return showNames(store.code, 'Ez a meghívó link már nem érvényes.');
    }
    return screen(hero('📡', 'Nem sikerült betölteni', e.message),
      h('button', { class: 'primary', onclick: showLogin }, 'Újra'));
  }
  store.code = who.eventCode;
  applyTheme(who.theme, who.eventTitle);

  const back = h('button', { class: 'link', onclick: switchPerson }, 'Nem te vagy? Másik név');
  if (who.needsLink) {
    return screen(
      hero('✉️', `Szia, ${who.name}!`, 'Először a saját meghívó linkedet nyisd meg, és ott adj meg egy PIN-kódot. Ha nincs meg a link, kérd el a szervezőtől.'),
      back);
  }

  const first = !who.hasPin;
  const pin = pinInput(first ? 'new-password' : 'current-password');
  const pin2 = first ? pinInput('new-password') : null;

  const forgot = async () => {
    const question = who.isAdmin
      ? 'Admin vagy: a PIN-edet csak egy másik admin hagyhatja jóvá. Elküldöd a kérést?'
      : 'Elküldjük a szervezőnek, hogy elfelejtetted a PIN-kódod. Ha jóváhagyja, újat adhatsz meg. Kéred?';
    if (!confirm(question)) return;
    try {
      await rpc('huzas_forgot_pin', { p_key: store.key });
      toast('A kérést elküldtük.');
      showLogin();
    } catch (err) {
      toast(err.message);
    }
  };

  let sending = false;
  // Ha ismert a PIN hossza, az utolsó számjegy után magától belépünk.
  if (!first) {
    pin.addEventListener('input', () => {
      if (pin.value.length === (who.pinLength || 6) && /^[0-9]+$/.test(pin.value)) pin.form.requestSubmit();
    });
  }

  screen(
    hero('🎁', `Szia, ${who.name}!`, first
      ? `${who.eventTitle} – első belépés: találj ki egy 4–6 számjegyű PIN-kódot, és jegyezd meg. Legközelebb ezzel lépsz be.`
      : 'Add meg a PIN-kódodat.'),
    who.resetPending && h('div', { class: 'notice' },
      h('p', null, '⏳ A PIN-törlési kérésed a szervezőnél van. Ha jóváhagyta, itt új PIN-kódot adhatsz meg.'),
      h('button', { onclick: showLogin }, 'Megnézem, jóváhagyta-e')),
    h('form', {
      onsubmit: async e => {
        e.preventDefault();
        if (first && pin.value !== pin2.value) return toast('A két PIN-kód nem egyezik.');
        if (sending) return;
        sending = true;
        try {
          const { token } = await rpc('huzas_login', { p_key: store.key, p_pin: pin.value });
          store.token = token;
          tab = 'draw';
          await refresh();
        } catch (err) {
          toast(err.message);
          pin.value = '';
          if (pin2) pin2.value = '';
          pin.focus();
        } finally {
          sending = false;
        }
      }
    },
      h('label', null, first ? 'Új PIN-kód' : 'PIN-kód', pin),
      first && h('label', null, 'PIN-kód még egyszer', pin2),
      h('button', { class: 'primary wide' }, 'Belépés')),
    !first && !who.resetPending && h('button', { class: 'link', onclick: forgot }, 'Elfelejtettem a PIN-kódom'),
    back
  );
  pin.focus();
}

async function logout() {
  await disablePush(true);
  pushState = 'unknown';
  try { await rpc('huzas_logout', { p_token: store.token }); } catch { /* kilépünk akkor is */ }
  store.token = '';
  showLogin();
}

// ---------- képek ----------

const imageCache = new Map();

function loadImage(w) {
  const key = `${w.id}:${w.image}`;
  if (!imageCache.has(key)) {
    const request = rpc('huzas_image', { p_token: store.token, p_wish: w.id }).then(r => r.data);
    request.catch(() => imageCache.delete(key));
    imageCache.set(key, request);
  }
  return imageCache.get(key);
}

function showLightbox(src, title) {
  const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  const box = h('div', { class: 'lightbox', role: 'dialog', 'aria-label': title, onclick: close },
    h('img', { src, alt: title }),
    h('button', { 'aria-label': 'Bezárás' }, '✕'));
  document.addEventListener('keydown', onKey);
  document.body.append(box);
  box.querySelector('button').focus();
}

function wishImage(w) {
  const img = h('img', { alt: w.title });
  const button = h('button', {
    type: 'button', class: 'thumb', title: 'Nagyítás',
    onclick: () => img.src && showLightbox(img.src, w.title)
  }, img);
  if (w.demoImage) img.src = w.demoImage;
  else loadImage(w).then(data => { if (data) img.src = data; else button.remove(); }, () => button.remove());
  return button;
}

// A telefonos fotót a feltöltés előtt lekicsinyítjük.
async function shrinkImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    for (const [size, quality] of [[1200, 0.8], [1000, 0.7], [800, 0.6], [600, 0.55]]) {
      const scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = h('canvas', {
        width: Math.max(1, Math.round(img.naturalWidth * scale)),
        height: Math.max(1, Math.round(img.naturalHeight * scale))
      });
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; // az átlátszó részek ne legyenek feketék
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', quality);
      if (data.length <= 500000) return data;
    }
    throw new Error('too large');
  } catch {
    throw new Error('Ezt a képet nem sikerült beolvasni. Próbálj egy másikat.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

// null: a kép marad; '': törlés; egyébként az új kép
function imagePicker(wish) {
  let value = null;
  let pending = Promise.resolve();
  const preview = h('div', { class: 'preview' });
  const remove = h('button', { type: 'button', class: 'small danger', hidden: !wish?.image }, 'Kép eltávolítása');
  const input = h('input', { type: 'file', accept: 'image/*' });
  if (wish?.image) preview.append(wishImage(wish));

  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file) return;
    pending = shrinkImage(file).then(data => {
      value = data;
      preview.replaceChildren(h('img', { src: data, alt: 'A kiválasztott kép' }));
      remove.hidden = false;
    }, e => { input.value = ''; toast(e.message); });
  });
  remove.addEventListener('click', () => {
    value = wish?.image ? '' : null;
    input.value = '';
    preview.replaceChildren();
    remove.hidden = true;
  });

  return {
    element: h('div', { class: 'image-field' }, h('label', null, 'Kép (nem kötelező)', input), preview, remove),
    get: async () => { await pending; return value; }
  };
}

function wishBody(w) {
  const safeUrl = w.url && /^https?:\/\//i.test(w.url) ? w.url : null;
  return h('div', { class: 'wish-body' },
    h('strong', null, w.title),
    w.multi && h('span', { class: 'tag' }, '👥 Többen is választhatják'),
    w.note && h('p', null, w.note),
    w.image && wishImage(w),
    safeUrl && h('a', { class: 'chip', href: safeUrl, target: '_blank', rel: 'noopener noreferrer nofollow' }, 'Megnézem ↗'));
}

// Nem helyénvaló tartalom jelzése az esemény adminjainak.
function reportButton(w, demo) {
  return h('button', {
    class: 'small link-like', title: 'Nem helyénvaló tartalom jelzése a szervezőnek',
    onclick: async () => {
      const reason = prompt('Mi a gond ezzel a tétellel? A szervező (admin) kapja meg, a nevedet nem látja.');
      if (!reason || !reason.trim()) return;
      if (demo) return toast('Ez csak bemutató, a jelzés nem ment el.');
      if (await act('huzas_report', { p_wish: w.id, p_reason: reason.trim() })) toast('Köszönjük, a szervező megkapta.');
    }
  }, '⚑ Jelentés');
}

// owner: null a saját lista, egyébként egy közös lista azonosítója
function wishForm(owner, wish, onDone) {
  const title = h('input', { type: 'text', required: true, maxLength: 120, value: wish?.title || '', placeholder: 'pl. meleg zokni' });
  const url = h('input', { type: 'text', maxLength: 1000, value: wish?.url || '', placeholder: 'https://…', inputMode: 'url' });
  const note = h('textarea', { maxLength: 500, rows: 2, value: wish?.note || '', placeholder: 'méret, szín, bolt…' });
  const multi = owner !== null && h('input', { type: 'checkbox', checked: Boolean(wish?.multi) });
  const picture = state.event.allowImages ? imagePicker(wish) : null;
  let saving = false;
  return h('form', {
    class: 'wish-form',
    onsubmit: async e => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      const ok = await act('huzas_save_wish', {
        p_id: wish?.id ?? null, p_owner: owner,
        p_title: title.value, p_url: url.value, p_note: note.value,
        p_multi: owner !== null ? multi.checked : false,
        p_image: picture ? await picture.get() : null
      });
      saving = false;
      if (ok) toast('Elmentve.');
    }
  },
    !wish && h('h3', null, '＋ Új kívánság'),
    h('label', null, owner !== null ? 'Mit szeretne?' : 'Mit szeretnél?', title),
    h('label', null, 'Link (nem kötelező)', url),
    h('label', null, 'Megjegyzés (nem kötelező)', note),
    picture?.element,
    multi && h('label', { class: 'check' }, multi, 'Többen is választhatják'),
    h('div', { class: 'row' },
      h('button', { class: 'primary' }, wish ? 'Mentés' : 'Hozzáadás'),
      onDone && h('button', { type: 'button', onclick: onDone }, 'Mégsem')));
}

function editableList(wishes, owner) {
  return [
    wishes.length === 0
      ? empty('📋', 'Még üres a lista.')
      : h('ul', { class: 'items' }, wishes.map(w => {
          const li = h('li', null, wishBody(w), h('div', { class: 'row actions' },
            h('button', { class: 'small', onclick: () => li.replaceChildren(wishForm(owner, w, render)) }, 'Szerkesztés'),
            h('button', {
              class: 'small danger',
              onclick: () => confirm(`Törlöd ezt: „${w.title}”?`) && act('huzas_delete_wish', { p_id: w.id })
            }, 'Törlés')));
          return li;
        })),
    wishes.length < state.event.wishLimit
      ? wishForm(owner, null)
      : h('p', { class: 'muted' }, `Egy listán legfeljebb ${state.event.wishLimit} tétel lehet.`)
  ];
}

// ---------- húzás ----------

function giftBox(extra = '') {
  return h('div', { class: `gift ${extra}`, 'aria-hidden': 'true' },
    h('div', { class: 'gift-bow' }), h('div', { class: 'gift-lid' }), h('div', { class: 'gift-base' }));
}

function confetti() {
  if (reducedMotion) return;
  const layer = h('div', { class: 'confetti', 'aria-hidden': 'true' });
  const colors = ['#c0392b', '#e5b84b', '#1f7a56', '#ffffff', '#e86a5c'];
  for (let i = 0; i < 90; i++) {
    layer.append(h('i', {
      style: `left:${Math.random() * 100}%;background:${colors[i % colors.length]};` +
             `animation-delay:${Math.random() * 0.6}s;animation-duration:${2 + Math.random() * 1.6}s`
    }));
  }
  document.body.append(layer);
  setTimeout(() => layer.remove(), 4500);
}

const sleep = ms => new Promise(done => setTimeout(done, ms));

// A doboz rázkódik, kinyílik, a név betűnként jelenik meg, végül konfetti.
async function playDraw(card, box, getName, onDone) {
  const status = h('p', { class: 'muted', role: 'status' }, 'Keverem a neveket…');
  box.className = 'gift shaking';
  card.replaceChildren(h('h2', null, 'Vajon kit húzol?'), box, status);

  const [name] = await Promise.all([getName(), sleep(reducedMotion ? 0 : 2600)]);
  box.className = 'gift open';
  status.textContent = 'Akit húztál…';
  const title = h('div', { class: 'reveal-name', 'aria-label': name });
  card.append(title);
  await sleep(reducedMotion ? 0 : 800);
  for (const letter of name) {
    title.append(h('span', { 'aria-hidden': 'true' }, letter === ' ' ? '\u00a0' : letter));
    await sleep(reducedMotion ? 0 : 420);
  }
  title.classList.add('done');
  confetti();
  setTimeout(confetti, 600);
  card.append(h('button', { class: 'primary big', onclick: onDone }, '🎁 Mit szeretne?'));
}

async function draw(card, box) {
  if (busy) return;
  busy = true;
  revealing = true;
  try {
    await playDraw(card, box, async () => {
      state = await rpc('huzas_draw', { p_token: store.token });
      return state.target.name;
    }, render);
  } catch (e) {
    revealing = false;
    if (e.message === 'SESSION') { store.token = ''; showLogin(); }
    else { toast(e.message); await refresh(); }
  } finally {
    busy = false;
  }
}

function drawCard(ready, onDraw, missing) {
  const box = giftBox(ready ? 'ready' : '');
  const card = h('section', { class: 'card center' });
  card.append(
    h('h2', null, ready ? 'Vajon kit húzol?' : 'A te húzásod'),
    box,
    ...(ready
      ? [h('p', { class: 'muted' }, 'Csak egyszer húzhatsz, és csak te látod, kit.'),
         h('button', { class: 'primary big', onclick: () => onDraw(card, box) }, '🎲 Húzok!')]
      : [h('p', { class: 'muted' }, missing
          ? 'Ebből a sorsolásból kimaradtál. Szólj a szervezőnek, hogy indítsa újra.'
          : 'A sorsolás még nem indult el. Addig is írd meg a saját kívánságlistádat!')]));
  return card;
}

function formatDate(iso) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('hu-HU', { year: 'numeric', month: 'long', day: 'numeric' });
}

// A szervező üzenete, kerete és az ajándékozás napja.
function eventInfo(ev) {
  if (!ev.budget && !ev.giftDate && !ev.message) return null;
  return h('section', { class: 'card info' },
    h('div', { class: 'facts' },
      ev.giftDate && h('span', null, '📅 ', h('strong', null, formatDate(ev.giftDate))),
      ev.budget && h('span', null, '💰 Keret: ', h('strong', null, ev.budget))),
    ev.message && h('p', { class: 'message' }, ev.message));
}

// ---------- bemutató ----------
// …/#demo: az animáció, …/#demo-utana: a húzás utáni nézet. Kitalált adatok, a szerverhez nem nyúl.

const demoData = () => ({
  event: { title: 'Bemutató', budget: '10 000 Ft', giftDate: '2026-12-24', message: 'A csomagokat a fa alá tegyétek!' },
  target: {
    name: 'Mikulás',
    wishes: [
      { id: 101, title: 'Meleg gyapjúzokni', note: '42-es, lehetőleg piros', bought: true },
      { id: 102, title: 'Társasjáték', note: '2–4 fős, nem túl hosszú', url: 'https://example.com/tarsasjatek' },
      { id: 103, title: 'Forró csoki válogatás', isNew: true }
    ]
  },
  shared: [{
    id: 1, name: 'Baba', maxCount: 2, myCount: 0,
    wishes: [
      { id: 1, title: 'Puha rágóka', note: 'hűthető', claimed: true, mine: false },
      { id: 2, title: 'Pamut body', note: '68-as méret', claimed: false, mine: false },
      { id: 3, title: 'Zenélő forgó', url: 'https://example.com/forgo', claimed: false, mine: false },
      { id: 5, title: 'Pelenka', note: '3-as méret', multi: true, others: 2, claimed: false, mine: false }
    ]
  }]
});

function demoPage(note, ...content) {
  state = null;
  noticeEl.hidden = true;
  userEl.replaceChildren();
  applyTheme('karacsony', 'Bemutató');
  tabsEl.hidden = false;
  tabsEl.replaceChildren(...[['🎁', 'Ajándékozás'], ['📝', 'Saját listám']].map(([icon, label], i) => h('button', {
    'aria-current': i === 0 ? 'page' : null,
    onclick: () => i > 0 && toast('Ez csak bemutató, itt csak az Ajándékozás fül látható.')
  }, h('span', { 'aria-hidden': 'true' }, icon), label)));
  app.replaceChildren(h('p', { class: 'notice demo' }, note,
    h('button', { class: 'small', onclick: () => { history.replaceState(null, '', location.pathname); start(); } }, 'Vissza a kezdőlapra')),
    ...content);
}

function showDemo() {
  demoPage('Ez csak bemutató egy kitalált névvel.',
    h('div', { class: 'demo' },
      drawCard(true, (card, box) => playDraw(card, box, async () => 'Mikulás', () => showDemoResult()))));
}

function showDemoResult(data = demoData()) {
  // a „foglalás” itt csak a képernyőn történik meg
  const claim = list => (id, on) => {
    const wish = list.wishes.find(w => w.id === id);
    wish.mine = on;
    wish.claimed = on && !wish.multi;
    list.myCount = list.wishes.filter(w => w.mine).length;
    showDemoResult(data);
  };
  const bought = (id, on) => {
    data.target.wishes.find(w => w.id === id).bought = on;
    showDemoResult(data);
  };
  demoPage('Bemutató kitalált adatokkal: ezt látja valaki a húzás után. A gombok kipróbálhatók, semmi nem mentődik el.',
    eventInfo(data.event),
    h('div', { class: 'columns' }, targetView(data.target, bought, true),
      ...data.shared.map(list => sharedView(list, claim(list), true))),
    h('p', { class: 'center' }, h('button', { class: 'small', onclick: () => { history.replaceState(null, '', '#demo'); showDemo(); } }, '↻ Animáció megnézése')));
}

function targetView(target, onBought, demo = false) {
  const done = target.wishes.filter(w => w.bought).length;
  return h('section', { class: 'card' },
    h('div', { class: 'banner' },
      avatar(target.name, 'large'),
      h('div', null, h('small', null, 'Te ajándékozod'), h('h2', null, target.name))),
    target.wishes.length > 0 && h('p', { class: 'muted bought-summary' },
      done ? `Beszerezve: ${done} / ${target.wishes.length}` : 'Pipáld ki, amit már beszereztél. Ezt csak te látod.'),
    target.wishes.length
      ? h('ul', { class: 'items' }, target.wishes.map(w => {
          const isNew = w.isNew || freshWishes.has(w.id);
          return h('li', { class: [isNew && 'new', w.bought && 'bought'].filter(Boolean).join(' ') },
            isNew && h('span', { class: 'badge new' }, 'ÚJ'),
            wishBody(w),
            h('div', { class: 'row actions' },
              h('button', {
                class: w.bought ? 'small check on' : 'small check',
                'aria-pressed': String(Boolean(w.bought)),
                onclick: () => onBought(w.id, !w.bought)
              }, w.bought ? '✓ Beszereztem' : '☐ Beszereztem'),
              reportButton(w, demo)));
        }))
      : empty('🕯️', `${target.name} még nem írt fel semmit. Nézz vissza később!`));
}

function targetCard() {
  const { target, drawStarted, inDraw } = state;
  return target
    ? targetView(target, (id, on) => act('huzas_bought', { p_wish: id, p_bought: on }))
    : drawCard(drawStarted && inDraw, draw, drawStarted && !inDraw);
}

// Közös lista (pl. egy kisbaba vagy egy közös cél): bárki választhat róla, korlátozott számban.
function sharedView(list, onClaim, demo = false) {
  const full = list.myCount >= list.maxCount;
  return h('section', { class: 'card shared' },
    cardHead('🎀', `${list.name} kívánságai`, `Közös lista: róla mindenki legfeljebb ${list.maxCount} dolgot választhat.`),
    h('div', { class: 'slots' },
      Array.from({ length: list.maxCount }, (_, i) => h('span', { class: i < list.myCount ? 'slot on' : 'slot' }, i < list.myCount ? '✓' : String(i + 1))),
      h('span', { class: 'muted' }, `Választottál: ${list.myCount}/${list.maxCount}`)),
    list.wishes.length === 0
      ? empty('🧸', 'Még nincs rajta semmi.')
      : h('ul', { class: 'items' }, list.wishes.map(w => h('li', { class: w.mine ? 'mine' : w.claimed ? 'taken' : '' },
          wishBody(w),
          w.multi && w.others > 0 && h('p', { class: 'muted' },
            w.mine ? `Rajtad kívül még ${w.others} ember választotta.` : `Eddig ${w.others} ember választotta.`),
          h('div', { class: 'row actions' },
            w.mine
              ? [h('span', { class: 'badge' }, '✓ Te ajándékozod'),
                 h('button', { class: 'small', onclick: () => onClaim(w.id, false) }, 'Mégsem')]
              : w.claimed
                ? h('span', { class: 'badge grey' }, 'Már valaki választotta')
                : h('button', { class: 'small primary', disabled: full, onclick: () => onClaim(w.id, true) }, 'Ezt ajándékozom'),
            reportButton(w, demo))))));
}

function sharedCards() {
  return state.shared.map(list => sharedView(list, (id, on) => act('huzas_claim', { p_wish: id, p_claim: on })));
}

// ---------- saját lista és fiók ----------

function accountCard() {
  const oldPin = pinInput('current-password');
  const newPin = pinInput('new-password');
  return h('section', { class: 'card' },
    cardHead('👤', 'Fiókom', `Belépve: ${state.me.name} · ${state.event.title}`),
    h('details', null,
      h('summary', null, 'PIN-kód módosítása'),
      h('form', {
        onsubmit: async e => {
          e.preventDefault();
          if (await act('huzas_change_pin', { p_old: oldPin.value, p_new: newPin.value })) toast('Új PIN-kód beállítva. A többi eszközön újra be kell lépni.');
        }
      }, h('label', null, 'Jelenlegi PIN-kód', oldPin), h('label', null, 'Új PIN-kód', newPin),
        h('button', { class: 'small primary self-start' }, 'Módosítás'))),
    h('details', null,
      h('summary', null, 'Fiók törlése'),
      h('p', { class: 'muted' }, 'Törlődik a neved, a PIN-kódod, a kívánságlistád a képekkel, a választásaid és az értesítési feliratkozásaid. Ha a sorsolás már megtörtént, aki téged húzott, új nevet húz. Nem vonható vissza.'),
      h('button', {
        class: 'small danger',
        onclick: async () => {
          if (!confirm('Biztosan törlöd a fiókodat és minden adatodat ebből az eseményből? Ez nem vonható vissza.')) return;
          try {
            await disablePush(false);
            await rpc('huzas_delete_me', { p_token: store.token });
            store.token = '';
            showLanding();
            toast('A fiókodat és az adataidat töröltük.');
          } catch (err) {
            toast(err.message);
          }
        }
      }, 'Fiókom végleges törlése')));
}

function myView() {
  return [
    h('section', { class: 'card' },
      cardHead('📝', 'Saját kívánságlistám', 'Ezt az látja majd, aki téged húz.'),
      editableList(state.myWishes, null)),
    accountCard()
  ];
}

// ---------- admin ----------

const baseUrl = () => `${location.origin}${location.pathname}`;
const inviteLink = key => `${baseUrl()}#u=${key}`;
const groupLink = code => `${baseUrl()}#e=${code}`;

// A vágólap nem minden böngészőben engedélyezett, ezért van tartalék megoldás is.
async function copyText(input, details) {
  try {
    await navigator.clipboard.writeText(input.value);
    return toast('Kimásolva a vágólapra.');
  } catch { /* jön a tartalék */ }
  if (details) details.open = true;
  input.focus();
  input.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* marad a kézi másolás */ }
  toast(ok ? 'Kimásolva a vágólapra.' : 'Kijelöltem, másold ki kézzel.');
}

function readonlyField(value, label) {
  return h('input', { type: 'text', readOnly: true, value, 'aria-label': label, onfocus: e => e.target.select() });
}

function approveReset(p) {
  return confirm(`Biztosan ${p.name} kérte? Törlődik a PIN-kódja, és 3 napig a névválasztóból is adhat meg újat.`) &&
    act('huzas_admin_reset_pin', { p_id: p.id });
}

function resetRequests() {
  const waiting = pendingRequests();
  if (!waiting.length) return null;
  return h('section', { class: 'card alert' },
    cardHead('🔑', 'PIN-törlési kérések', 'Jóváhagyás előtt érdemes rákérdezni, tényleg ő kérte-e.'),
    h('ul', { class: 'items' }, waiting.map(p => h('li', null,
      h('div', { class: 'person-line' }, avatar(p.name), h('strong', null, p.name)),
      p.id === state.me.id && h('p', { class: 'muted' }, 'Ez a te kérésed; a saját PIN-edet csak egy másik admin hagyhatja jóvá.'),
      h('div', { class: 'row actions' },
        p.id !== state.me.id && h('button', { class: 'small primary', onclick: () => approveReset(p) }, 'Jóváhagyom'),
        h('button', { class: 'small', onclick: () => act('huzas_admin_reject_reset', { p_id: p.id }) }, 'Elutasítom'))))));
}

function reportsCard() {
  const { reports } = state.admin;
  if (!reports.length) return null;
  return h('section', { class: 'card alert' },
    cardHead('⚑', 'Bejelentett tételek', 'Valaki nem helyénvalónak jelölte. Törölheted a tételt, vagy elvetheted a jelzést.'),
    h('ul', { class: 'items' }, reports.map(r => h('li', null,
      r.wish ? [h('p', { class: 'muted' }, `${r.wish.owner} listájáról`), wishBody(r.wish)] : h('p', { class: 'muted' }, 'A tétel már nem létezik.'),
      h('p', null, h('strong', null, 'Indok: '), r.reason),
      h('div', { class: 'row actions' },
        r.wish && h('button', {
          class: 'small danger',
          onclick: () => confirm(`Törlöd ezt a tételt: „${r.wish.title}”?`) && act('huzas_delete_wish', { p_id: r.wish.id })
        }, 'Tétel törlése'),
        h('button', { class: 'small', onclick: () => act('huzas_admin_dismiss_report', { p_id: r.id }) }, 'Elvetem'))))));
}

function drawAdmin() {
  const { admin, drawStarted } = state;
  const players = admin.people.filter(p => !p.isShared);
  const done = players.filter(p => p.hasDrawn).length;
  const left = drawStarted ? players.filter(p => !p.inDraw) : [];
  return h('section', { class: 'card' },
    cardHead('🎲', 'Sorsolás', drawStarted
      ? `Elindult. Eddig húzott: ${done} / ${players.length}.`
      : `Előbb vegyél fel mindenkit és állítsd be a csoportokat, utána indítsd el. (${players.length} résztvevő, legalább 3 kell.)`),
    left.length > 0 && h('p', { class: 'error left' },
      `Egy törlés miatt ők most nem húznak senkit: ${left.map(p => p.name).join(', ')}. Töröld és indítsd újra a sorsolást.`),
    drawStarted
      ? [h('div', { class: 'progress' }, h('span', { style: `width:${players.length ? done / players.length * 100 : 0}%` })),
         h('button', {
           class: 'small danger',
           onclick: () => confirm('Biztosan törlöd a sorsolást? Mindenki eredménye elvész, és újra kell húzni.') &&
             act('huzas_admin_reset_draw')
         }, 'Sorsolás törlése')]
      : h('button', {
          class: 'primary',
          disabled: players.length < 3,
          onclick: () => confirm('Mindenki fel van véve? Indulhat a sorsolás?') && act('huzas_admin_start_draw')
        }, 'Sorsolás indítása'));
}

function inviteCard() {
  const { event } = state;
  const link = readonlyField(groupLink(event.code), 'Csoportlink');
  return h('section', { class: 'card' },
    cardHead('✉️', 'Meghívás', event.allowNameLogin
      ? 'Az első belépéshez mindenkinek a saját meghívó linkje kell (lent, a résztvevőknél). Utána a csatlakozási kóddal vagy a csoportlinkkel, a nevével és a PIN-kódjával lép be.'
      : 'A névválasztó ki van kapcsolva: mindenki csak a saját meghívó linkjével léphet be.'),
    h('div', { class: 'code-box' }, h('small', null, 'Csatlakozási kód'), h('strong', null, event.code)),
    event.allowNameLogin && h('label', null, 'Csoportlink (névválasztó)', link),
    h('div', { class: 'row' },
      event.allowNameLogin && h('button', { class: 'small primary', onclick: () => copyText(link) }, 'Csoportlink másolása'),
      h('button', {
        class: 'small',
        onclick: () => confirm('Új csatlakozási kódot kérsz? A régi kód és csoportlink nem fog működni (a személyes linkek és a belépések maradnak).') &&
          act('huzas_admin_new_code')
      }, 'Új kód')));
}

function personRow(p, people, started) {
  const isMe = p.id === state.me.id;
  const link = readonlyField(inviteLink(p.linkKey), `${p.name} linkje`);
  const name = h('input', { type: 'text', value: p.name, maxLength: 40, required: true });
  const partner = h('select', { disabled: started },
    h('option', { value: '' }, 'nincs'),
    people.filter(x => !x.isShared && x.id !== p.id).map(x => h('option', { value: x.id }, x.name)));
  const mates = people.filter(x => p.groupId && x.groupId === p.groupId && x.id !== p.id);
  partner.value = mates[0]?.id || '';
  const admin = h('input', { type: 'checkbox', checked: p.isAdmin, disabled: isMe });

  const details = h('details', {
    open: openPeople.has(p.id),
    ontoggle: () => details.open ? openPeople.add(p.id) : openPeople.delete(p.id)
  },
    h('summary', null, 'Részletek és szerkesztés'),
    h('label', null, 'Személyes meghívó link', link),
    h('form', {
      onsubmit: async e => {
        e.preventDefault();
        const ok = await act('huzas_admin_save_person', {
          p_id: p.id, p_name: name.value,
          p_partner: partner.value ? Number(partner.value) : null,
          p_is_admin: admin.checked
        });
        if (ok) toast('Elmentve.');
      }
    },
      h('label', null, 'Név', name),
      h('label', null, 'Egy csoportban vele (a csoport tagjai nem húzhatják egymást)', partner),
      h('label', { class: 'check' }, admin, 'Admin (mindent beállíthat)'),
      h('button', { class: 'small primary self-start' }, 'Mentés')),
    h('div', { class: 'row tools' },
      h('button', {
        class: 'small',
        onclick: async () => {
          if (!confirm(`Új linket generálsz neki: ${p.name}? A régi link nem fog működni.`)) return;
          if (await act('huzas_admin_new_link', { p_id: p.id })) {
            if (isMe) {
              store.key = state.admin.people.find(x => x.id === p.id).linkKey;
              history.replaceState(null, '', inviteLink(store.key));
            }
            toast('Elkészült az új link.');
          }
        }
      }, 'Új link'),
      !isMe && p.hasPin && h('button', {
        class: 'small',
        onclick: () => confirm(`Törlöd ${p.name} PIN-kódját? 3 napig a névválasztóból is adhat meg újat.`) &&
          act('huzas_admin_reset_pin', { p_id: p.id })
      }, 'PIN törlése'),
      !isMe && h('button', {
        class: 'small danger',
        onclick: () => confirm(started
          ? `Törlöd ${p.name} adatait? A sorsolás már megtörtént: aki őt húzta, új nevet kap (ha a csoportok engedik).`
          : `Törlöd ${p.name} nevét és kívánságait?`) && act('huzas_admin_delete_person', { p_id: p.id })
      }, 'Résztvevő törlése')));

  return h('li', null,
    h('div', { class: 'person-line' },
      avatar(p.name),
      h('div', { class: 'person-info' },
        h('strong', null, p.name, p.isAdmin && h('span', { class: 'mini' }, 'admin')),
        h('span', { class: 'muted' }, [
          p.hasPin ? 'belépett' : 'még nem lépett be',
          `${p.wishCount} kívánság`,
          started && (p.hasDrawn ? 'húzott' : 'még nem húzott'),
          mates.length && `nem húzhatja: ${mates.map(x => x.name).join(', ')}`
        ].filter(Boolean).join(' · '))),
      h('button', { class: 'small primary', onclick: () => copyText(link, details) }, 'Link másolása')),
    details);
}

function peopleCard() {
  const { admin, drawStarted } = state;
  const people = admin.people;
  const newName = h('input', { type: 'text', required: true, maxLength: 40 });
  return h('section', { class: 'card' },
    cardHead('👥', 'Résztvevők', 'Mindenkinek csak a saját linkjét küldd el (pl. üzenetben).'),
    h('ul', { class: 'items' }, people.filter(p => !p.isShared).map(p => personRow(p, people, drawStarted))),
    !drawStarted && h('form', {
      class: 'wish-form',
      onsubmit: e => {
        e.preventDefault();
        act('huzas_admin_save_person', { p_id: null, p_name: newName.value, p_partner: null, p_is_admin: false, p_shared: false });
      }
    }, h('label', null, 'Új résztvevő neve', newName), h('button', { class: 'primary self-start' }, 'Felveszem')));
}

function sharedAdmin() {
  const lists = state.shared;
  const newName = h('input', { type: 'text', required: true, maxLength: 40, placeholder: 'pl. Bence (a baba)' });
  return [
    h('section', { class: 'card' },
      cardHead('🎀', 'Közös listák', 'Olyan valaki kívánságai, aki nem vesz részt a húzásban (pl. egy kisbaba). Mindenki látja, és listánként néhány dolgot választhat róla. A listát az adminok írják.'),
      lists.length < 5 && h('form', {
        class: 'wish-form',
        onsubmit: e => {
          e.preventDefault();
          act('huzas_admin_save_person', { p_id: null, p_name: newName.value, p_partner: null, p_is_admin: false, p_shared: true });
        }
      }, h('label', null, 'Új közös lista – kinek a kívánságai?', newName), h('button', { class: 'primary self-start' }, 'Létrehozom'))),
    ...lists.map(list => {
      const name = h('input', { type: 'text', required: true, maxLength: 40, value: list.name });
      return h('section', { class: 'card shared' },
        cardHead('🎀', `${list.name} listájának szerkesztése`),
        h('details', null,
          h('summary', null, 'Átnevezés vagy törlés'),
          h('form', {
            onsubmit: e => {
              e.preventDefault();
              act('huzas_admin_save_person', { p_id: list.id, p_name: name.value, p_partner: null, p_is_admin: false });
            }
          }, h('label', null, 'Név', name), h('button', { class: 'small self-start' }, 'Átnevezés')),
          h('div', { class: 'row tools' }, h('button', {
            class: 'small danger',
            onclick: () => confirm(`Törlöd ${list.name} közös listáját a tételekkel és a választásokkal együtt?`) &&
              act('huzas_admin_delete_person', { p_id: list.id })
          }, 'Lista törlése'))),
        editableList(list.wishes, list.id));
    })
  ];
}

function settingsCard() {
  const ev = state.event;
  const title = h('input', { type: 'text', required: true, maxLength: 60, value: ev.title });
  const theme = h('select', null, Object.entries(THEMES).map(([id, t]) => h('option', { value: id }, `${t.icon} ${t.label}`)));
  theme.value = ev.theme;
  const giftDate = h('input', { type: 'date', value: ev.giftDate || '' });
  const budget = h('input', { type: 'text', maxLength: 60, value: ev.budget || '', placeholder: 'pl. 10 000 Ft' });
  const message = h('textarea', { maxLength: 500, rows: 3, value: ev.message || '', placeholder: 'pl. Az ajándékokat a fa alá tegyétek!' });
  const claimLimit = h('input', { type: 'number', min: 1, max: 10, required: true, value: ev.claimLimit });
  const wishLimit = h('input', { type: 'number', min: 1, max: 100, required: true, value: ev.wishLimit });
  const allowImages = h('input', { type: 'checkbox', checked: ev.allowImages });
  const allowNameLogin = h('input', { type: 'checkbox', checked: ev.allowNameLogin });
  return h('section', { class: 'card' },
    cardHead('⚙️', 'Beállítások', 'Az esemény minden beállítása. Bármikor módosíthatod.'),
    h('form', {
      onsubmit: async e => {
        e.preventDefault();
        const ok = await act('huzas_admin_settings', { p_settings: {
          title: title.value, theme: theme.value, giftDate: giftDate.value, budget: budget.value,
          message: message.value, claimLimit: Number(claimLimit.value), wishLimit: Number(wishLimit.value),
          allowImages: allowImages.checked, allowNameLogin: allowNameLogin.checked
        } });
        if (ok) toast('Beállítások elmentve.');
      }
    },
      h('label', null, 'Az esemény neve', title),
      h('label', null, 'Megjelenés', theme),
      h('div', { class: 'two' },
        h('label', null, 'Az ajándékozás napja', giftDate),
        h('label', null, 'Ajándékkeret', budget)),
      h('label', null, 'Üzenet a résztvevőknek (az Ajándékozás fülön látszik)', message),
      h('div', { class: 'two' },
        h('label', null, 'Közös listáról ennyit választhat egy ember', claimLimit),
        h('label', null, 'Legfeljebb ennyi tétel egy listán', wishLimit)),
      h('label', { class: 'check' }, allowImages, 'Képek feltöltése a kívánságokhoz'),
      h('label', { class: 'check' }, allowNameLogin, 'Belépés névválasztóval (csatlakozási kód + név + PIN)'),
      h('button', { class: 'primary self-start' }, 'Mentés')));
}

function dangerCard() {
  return h('section', { class: 'card danger-zone' },
    cardHead('🗑️', 'Az esemény törlése', 'Minden résztvevő, kívánság, kép és a sorsolás véglegesen törlődik. Nem vonható vissza.'),
    h('button', {
      class: 'small danger',
      onclick: async () => {
        const typed = prompt(`A megerősítéshez írd be az esemény nevét:\n${state.event.title}`);
        if (typed === null) return;
        try {
          await disablePush(false);
          await rpc('huzas_admin_delete_event', { p_token: store.token, p_title: typed });
          store.token = '';
          showLanding();
          toast('Az eseményt és minden adatát töröltük.');
        } catch (err) {
          toast(err.message);
        }
      }
    }, 'Esemény végleges törlése'));
}

function adminView() {
  return [
    resetRequests(),
    reportsCard(),
    drawAdmin(),
    inviteCard(),
    peopleCard(),
    sharedAdmin(),
    settingsCard(),
    dangerCard()
  ];
}

const pendingRequests = () => state?.admin?.people.filter(p => p.resetRequested) || [];
const pendingReports = () => state?.admin?.reports || [];

function goTab(id) {
  tab = id;
  render();
  if (id === 'admin') scrollTo(0, 0);
}

function logoutIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor',
    'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9');
  svg.append(path);
  return svg;
}

// Fejléc, fülek és értesítések (a lap tartalmát nem írja újra).
function renderChrome() {
  applyTheme(state.event.theme, state.event.title);
  userEl.replaceChildren(
    h('span', { class: 'who' }, avatar(state.me.name), h('span', { class: 'who-name' }, state.me.name)),
    h('button', { class: 'logout', onclick: logout, title: 'Kilépés', 'aria-label': 'Kilépés' },
      logoutIcon(), h('span', { class: 'logout-text' }, 'Kilépés')));

  const waiting = pendingRequests();
  const reports = pendingReports();
  const adminAlerts = waiting.length + reports.length;
  const tabs = [['draw', '🎁', 'Ajándékozás'], ['mine', '📝', 'Saját listám']];
  if (state.admin) tabs.push(['admin', '⚙️', 'Admin']);
  tabsEl.hidden = false;
  tabsEl.replaceChildren(...tabs.map(([id, icon, label]) => h('button', {
    'aria-current': tab === id ? 'page' : null,
    onclick: () => { goTab(id); refresh(); }
  },
    h('span', { 'aria-hidden': 'true' }, icon), label,
    id === 'admin' && adminAlerts > 0 && h('span', { class: 'count', title: 'Teendő' }, String(adminAlerts)),
    id === 'draw' && newWishes().length > 0 && h('span', { class: 'count', title: 'Új kívánság' }, String(newWishes().length)))));

  const lines = [];
  // a nevet szándékosan nem írjuk ki: valaki ráláthat a képernyőre
  if (newWishes().length && tab !== 'draw') lines.push(['🎁 Akit ajándékozol, új kívánságot vett fel.', 'draw']);
  if (tab !== 'admin') {
    if (waiting.length) lines.push([`🔔 ${waiting.map(p => p.name).join(', ')} elfelejtette a PIN-kódját.`, 'admin']);
    if (reports.length) lines.push(['⚑ Egy tételt bejelentettek, nézd meg.', 'admin']);
  }
  noticeEl.hidden = lines.length === 0;
  noticeEl.replaceChildren(...lines.map(([text, target]) => h('div', { class: 'row' },
    h('span', null, text),
    h('button', { class: 'small primary', onclick: () => goTab(target) }, 'Megnézem'))));
}

const newWishes = () => state?.target?.wishes.filter(w => w.isNew) || [];

// Ha a lista a képernyőn van, a szerveren látottnak jelöljük (a címke még megmarad).
async function markSeen() {
  const fresh = newWishes();
  if (!fresh.length || tab !== 'draw' || document.hidden) return;
  fresh.forEach(w => freshWishes.add(w.id));
  const token = store.token;
  try {
    const next = await rpc('huzas_seen', { p_token: token, p_wish: Math.max(...fresh.map(w => w.id)) });
    if (state && !busy && token === store.token) {
      state = next;
      renderChrome();
    }
  } catch { /* legközelebb újra megpróbáljuk */ }
}

function render() {
  if (!state) return;
  revealing = false;
  if (tab === 'admin' && !state.admin) tab = 'draw';
  renderChrome();

  const view = tab === 'mine' ? myView()
    : tab === 'admin' ? adminView()
    : [eventInfo(state.event), h('div', { class: 'columns' }, targetCard(), ...sharedCards()), pushCard()];
  app.replaceChildren(...[view].flat(2).filter(Boolean), legalLinks());
  markSeen();
}

const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')
  || [...document.querySelectorAll('input[type=file]')].some(input => input.files.length);

// A nyitott oldalon magától megjelenik az új kívánság és (az adminnak) az új kérés vagy bejelentés.
async function checkUpdates() {
  if (!state || busy || revealing || document.hidden) return;
  const token = store.token;
  let next;
  try {
    next = await rpc('huzas_state', { p_token: token });
  } catch {
    return; // a háttérben futó ellenőrzés nem zavar hibaüzenettel
  }
  if (!state || busy || revealing || token !== store.token) return;

  const ids = list => list.map(x => x.id).join();
  const requestsBefore = pendingRequests();
  const reportsBefore = ids(pendingReports());
  const newsBefore = newWishes().map(w => w.id);
  const listsBefore = JSON.stringify([state.target, state.shared, state.event]);
  state = next;

  const freshRequests = pendingRequests().filter(p => !requestsBefore.some(x => x.id === p.id));
  const freshWish = newWishes().some(w => !newsBefore.includes(w.id));
  const reportsChanged = reportsBefore !== ids(pendingReports());
  if (freshRequests.length) toast(`🔔 Új PIN-kérés: ${freshRequests.map(p => p.name).join(', ')}`);
  else if (reportsChanged && pendingReports().length) toast('⚑ Új bejelentés érkezett.');
  else if (freshWish) toast('🎁 Új kívánság érkezett!');

  const changed = (tab === 'draw' && listsBefore !== JSON.stringify([state.target, state.shared, state.event]))
    || (tab === 'admin' && (ids(requestsBefore) !== ids(pendingRequests()) || reportsChanged));
  if (changed && !typing()) render();
  else renderChrome();
}

// ---------- indulás ----------

let snowLayer = null;
function snow(on) {
  if (!on || reducedMotion) {
    snowLayer?.remove();
    snowLayer = null;
    return;
  }
  if (snowLayer) return;
  snowLayer = h('div', { class: 'snow', 'aria-hidden': 'true' });
  for (let i = 0; i < 28; i++) {
    const size = 3 + Math.random() * 5;
    snowLayer.append(h('i', {
      style: `left:${Math.random() * 100}%;width:${size}px;height:${size}px;` +
             `animation-duration:${10 + Math.random() * 14}s;animation-delay:${-Math.random() * 24}s`
    }));
  }
  document.body.append(snowLayer);
}

function start() {
  if (!cfg.url || !cfg.key) {
    return screen(h('h2', null, 'Még nincs beállítva'),
      h('p', null, 'Írd be a Supabase projekt címét és publishable kulcsát a config.js fájlba.'));
  }
  if (location.hash === '#demo') return showDemo();
  if (location.hash === '#demo-utana') return showDemoResult();
  // Személyes meghívó link: #u=... (a címsorban marad, így könyvjelzőzhető)
  const invite = location.hash.match(/^#u=([0-9a-f]+)$/);
  if (invite && invite[1] !== store.key) {
    // új vagy másik ember linkje ugyanazon az eszközön: az előző belépés megszűnik
    store.key = invite[1];
    store.token = '';
  }
  // Csoportlink: #e=KÓD → az esemény névválasztója
  const group = location.hash.match(/^#e=([A-Za-z0-9]+)$/);
  if (group) {
    history.replaceState(null, '', location.pathname + location.search);
    if (group[1].toUpperCase() !== store.code) {
      store.key = '';
      store.token = '';
    }
    if (!store.token) return showNames(group[1]);
  }
  state = null;
  if (store.token) refresh().then(() => { if (!state && store.token) showRetry(); });
  else if (store.key) showLogin();
  else if (store.code) showNames();
  else showLanding();
}

function showRetry() {
  screen(hero('📡', 'Nem sikerült betölteni'),
    h('button', { class: 'primary wide', onclick: start }, 'Újra'));
}

// ha valaki visszatér az oldalra, frissítünk (gépelés közben nem)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state && tab !== 'mine' && !revealing && !typing()) refresh();
});
setInterval(checkUpdates, 30000);

// ha egy linket egy már nyitott oldalon nyitnak meg
window.addEventListener('hashchange', () => { if (/^#(u=|e=|demo$|demo-utana$)/.test(location.hash)) start(); });

start();
