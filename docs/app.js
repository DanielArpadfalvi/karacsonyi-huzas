'use strict';

const cfg = window.KARI_CONFIG || {};
const app = document.getElementById('app');
const tabsEl = document.getElementById('tabs');
const userEl = document.getElementById('user');
const noticeEl = document.getElementById('notice');
const toastEl = document.getElementById('toast');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const store = {
  get key() { return localStorage.getItem('kari_key') || ''; },
  set key(v) { v ? localStorage.setItem('kari_key', v) : localStorage.removeItem('kari_key'); },
  get token() { return localStorage.getItem('kari_token') || ''; },
  set token(v) { v ? localStorage.setItem('kari_token', v) : localStorage.removeItem('kari_token'); }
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
    state = await rpc('kari_state', { p_token: store.token });
    render();
    updatePush();
  } catch (e) {
    if (e.message === 'SESSION') { store.token = ''; showLogin(); }
    else toast(e.message);
  }
}

// ---------- belépés ----------

function screen(...children) {
  state = null;
  freshWishes.clear();
  imageCache.clear();
  tabsEl.hidden = true;
  noticeEl.hidden = true;
  userEl.replaceChildren();
  app.replaceChildren(h('section', { class: 'card narrow' }, ...children));
}

function hero(icon, title, text) {
  return h('div', { class: 'hero' },
    h('span', { class: 'hero-icon', 'aria-hidden': 'true' }, icon),
    h('h2', null, title),
    text && h('p', { class: 'muted' }, text));
}

// Főoldal: aki nem a linkjéről érkezik, kiválasztja a nevét.
async function showNames(message) {
  let members;
  try {
    ({ members } = await rpc('kari_names', {}));
  } catch (e) {
    return screen(hero('🌨️', 'Nem sikerült betölteni', e.message),
      h('button', { class: 'primary wide', onclick: () => showNames() }, 'Újra'));
  }
  screen(
    hero('🎄', 'Ki vagy?', 'Válaszd ki a neved, és lépj be a PIN-kódoddal.'),
    message && h('p', { class: 'error' }, message),
    h('div', { class: 'names' }, members.map(m => h('button', {
      onclick: () => { store.key = `id:${m.id}`; showLogin(); }
    }, avatar(m.name), m.name))));
}

function switchPerson() {
  store.key = '';
  history.replaceState(null, '', location.pathname + location.search);
  showNames();
}

// A link vagy a választott név megmondja, ki vagy; már csak a PIN-kód kell.
async function showLogin() {
  if (!store.key) return showNames();
  let who;
  try {
    who = await rpc('kari_whoami', { p_key: store.key });
  } catch (e) {
    if (e.message === 'LINK') {
      store.key = '';
      return showNames('Ez a meghívó link már nem érvényes.');
    }
    return screen(hero('🌨️', 'Nem sikerült betölteni', e.message),
      h('button', { class: 'primary', onclick: showLogin }, 'Újra'));
  }

  const back = h('button', { class: 'link', onclick: switchPerson }, 'Nem te vagy? Másik név');
  if (who.needsLink) {
    return screen(
      hero('✉️', `Szia, ${who.name}!`, 'Először a saját meghívó linkedet nyisd meg, és ott adj meg egy PIN-kódot. Ha nincs meg a link, kérd el az admintól.'),
      back);
  }

  const first = !who.hasPin;
  const pinInput = () => h('input', { class: 'pin', type: 'password', inputMode: 'numeric', pattern: '[0-9]{4,6}', maxLength: 6, required: true, autocomplete: 'off' });
  const pin = pinInput();
  const pin2 = first ? pinInput() : null;

  const forgot = async () => {
    const question = who.isAdmin
      ? 'Admin vagy: a PIN-edet csak egy másik admin hagyhatja jóvá (vagy az adatbázisban törölhető). Elküldöd a kérést?'
      : 'Elküldjük az adminnak, hogy elfelejtetted a PIN-kódod. Ha jóváhagyja, újat adhatsz meg. Kéred?';
    if (!confirm(question)) return;
    try {
      await rpc('kari_forgot_pin', { p_key: store.key });
      toast('A kérést elküldtük az adminnak.');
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
      ? 'Első belépés: találj ki egy 4–6 számjegyű PIN-kódot, és jegyezd meg. Legközelebb ezzel lépsz be.'
      : 'Add meg a PIN-kódodat.'),
    who.resetPending && h('div', { class: 'notice' },
      h('p', null, '⏳ A PIN-törlési kérésed az adminnál van. Ha jóváhagyta, itt új PIN-kódot adhatsz meg.'),
      h('button', { onclick: showLogin }, 'Megnézem, jóváhagyta-e')),
    h('form', {
      onsubmit: async e => {
        e.preventDefault();
        if (first && pin.value !== pin2.value) return toast('A két PIN-kód nem egyezik.');
        if (sending) return;
        sending = true;
        try {
          const { token } = await rpc('kari_login', { p_key: store.key, p_pin: pin.value });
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
  try { await rpc('kari_logout', { p_token: store.token }); } catch { /* kilépünk akkor is */ }
  store.token = '';
  showLogin();
}

// ---------- kívánságok ----------

// ---------- képek ----------

const imageCache = new Map();

function loadImage(w) {
  const key = `${w.id}:${w.image}`;
  if (!imageCache.has(key)) {
    const request = rpc('kari_image', { p_token: store.token, p_wish: w.id }).then(r => r.data);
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
  loadImage(w).then(data => { if (data) img.src = data; else button.remove(); }, () => button.remove());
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
    safeUrl && h('a', { class: 'chip', href: safeUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Megnézem ↗'));
}

function wishForm(forBaby, wish, onDone) {
  const title = h('input', { type: 'text', required: true, maxLength: 120, value: wish?.title || '', placeholder: 'pl. meleg zokni' });
  const url = h('input', { type: 'text', maxLength: 1000, value: wish?.url || '', placeholder: 'https://…', inputMode: 'url' });
  const note = h('textarea', { maxLength: 500, rows: 2, value: wish?.note || '', placeholder: 'méret, szín, bolt…' });
  const multi = forBaby && h('input', { type: 'checkbox', checked: Boolean(wish?.multi) });
  const picture = imagePicker(wish);
  let saving = false;
  return h('form', {
    class: 'wish-form',
    onsubmit: async e => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      const ok = await act('kari_save_wish', {
        p_id: wish?.id ?? null, p_for_baby: forBaby,
        p_title: title.value, p_url: url.value, p_note: note.value,
        p_multi: forBaby ? multi.checked : false,
        p_image: await picture.get()
      });
      saving = false;
      if (ok) toast('Elmentve.');
    }
  },
    !wish && h('h3', null, '＋ Új kívánság'),
    h('label', null, forBaby ? 'Mit szeretne?' : 'Mit szeretnél?', title),
    h('label', null, 'Link (nem kötelező)', url),
    h('label', null, 'Megjegyzés (nem kötelező)', note),
    picture.element,
    multi && h('label', { class: 'check' }, multi, 'Többen is választhatják'),
    h('div', { class: 'row' },
      h('button', { class: 'primary' }, wish ? 'Mentés' : 'Hozzáadás'),
      onDone && h('button', { type: 'button', onclick: onDone }, 'Mégsem')));
}

function editableList(wishes, forBaby) {
  return [
    wishes.length === 0
      ? empty('📋', 'Még üres a lista.')
      : h('ul', { class: 'items' }, wishes.map(w => {
          const li = h('li', null, wishBody(w), h('div', { class: 'row actions' },
            h('button', { class: 'small', onclick: () => li.replaceChildren(wishForm(forBaby, w, render)) }, 'Szerkesztés'),
            h('button', {
              class: 'small danger',
              onclick: () => confirm(`Törlöd ezt: „${w.title}”?`) && act('kari_delete_wish', { p_id: w.id })
            }, 'Törlés')));
          return li;
        })),
    wishForm(forBaby, null)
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
      state = await rpc('kari_draw', { p_token: store.token });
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

function drawCard(ready, onDraw) {
  const box = giftBox(ready ? 'ready' : '');
  const card = h('section', { class: 'card center' });
  card.append(
    h('h2', null, ready ? 'Vajon kit húzol?' : 'A te húzásod'),
    box,
    ...(ready
      ? [h('p', { class: 'muted' }, 'Csak egyszer húzhatsz, és csak te látod, kit.'),
         h('button', { class: 'primary big', onclick: () => onDraw(card, box) }, '🎅 Húzok!')]
      : [h('p', { class: 'muted' }, 'A sorsolás még nem indult el. Addig is írd meg a saját kívánságlistádat!')]));
  return card;
}

// ---------- bemutató ----------
// …/#demo: az animáció, …/#demo-utana: a húzás utáni nézet. Kitalált adatok, a szerverhez nem nyúl.

const demoData = () => ({
  target: {
    name: 'Mikulás',
    wishes: [
      { id: 101, title: 'Meleg gyapjúzokni', note: '42-es, lehetőleg piros', bought: true },
      { id: 102, title: 'Társasjáték', note: '2–4 fős, nem túl hosszú', url: 'https://example.com/tarsasjatek' },
      { id: 103, title: 'Forró csoki válogatás', isNew: true }
    ]
  },
  baby: {
    name: 'Baba', maxCount: 2, myCount: 0,
    wishes: [
      { id: 1, title: 'Puha rágóka', note: 'hűthető', claimed: true, mine: false },
      { id: 2, title: 'Pamut body', note: '68-as méret', claimed: false, mine: false },
      { id: 3, title: 'Zenélő forgó', url: 'https://example.com/forgo', claimed: false, mine: false },
      { id: 4, title: 'Leporelló mesekönyv', claimed: false, mine: false },
      { id: 5, title: 'Pelenka', note: '3-as méret', multi: true, others: 2, claimed: false, mine: false }
    ]
  }
});

function demoPage(note, ...content) {
  state = null;
  noticeEl.hidden = true;
  userEl.replaceChildren();
  tabsEl.hidden = false;
  tabsEl.replaceChildren(...[['🎁', 'Ajándékozás'], ['📝', 'Saját listám']].map(([icon, label], i) => h('button', {
    'aria-current': i === 0 ? 'page' : null,
    onclick: () => i > 0 && toast('Ez csak bemutató, itt csak az Ajándékozás fül látható.')
  }, h('span', { 'aria-hidden': 'true' }, icon), label)));
  app.replaceChildren(h('p', { class: 'notice demo' }, note), ...content);
}

function showDemo() {
  demoPage('Ez csak bemutató egy kitalált névvel, a valódi húzást nem érinti.',
    h('div', { class: 'demo' },
      drawCard(true, (card, box) => playDraw(card, box, async () => 'Mikulás', () => showDemoResult()))));
}

function showDemoResult(data = demoData()) {
  // a „foglalás” itt csak a képernyőn történik meg
  const claim = (id, on) => {
    const wish = data.baby.wishes.find(w => w.id === id);
    wish.mine = on;
    wish.claimed = on && !wish.multi;
    data.baby.myCount = data.baby.wishes.filter(w => w.mine).length;
    showDemoResult(data);
  };
  const bought = (id, on) => {
    data.target.wishes.find(w => w.id === id).bought = on;
    showDemoResult(data);
  };
  demoPage('Bemutató kitalált adatokkal: ezt látja valaki a húzás után. A gombok kipróbálhatók, semmi nem mentődik el.',
    h('div', { class: 'columns' }, targetView(data.target, bought), babyView(data.baby, claim)),
    h('p', { class: 'center' }, h('button', { class: 'small', onclick: () => { history.replaceState(null, '', '#demo'); showDemo(); } }, '↻ Animáció megnézése')));
}

function targetView(target, onBought) {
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
              }, w.bought ? '✓ Beszereztem' : '☐ Beszereztem')));
        }))
      : empty('🕯️', `${target.name} még nem írt fel semmit. Nézz vissza később!`));
}

function targetCard() {
  const { target, drawStarted, inDraw } = state;
  return target
    ? targetView(target, (id, on) => act('kari_bought', { p_wish: id, p_bought: on }))
    : drawCard(drawStarted && inDraw, draw);
}

function babyView(baby, onClaim) {
  if (!baby) return null;
  const full = baby.myCount >= baby.maxCount;
  return h('section', { class: 'card baby' },
    cardHead('👶', `${baby.name} kívánságai`, `Neki mindenki legfeljebb ${baby.maxCount} dolgot vehet.`),
    h('div', { class: 'slots' },
      Array.from({ length: baby.maxCount }, (_, i) => h('span', { class: i < baby.myCount ? 'slot on' : 'slot' }, i < baby.myCount ? '✓' : String(i + 1))),
      h('span', { class: 'muted' }, `Választottál: ${baby.myCount}/${baby.maxCount}`)),
    baby.wishes.length === 0
      ? empty('🧸', 'Még nincs rajta semmi.')
      : h('ul', { class: 'items' }, baby.wishes.map(w => h('li', { class: w.mine ? 'mine' : w.claimed ? 'taken' : '' },
          wishBody(w),
          w.multi && w.others > 0 && h('p', { class: 'muted' },
            w.mine ? `Rajtad kívül még ${w.others} ember választotta.` : `Eddig ${w.others} ember választotta.`),
          h('div', { class: 'row actions' },
            w.mine
              ? [h('span', { class: 'badge' }, '✓ Te ajándékozod'),
                 h('button', { class: 'small', onclick: () => onClaim(w.id, false) }, 'Mégsem')]
              : w.claimed
                ? h('span', { class: 'badge grey' }, 'Már valaki választotta')
                : h('button', { class: 'small primary', disabled: full, onclick: () => onClaim(w.id, true) }, 'Ezt ajándékozom'))))));
}

function babyCard() {
  return babyView(state.baby, (id, on) => act('kari_claim', { p_wish: id, p_claim: on }));
}

function myView() {
  return h('section', { class: 'card' },
    cardHead('📝', 'Saját kívánságlistám', 'Ezt az látja majd, aki téged húz.'),
    editableList(state.myWishes, false));
}

// ---------- admin ----------

function inviteLink(key) {
  return `${location.origin}${location.pathname}#u=${key}`;
}

// A vágólap nem minden böngészőben engedélyezett, ezért van tartalék megoldás is.
async function copyLink(input, details) {
  try {
    await navigator.clipboard.writeText(input.value);
    return toast('Link a vágólapon.');
  } catch { /* jön a tartalék */ }
  details.open = true;
  input.focus();
  input.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* marad a kézi másolás */ }
  toast(ok ? 'Link a vágólapon.' : 'Kijelöltem a linket, másold ki kézzel.');
}

function approveReset(p) {
  return confirm(`Biztosan ${p.name} kérte? Törlődik a PIN-kódja, és 3 napig a főoldalon is adhat meg újat.`) &&
    act('kari_admin_reset_pin', { p_id: p.id });
}

function resetRequests() {
  const waiting = state.admin.people.filter(p => p.resetRequested);
  if (!waiting.length) return null;
  return h('section', { class: 'card alert' },
    cardHead('🔑', 'PIN-törlési kérések', 'Jóváhagyás előtt érdemes rákérdezni, tényleg ő kérte-e.'),
    h('ul', { class: 'items' }, waiting.map(p => h('li', null,
      h('div', { class: 'person-line' }, avatar(p.name), h('strong', null, p.name)),
      p.id === state.me.id && h('p', { class: 'muted' }, 'Ez a te kérésed; a saját PIN-edet itt nem törölheted.'),
      h('div', { class: 'row actions' },
        p.id !== state.me.id && h('button', { class: 'small primary', onclick: () => approveReset(p) }, 'Jóváhagyom'),
        h('button', { class: 'small', onclick: () => act('kari_admin_reject_reset', { p_id: p.id }) }, 'Elutasítom'))))));
}

function drawAdmin() {
  const { admin, drawStarted } = state;
  const players = admin.people.filter(p => !p.isBaby);
  const done = players.filter(p => p.hasDrawn).length;
  return h('section', { class: 'card' },
    cardHead('🎲', 'Sorsolás', drawStarted
      ? `Elindult. Eddig húzott: ${done} / ${players.length}.`
      : 'Előbb vegyél fel mindenkit és állítsd be a csoportokat, utána indítsd el.'),
    drawStarted
      ? [h('div', { class: 'progress' }, h('span', { style: `width:${players.length ? done / players.length * 100 : 0}%` })),
         h('button', {
           class: 'small danger',
           onclick: () => confirm('Biztosan törlöd a sorsolást? Mindenki eredménye elvész, és újra kell húzni.') &&
             act('kari_admin_reset_draw')
         }, 'Sorsolás törlése')]
      : h('button', {
          class: 'primary',
          onclick: () => confirm('Mindenki fel van véve? Indulhat a sorsolás?') && act('kari_admin_start_draw')
        }, 'Sorsolás indítása'));
}

function personRow(p, people, started) {
  const isMe = p.id === state.me.id;
  const link = h('input', { type: 'text', readOnly: true, value: inviteLink(p.linkKey), 'aria-label': `${p.name} linkje`, onfocus: e => e.target.select() });
  const name = h('input', { type: 'text', value: p.name, maxLength: 40, required: true });
  const partner = h('select', { disabled: started },
    h('option', { value: '' }, 'nincs'),
    people.filter(x => !x.isBaby && x.id !== p.id).map(x => h('option', { value: x.id }, x.name)));
  const mates = people.filter(x => p.groupId && x.groupId === p.groupId && x.id !== p.id);
  partner.value = mates[0]?.id || '';
  const admin = h('input', { type: 'checkbox', checked: p.isAdmin, disabled: isMe });

  const details = h('details', {
    open: openPeople.has(p.id),
    ontoggle: () => details.open ? openPeople.add(p.id) : openPeople.delete(p.id)
  },
    h('summary', null, 'Részletek és szerkesztés'),
    h('label', null, 'Meghívó link', link),
    h('form', {
      onsubmit: async e => {
        e.preventDefault();
        const ok = await act('kari_admin_save_person', {
          p_id: p.id, p_name: name.value,
          p_partner: partner.value ? Number(partner.value) : null,
          p_is_admin: admin.checked
        });
        if (ok) toast('Elmentve.');
      }
    },
      h('label', null, 'Név', name),
      h('label', null, 'Egy csoportban vele (a csoport tagjai nem húzhatják egymást)', partner),
      h('label', { class: 'check' }, admin, 'Admin'),
      h('button', { class: 'small primary self-start' }, 'Mentés')),
    h('div', { class: 'row tools' },
      h('button', {
        class: 'small',
        onclick: async () => {
          if (!confirm(`Új linket generálsz neki: ${p.name}? A régi link nem fog működni.`)) return;
          if (await act('kari_admin_new_link', { p_id: p.id })) {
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
        onclick: () => confirm(`Törlöd ${p.name} PIN-kódját? 3 napig a főoldalon is adhat meg újat.`) &&
          act('kari_admin_reset_pin', { p_id: p.id })
      }, 'PIN törlése'),
      !isMe && !started && h('button', {
        class: 'small danger',
        onclick: () => confirm(`Törlöd ${p.name} nevét és kívánságait?`) &&
          act('kari_admin_delete_person', { p_id: p.id })
      }, 'Személy törlése')));

  return h('li', null,
    h('div', { class: 'person-line' },
      avatar(p.name),
      h('div', { class: 'person-info' },
        h('strong', null, p.name),
        h('span', { class: 'muted' }, [
          p.hasPin ? 'belépett' : 'még nem lépett be',
          `${p.wishCount} kívánság`,
          started && (p.hasDrawn ? 'húzott' : 'még nem húzott'),
          mates.length && `nem húzhatja: ${mates.map(x => x.name).join(', ')}`
        ].filter(Boolean).join(' · '))),
      h('button', { class: 'small primary', onclick: () => copyLink(link, details) }, 'Link másolása')),
    details);
}

function adminView() {
  const { admin, drawStarted, baby } = state;
  const people = admin.people;
  const newName = h('input', { type: 'text', required: true, maxLength: 40 });
  const babyName = h('input', { type: 'text', required: true, maxLength: 40, value: baby?.name || '' });

  return [
    resetRequests(),
    drawAdmin(),

    h('section', { class: 'card' },
      cardHead('👪', 'Családtagok', 'A link az első belépéshez kell, mindenkinek csak a sajátját küldd el. Utána a főoldalon a nevét és a PIN-kódját adja meg.'),
      h('ul', { class: 'items' }, people.filter(p => !p.isBaby).map(p => personRow(p, people, drawStarted))),
      !drawStarted && h('form', {
        class: 'wish-form',
        onsubmit: e => {
          e.preventDefault();
          act('kari_admin_save_person', { p_id: null, p_name: newName.value, p_partner: null, p_is_admin: false });
        }
      }, h('label', null, 'Új családtag neve', newName), h('button', { class: 'primary self-start' }, 'Felveszem'))),

    baby && h('section', { class: 'card baby' },
      cardHead('👶', `${baby.name} listájának szerkesztése`),
      h('details', null,
        h('summary', null, 'A baba átnevezése'),
        h('form', {
          onsubmit: e => {
            e.preventDefault();
            act('kari_admin_save_person', { p_id: baby.id, p_name: babyName.value, p_partner: null, p_is_admin: false });
          }
        }, h('label', null, 'Név', babyName), h('button', { class: 'small self-start' }, 'Átnevezés'))),
      editableList(baby.wishes, true))
  ];
}

const pendingRequests = () => state?.admin?.people.filter(p => p.resetRequested) || [];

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

// Fejléc, fülek és az admin értesítése (a lap tartalmát nem írja újra).
function renderChrome() {
  userEl.replaceChildren(
    h('span', { class: 'who' }, avatar(state.me.name), h('span', { class: 'who-name' }, state.me.name)),
    h('button', { class: 'logout', onclick: logout, title: 'Kilépés', 'aria-label': 'Kilépés' },
      logoutIcon(), h('span', { class: 'logout-text' }, 'Kilépés')));

  const waiting = pendingRequests();
  const tabs = [['draw', '🎁', 'Ajándékozás'], ['mine', '📝', 'Saját listám']];
  if (state.admin) tabs.push(['admin', '⚙️', 'Admin']);
  tabsEl.hidden = false;
  tabsEl.replaceChildren(...tabs.map(([id, icon, label]) => h('button', {
    'aria-current': tab === id ? 'page' : null,
    onclick: () => { goTab(id); refresh(); }
  },
    h('span', { 'aria-hidden': 'true' }, icon), label,
    id === 'admin' && waiting.length > 0 && h('span', { class: 'count', title: 'PIN-törlési kérés' }, String(waiting.length)),
    id === 'draw' && newWishes().length > 0 && h('span', { class: 'count', title: 'Új kívánság' }, String(newWishes().length)))));

  const news = newWishes().length;
  const lines = [];
  // a nevet szándékosan nem írjuk ki: valaki ráláthat a képernyőre
  if (news && tab !== 'draw') {
    lines.push(['🎁 Akit ajándékozol, új kívánságot vett fel.', 'draw']);
  }
  if (waiting.length && tab !== 'admin') {
    lines.push([`🔔 ${waiting.map(p => p.name).join(', ')} elfelejtette a PIN-kódját.`, 'admin']);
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
    const next = await rpc('kari_seen', { p_token: token, p_wish: Math.max(...fresh.map(w => w.id)) });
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
    : [h('div', { class: 'columns' }, targetCard(), babyCard()), pushCard()];
  app.replaceChildren(...[view].flat(2).filter(Boolean));
  markSeen();
}

const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')
  || [...document.querySelectorAll('input[type=file]')].some(input => input.files.length);

// A nyitott oldalon magától megjelenik az új kívánság és (az adminnak) az új PIN-kérés.
async function checkUpdates() {
  if (!state || busy || revealing || document.hidden) return;
  const token = store.token;
  let next;
  try {
    next = await rpc('kari_state', { p_token: token });
  } catch {
    return; // a háttérben futó ellenőrzés nem zavar hibaüzenettel
  }
  if (!state || busy || revealing || token !== store.token) return;

  const ids = list => list.map(x => x.id).join();
  const requestsBefore = pendingRequests();
  const newsBefore = newWishes().map(w => w.id);
  const listsBefore = JSON.stringify([state.target, state.baby]);
  state = next;

  const freshRequests = pendingRequests().filter(p => !requestsBefore.some(x => x.id === p.id));
  const freshWish = newWishes().some(w => !newsBefore.includes(w.id));
  if (freshRequests.length) toast(`🔔 Új PIN-kérés: ${freshRequests.map(p => p.name).join(', ')}`);
  else if (freshWish) toast('🎁 Új kívánság érkezett!');

  const changed = (tab === 'draw' && listsBefore !== JSON.stringify([state.target, state.baby]))
    || (tab === 'admin' && ids(requestsBefore) !== ids(pendingRequests()));
  if (changed && !typing()) render();
  else renderChrome();
}

// ---------- indulás ----------

function snow() {
  if (reducedMotion) return;
  const layer = h('div', { class: 'snow', 'aria-hidden': 'true' });
  for (let i = 0; i < 28; i++) {
    const size = 3 + Math.random() * 5;
    layer.append(h('i', {
      style: `left:${Math.random() * 100}%;width:${size}px;height:${size}px;` +
             `animation-duration:${10 + Math.random() * 14}s;animation-delay:${-Math.random() * 24}s`
    }));
  }
  document.body.append(layer);
}

function start() {
  if (!cfg.url || !cfg.key) {
    return screen(h('h2', null, 'Még nincs beállítva'),
      h('p', null, 'Írd be a Supabase projekt címét és publishable kulcsát a config.js fájlba.'));
  }
  localStorage.removeItem('kari_code'); // korábbi verzió maradványa
  if (location.hash === '#demo') return showDemo();
  if (location.hash === '#demo-utana') return showDemoResult();
  // Meghívó link: #u=... (a címsorban marad, így könyvjelzőzhető)
  const match = location.hash.match(/^#u=([0-9a-f]+)$/);
  if (match && match[1] !== store.key) {
    // új vagy másik ember linkje ugyanazon az eszközön: az előző belépés megszűnik
    store.key = match[1];
    store.token = '';
  }
  state = null;
  if (store.token) refresh().then(() => { if (!state && store.token) showRetry(); });
  else showLogin();
}

function showRetry() {
  screen(hero('🌨️', 'Nem sikerült betölteni'),
    h('button', { class: 'primary wide', onclick: start }, 'Újra'));
}

// ha valaki visszatér az oldalra, frissítünk (gépelés közben nem)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state && tab !== 'mine' && !revealing && !typing()) refresh();
});
setInterval(checkUpdates, 30000);

// ha a meghívó linket egy már nyitott oldalon nyitják meg
window.addEventListener('hashchange', () => { if (/^#(u=|demo$|demo-utana$)/.test(location.hash)) start(); });

snow();
start();
