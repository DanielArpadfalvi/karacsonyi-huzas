'use strict';

const cfg = window.KARI_CONFIG || {};
const app = document.getElementById('app');
const tabsEl = document.getElementById('tabs');
const userEl = document.getElementById('user');
const toastEl = document.getElementById('toast');

const store = {
  get key() { return localStorage.getItem('kari_key') || ''; },
  set key(v) { v ? localStorage.setItem('kari_key', v) : localStorage.removeItem('kari_key'); },
  get token() { return localStorage.getItem('kari_token') || ''; },
  set token(v) { v ? localStorage.setItem('kari_token', v) : localStorage.removeItem('kari_token'); }
};

let state = null;
let tab = 'draw';
let busy = false;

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
  } catch (e) {
    if (e.message === 'SESSION') { store.token = ''; showLogin(); }
    else toast(e.message);
  }
}

// ---------- belépés ----------

function screen(...children) {
  state = null;
  tabsEl.hidden = true;
  userEl.replaceChildren();
  app.replaceChildren(h('section', { class: 'card narrow' }, ...children));
}

function showNoLink(message) {
  screen(
    h('h2', null, 'Üdv a családi húzásban!'),
    message && h('p', { class: 'error' }, message),
    h('p', null, 'A belépéshez nyisd meg a saját meghívó linkedet. Ha nincs meg, kérd el újra az admintól.'));
}

// A meghívó link megmondja, ki vagy; már csak a PIN-kód kell.
async function showLogin() {
  if (!store.key) return showNoLink();
  let who;
  try {
    who = await rpc('kari_whoami', { p_key: store.key });
  } catch (e) {
    if (e.message === 'LINK') {
      store.key = '';
      return showNoLink('Ez a meghívó link már nem érvényes.');
    }
    return screen(h('h2', null, 'Nem sikerült betölteni'),
      h('p', { class: 'error' }, e.message),
      h('button', { class: 'primary', onclick: showLogin }, 'Újra'));
  }

  const first = !who.hasPin;
  const pinInput = () => h('input', { type: 'password', inputMode: 'numeric', pattern: '[0-9]{4,6}', maxLength: 6, required: true, autocomplete: 'off' });
  const pin = pinInput();
  const pin2 = first ? pinInput() : null;

  screen(
    h('h2', null, `Szia, ${who.name}!`),
    h('form', {
      onsubmit: async e => {
        e.preventDefault();
        if (first && pin.value !== pin2.value) return toast('A két PIN-kód nem egyezik.');
        try {
          const { token } = await rpc('kari_login', { p_key: store.key, p_pin: pin.value });
          store.token = token;
          tab = 'draw';
          await refresh();
        } catch (err) {
          toast(err.message);
          pin.value = '';
          if (pin2) pin2.value = '';
        }
      }
    },
      first && h('p', { class: 'muted' }, 'Első belépés: találj ki egy 4–6 számjegyű PIN-kódot, és jegyezd meg. Legközelebb ezzel lépsz be.'),
      h('label', null, first ? 'Új PIN-kód' : 'PIN-kód', pin),
      first && h('label', null, 'PIN-kód még egyszer', pin2),
      h('button', { class: 'primary' }, 'Belépés'))
  );
}

async function logout() {
  try { await rpc('kari_logout', { p_token: store.token }); } catch { /* kilépünk akkor is */ }
  store.token = '';
  showLogin();
}

// ---------- kívánságok ----------

function wishBody(w) {
  const safeUrl = w.url && /^https?:\/\//i.test(w.url) ? w.url : null;
  return h('div', { class: 'wish-body' },
    h('strong', null, w.title),
    w.note && h('p', null, w.note),
    safeUrl && h('a', { href: safeUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Megnézem ↗'));
}

function wishForm(forBaby, wish, onDone) {
  const title = h('input', { type: 'text', required: true, maxLength: 120, value: wish?.title || '', placeholder: 'pl. meleg zokni' });
  const url = h('input', { type: 'text', maxLength: 1000, value: wish?.url || '', placeholder: 'https://…', inputMode: 'url' });
  const note = h('textarea', { maxLength: 500, rows: 2, value: wish?.note || '', placeholder: 'méret, szín, bolt…' });
  return h('form', {
    class: 'wish-form',
    onsubmit: async e => {
      e.preventDefault();
      const ok = await act('kari_save_wish', {
        p_id: wish?.id ?? null, p_for_baby: forBaby,
        p_title: title.value, p_url: url.value, p_note: note.value
      });
      if (ok) toast('Elmentve.');
    }
  },
    h('label', null, 'Mit szeretnél?', title),
    h('label', null, 'Link (nem kötelező)', url),
    h('label', null, 'Megjegyzés (nem kötelező)', note),
    h('div', { class: 'row' },
      h('button', { class: 'primary' }, wish ? 'Mentés' : 'Hozzáadás'),
      onDone && h('button', { type: 'button', onclick: onDone }, 'Mégsem')));
}

function editableList(wishes, forBaby) {
  return [
    h('ul', { class: 'wishes' }, wishes.map(w => {
      const li = h('li', null, wishBody(w), h('div', { class: 'row' },
        h('button', { onclick: () => li.replaceChildren(wishForm(forBaby, w, render)) }, 'Szerkesztés'),
        h('button', {
          class: 'danger',
          onclick: () => confirm(`Törlöd ezt: „${w.title}”?`) && act('kari_delete_wish', { p_id: w.id })
        }, 'Törlés')));
      return li;
    })),
    wishes.length === 0 && h('p', { class: 'muted' }, 'Még üres a lista.'),
    wishForm(forBaby, null)
  ];
}

// ---------- nézetek ----------

function targetCard() {
  const { target, drawStarted, inDraw } = state;
  if (target) {
    return h('section', { class: 'card' },
      h('h2', null, '🎁 Akit húztál: ', h('span', { class: 'accent' }, target.name)),
      target.wishes.length
        ? h('ul', { class: 'wishes' }, target.wishes.map(w => h('li', null, wishBody(w))))
        : h('p', { class: 'muted' }, `${target.name} még nem írt fel semmit. Nézz vissza később!`));
  }
  return h('section', { class: 'card center' },
    h('h2', null, 'A te húzásod'),
    drawStarted && inDraw
      ? [h('p', null, 'Készen áll a kalap. Csak egyszer húzhatsz, és csak te látod, kit.'),
         h('button', { class: 'primary big', onclick: () => act('kari_draw') }, '🎅 Húzok!')]
      : h('p', { class: 'muted' }, 'A sorsolás még nem indult el. Addig is írd meg a saját kívánságlistádat!'));
}

function babyCard() {
  const { baby } = state;
  if (!baby) return null;
  const full = baby.myCount >= baby.maxCount;
  return h('section', { class: 'card baby' },
    h('h2', null, `👶 ${baby.name} kívánságai`),
    h('p', { class: 'muted' }, `Mindenki vehet neki legfeljebb ${baby.maxCount} dolgot. Választottál: ${baby.myCount}/${baby.maxCount}`),
    h('ul', { class: 'wishes' }, baby.wishes.map(w => h('li', { class: w.mine ? 'mine' : w.claimed ? 'taken' : '' },
      wishBody(w),
      w.mine
        ? h('div', { class: 'row' },
            h('span', { class: 'badge' }, '✓ Te veszed'),
            h('button', { onclick: () => act('kari_claim', { p_wish: w.id, p_claim: false }) }, 'Mégsem'))
        : w.claimed
          ? h('span', { class: 'badge grey' }, 'Már valaki megveszi')
          : h('button', { class: 'primary', disabled: full, onclick: () => act('kari_claim', { p_wish: w.id, p_claim: true }) }, 'Ezt veszem')))),
    baby.wishes.length === 0 && h('p', { class: 'muted' }, 'Még nincs rajta semmi.'));
}

function myView() {
  return h('section', { class: 'card' },
    h('h2', null, '📝 Saját kívánságlistám'),
    h('p', { class: 'muted' }, 'Ezt az látja majd, aki téged húz.'),
    editableList(state.myWishes, false));
}

function personRow(p, people, started) {
  if (p.isBaby) return null;
  const name = h('input', { type: 'text', value: p.name, maxLength: 40, required: true, 'aria-label': 'Név' });
  const partner = h('select', { disabled: started },
    h('option', { value: '' }, 'nincs'),
    people.filter(x => !x.isBaby && x.id !== p.id).map(x => h('option', { value: x.id }, x.name)));
  partner.value = p.partnerId || '';
  const admin = h('input', { type: 'checkbox', checked: p.isAdmin, disabled: p.id === state.me.id });

  return h('li', null,
    h('form', {
      class: 'person',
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
      h('label', null, 'Párja (nem húzhatják egymást)', partner),
      h('label', { class: 'check' }, admin, 'Admin'),
      h('p', { class: 'muted' },
        `${p.hasPin ? 'Már belépett' : 'Még nem lépett be'} · ${p.wishCount} kívánság` +
        (started ? ` · ${p.hasDrawn ? 'húzott' : 'még nem húzott'}` : '')),
      h('div', { class: 'row' },
        h('button', { class: 'primary' }, 'Mentés'),
        p.id !== state.me.id && p.hasPin && h('button', {
          type: 'button',
          onclick: () => confirm(`Törlöd ${p.name} PIN-kódját? Újat választhat a következő belépéskor.`) &&
            act('kari_admin_reset_pin', { p_id: p.id })
        }, 'PIN törlése'),
        p.id !== state.me.id && !started && h('button', {
          type: 'button', class: 'danger',
          onclick: () => confirm(`Törlöd ${p.name} nevét és kívánságait?`) &&
            act('kari_admin_delete_person', { p_id: p.id })
        }, 'Törlés'))));
}

function inviteLink(key) {
  return `${location.origin}${location.pathname}#u=${key}`;
}

// A vágólap nem minden böngészőben engedélyezett, ezért van tartalék megoldás is.
async function copyFrom(input) {
  try {
    await navigator.clipboard.writeText(input.value);
    return toast('Link a vágólapon.');
  } catch { /* jön a tartalék */ }
  input.focus();
  input.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* marad a kézi másolás */ }
  toast(ok ? 'Link a vágólapon.' : 'Kijelöltem a linket, másold ki kézzel.');
}

function linkRow(p) {
  const input = h('input', { type: 'text', readOnly: true, value: inviteLink(p.linkKey), 'aria-label': `${p.name} linkje`, onfocus: e => e.target.select() });
  return h('li', null,
    h('strong', null, p.name),
    h('span', { class: 'muted' }, p.hasPin ? 'Már belépett' : 'Még nem lépett be'),
    input,
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: () => copyFrom(input) }, 'Link másolása'),
      h('button', {
        onclick: async () => {
          if (!confirm(`Új linket generálsz neki: ${p.name}? A régi link nem fog működni.`)) return;
          if (await act('kari_admin_new_link', { p_id: p.id })) {
            if (p.id === state.me.id) {
              store.key = state.admin.people.find(x => x.id === p.id).linkKey;
              history.replaceState(null, '', inviteLink(store.key));
            }
            toast('Elkészült az új link.');
          }
        }
      }, 'Új link')));
}

function adminView() {
  const { admin, drawStarted, baby } = state;
  const people = admin.people;
  const newName = h('input', { type: 'text', required: true, maxLength: 40 });
  const babyName = h('input', { type: 'text', required: true, maxLength: 40, value: baby?.name || '' });

  return [
    h('section', { class: 'card' },
      h('h2', null, '🔗 Meghívó linkek'),
      h('p', { class: 'muted' }, 'Mindenkinek a saját linkjét küldd el, és csak neki: a link mondja meg, ki lép be.'),
      h('ul', { class: 'wishes links' }, people.filter(p => !p.isBaby).map(linkRow))),

    h('section', { class: 'card' },
      h('h2', null, 'Sorsolás'),
      drawStarted
        ? [h('p', null, `Elindult. Eddig húzott: ${people.filter(p => p.hasDrawn).length} / ${people.filter(p => !p.isBaby).length}.`),
           h('button', {
             class: 'danger',
             onclick: () => confirm('Biztosan törlöd a sorsolást? Mindenki eredménye elvész, és újra kell húzni.') &&
               act('kari_admin_reset_draw')
           }, 'Sorsolás törlése')]
        : [h('p', null, 'Előbb vedd fel az összes családtagot és állítsd be a párokat. Utána indítsd el, és mindenki húzhat.'),
           h('button', {
             class: 'primary',
             onclick: () => confirm('Mindenki fel van véve? Indulhat a sorsolás?') && act('kari_admin_start_draw')
           }, 'Sorsolás indítása')]),

    h('section', { class: 'card' },
      h('h2', null, 'Családtagok'),
      h('ul', { class: 'wishes' }, people.map(p => personRow(p, people, drawStarted))),
      !drawStarted && h('form', {
        class: 'wish-form',
        onsubmit: e => {
          e.preventDefault();
          act('kari_admin_save_person', { p_id: null, p_name: newName.value, p_partner: null, p_is_admin: false });
        }
      }, h('label', null, 'Új családtag neve', newName), h('button', { class: 'primary' }, 'Felveszem'))),

    baby && h('section', { class: 'card baby' },
      h('h2', null, `👶 ${baby.name} listájának szerkesztése`),
      h('form', {
        class: 'inline',
        onsubmit: e => {
          e.preventDefault();
          act('kari_admin_save_person', { p_id: baby.id, p_name: babyName.value, p_partner: null, p_is_admin: false });
        }
      }, h('label', null, 'A baba neve', babyName), h('button', null, 'Átnevezés')),
      editableList(baby.wishes, true))
  ];
}

function render() {
  if (!state) return;
  if (tab === 'admin' && !state.admin) tab = 'draw';

  userEl.replaceChildren(h('span', null, state.me.name), h('button', { onclick: logout }, 'Kilépés'));

  const tabs = [['draw', 'Húzás'], ['mine', 'Saját listám']];
  if (state.admin) tabs.push(['admin', 'Admin']);
  tabsEl.hidden = false;
  tabsEl.replaceChildren(...tabs.map(([id, label]) => h('button', {
    'aria-current': tab === id ? 'page' : null,
    onclick: () => { tab = id; render(); refresh(); }
  }, label)));

  const view = tab === 'mine' ? myView()
    : tab === 'admin' ? adminView()
    : h('div', { class: 'columns' }, targetCard(), babyCard());
  app.replaceChildren(...[view].flat().filter(Boolean));
}

// ---------- indulás ----------

function start() {
  if (!cfg.url || !cfg.key) {
    return screen(h('h2', null, 'Még nincs beállítva'),
      h('p', null, 'Írd be a Supabase projekt címét és publishable kulcsát a config.js fájlba.'));
  }
  localStorage.removeItem('kari_code'); // korábbi verzió maradványa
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
  screen(h('h2', null, 'Nem sikerült betölteni'),
    h('button', { class: 'primary', onclick: start }, 'Újra'));
}

// ha valaki visszatér az oldalra, frissítjük a foglalásokat (gépelés közben nem)
document.addEventListener('visibilitychange', () => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  if (!document.hidden && state && tab === 'draw' && !typing) refresh();
});

// ha a meghívó linket egy már nyitott oldalon nyitják meg
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#u=')) start(); });

start();
