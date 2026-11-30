-- Ajándékhúzó – adatbázis (több, egymástól független esemény egy adatbázisban)
-- Minden tábla a "huzas" sémában van, amit a Supabase API nem lát.
-- A böngésző kizárólag a public.huzas_* függvényeket hívhatja.
-- Egy meglévő Supabase projektben is futtatható, mást nem érint. Többször is lefuttatható.

create extension if not exists pgcrypto with schema extensions;
create schema if not exists huzas;

-- Egy esemény = egy húzás saját résztvevőkkel, adminokkal és beállításokkal.
create table if not exists huzas.events (
  id               bigint generated always as identity primary key,
  code             text not null unique,                 -- csatlakozási kód (pl. K7PM3QXA)
  title            text not null check (length(btrim(title)) between 1 and 60),
  theme            text not null default 'karacsony' check (theme in ('karacsony', 'altalanos', 'szulinap')),
  budget           text check (budget is null or length(budget) <= 60),
  gift_date        date,
  message          text check (message is null or length(message) <= 500),
  claim_limit      smallint not null default 2 check (claim_limit between 1 and 10),
  wish_limit       smallint not null default 30 check (wish_limit between 1 and 100),
  allow_images     boolean not null default true,
  allow_name_login boolean not null default true,       -- a csatlakozási kóddal név + PIN belépés
  draw_at          timestamptz,
  created_at       timestamptz not null default now(),
  last_active_at   timestamptz not null default now()
);

create table if not exists huzas.people (
  id                 bigint generated always as identity primary key,
  event_id           bigint not null references huzas.events(id) on delete cascade,
  name               text not null check (length(btrim(name)) between 1 and 40),
  is_shared          boolean not null default false,   -- közös lista (pl. baba): nem lép be, nem húz
  is_admin           boolean not null default false,
  pin_hash           text,
  pin_length         smallint,
  failed_logins      int not null default 0,
  locked_until       timestamptz,
  link_key           text not null unique default replace(gen_random_uuid()::text, '-', ''),
  reset_requested_at timestamptz,                      -- elfelejtett PIN, admin jóváhagyására vár
  pin_setup_until    timestamptz,                      -- törölt PIN után eddig adható meg új név alapján
  group_id           bigint,                           -- egy csoport tagjai nem húzhatják egymást
  created_at         timestamptz not null default now()
);
create unique index if not exists people_name_per_event on huzas.people (event_id, lower(name));
create index if not exists people_event on huzas.people (event_id);
create sequence if not exists huzas.group_seq;

create table if not exists huzas.sessions (
  token      text primary key,
  person_id  bigint not null references huzas.people(id) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists sessions_person on huzas.sessions (person_id);

create table if not exists huzas.wishes (
  id         bigint generated always as identity primary key,
  owner_id   bigint not null references huzas.people(id) on delete cascade,
  title      text not null check (length(btrim(title)) between 1 and 120),
  url        text check (url is null or (url ~* '^https?://' and length(url) <= 1000)),
  note       text check (note is null or length(note) <= 500),
  multi      boolean not null default false,   -- közös listán többen is választhatják
  created_at timestamptz not null default now()
);
create index if not exists wishes_owner on huzas.wishes (owner_id);

-- a böngészőben lekicsinyített kép; külön táblában, hogy a gyakran lekért állapot kicsi maradjon
create sequence if not exists huzas.image_seq;
create table if not exists huzas.wish_images (
  wish_id bigint primary key references huzas.wishes(id) on delete cascade,
  data    text not null,
  version bigint not null default nextval('huzas.image_seq')
);

-- az ajándékozó saját pipái a kihúzott ember listáján (a lista gazdája nem látja)
create table if not exists huzas.bought (
  giver_id bigint not null references huzas.people(id) on delete cascade,
  wish_id  bigint not null references huzas.wishes(id) on delete cascade,
  primary key (giver_id, wish_id)
);

-- a közös listák foglalásai
create table if not exists huzas.claims (
  wish_id  bigint not null references huzas.wishes(id) on delete cascade,
  buyer_id bigint not null references huzas.people(id) on delete cascade,
  primary key (wish_id, buyer_id)
);
create index if not exists claims_buyer on huzas.claims (buyer_id);

create table if not exists huzas.assignments (
  giver_id     bigint primary key references huzas.people(id) on delete cascade,
  receiver_id  bigint not null unique references huzas.people(id) on delete cascade,
  revealed_at  timestamptz,
  seen_wish_id bigint,   -- a kihúzott ember listájából eddig látott legutolsó tétel
  check (giver_id <> receiver_id)
);

-- tartalom bejelentése az esemény adminjainak (Google Play: felhasználói tartalom szabályai)
create table if not exists huzas.reports (
  id          bigint generated always as identity primary key,
  event_id    bigint not null references huzas.events(id) on delete cascade,
  reporter_id bigint references huzas.people(id) on delete set null,
  wish_id     bigint references huzas.wishes(id) on delete cascade,
  reason      text not null check (length(btrim(reason)) between 1 and 300),
  created_at  timestamptz not null default now()
);

-- új események létrehozásának naplója a visszaélések korlátozására (IP címet nem tárolunk, csak hash-t)
create table if not exists huzas.creations (
  source     text not null,
  created_at timestamptz not null default now()
);
create index if not exists creations_time on huzas.creations (created_at);

alter table huzas.events      enable row level security;
alter table huzas.people      enable row level security;
alter table huzas.sessions    enable row level security;
alter table huzas.wishes      enable row level security;
alter table huzas.wish_images enable row level security;
alter table huzas.bought      enable row level security;
alter table huzas.claims      enable row level security;
alter table huzas.assignments enable row level security;
alter table huzas.reports     enable row level security;
alter table huzas.creations   enable row level security;
revoke all on schema huzas from public;

-- ---------- belső segédfüggvények ----------

create or replace function huzas.random_code() returns text
language sql volatile set search_path = huzas, public, extensions as $$
  -- összetéveszthető betűk (0/O, 1/I/L) nélkül
  select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + get_byte(b, i) % 31, 1), '')
    from (select gen_random_bytes(8) as b) r, generate_series(0, 7) i
$$;

create or replace function huzas.auth(p_token text) returns huzas.people
language plpgsql set search_path = huzas, public, extensions as $$
declare me huzas.people;
begin
  select p.* into me from sessions s join people p on p.id = s.person_id
   where s.token = p_token and s.expires_at > now();
  if me.id is null then raise exception 'SESSION'; end if;
  update events set last_active_at = now()
   where id = me.event_id and last_active_at < now() - interval '1 hour';
  return me;
end $$;

create or replace function huzas.require_admin(p_token text) returns huzas.people
language plpgsql set search_path = huzas, public, extensions as $$
declare me huzas.people;
begin
  me := auth(p_token);
  if not me.is_admin then raise exception 'Ehhez admin jogosultság kell.'; end if;
  return me;
end $$;

create or replace function huzas.image_version(p_wish bigint) returns bigint
language sql stable set search_path = huzas, public as $$
  select version from wish_images where wish_id = p_wish
$$;

create or replace function huzas.wishes_json(p_owner bigint) returns jsonb
language sql stable set search_path = huzas, public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'title', title, 'url', url, 'note', note, 'multi', multi,
           'image', image_version(id)) order by id), '[]'::jsonb)
    from wishes where owner_id = p_owner
$$;

create or replace function huzas.event_json(ev huzas.events) returns jsonb
language sql stable set search_path = huzas, public as $$
  select jsonb_build_object(
    'code', ev.code, 'title', ev.title, 'theme', ev.theme, 'budget', ev.budget,
    'giftDate', ev.gift_date, 'message', ev.message, 'claimLimit', ev.claim_limit,
    'wishLimit', ev.wish_limit, 'allowImages', ev.allow_images, 'allowNameLogin', ev.allow_name_login)
$$;

-- Amit a bejelentkezett ember láthat. Mások húzása és a foglalók neve soha nem kerül ki.
create or replace function huzas.state(me huzas.people) returns jsonb
language plpgsql set search_path = huzas, public as $$
declare
  ev     events;
  mine   assignments;
  result jsonb;
begin
  select * into ev from events where id = me.event_id;
  select * into mine from assignments where giver_id = me.id;

  result := jsonb_build_object(
    'me', jsonb_build_object('id', me.id, 'name', me.name, 'isAdmin', me.is_admin),
    'event', event_json(ev),
    'drawStarted', ev.draw_at is not null,
    'inDraw', mine.giver_id is not null,
    'myWishes', wishes_json(me.id),
    'target', null,
    'shared', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', s.id,
               'name', s.name,
               'myCount', (select count(*) from claims c join wishes w on w.id = c.wish_id
                            where c.buyer_id = me.id and w.owner_id = s.id),
               'maxCount', ev.claim_limit,
               'wishes', (
                 select coalesce(jsonb_agg(jsonb_build_object(
                          'id', w.id, 'title', w.title, 'url', w.url, 'note', w.note, 'image', image_version(w.id),
                          'multi', w.multi,
                          'claimed', not w.multi and c.total > 0,   -- már nem választható
                          'others', c.total - c.mine,               -- neveket nem adunk ki
                          'mine', c.mine > 0) order by w.id), '[]'::jsonb)
                   from wishes w
                  cross join lateral (
                    select count(*) as total, count(*) filter (where buyer_id = me.id) as mine
                      from claims where wish_id = w.id) c
                  where w.owner_id = s.id)
             ) order by s.id), '[]'::jsonb)
        from people s where s.event_id = me.event_id and s.is_shared)
  );

  if mine.revealed_at is not null then
    result := jsonb_set(result, '{target}', (
      select jsonb_build_object('name', p.name, 'wishes', (
               select coalesce(jsonb_agg(jsonb_build_object(
                        'id', w.id, 'title', w.title, 'url', w.url, 'note', w.note, 'image', image_version(w.id),
                        'bought', exists (select 1 from bought b where b.giver_id = me.id and b.wish_id = w.id),
                        'isNew', w.id > coalesce(mine.seen_wish_id, 0)) order by w.id), '[]'::jsonb)
                 from wishes w where w.owner_id = p.id))
        from people p where p.id = mine.receiver_id));
  end if;

  if me.is_admin then
    result := result || jsonb_build_object('admin', jsonb_build_object(
      'people', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id', p.id, 'name', p.name, 'isAdmin', p.is_admin, 'isShared', p.is_shared,
                 'groupId', p.group_id, 'hasPin', p.pin_hash is not null,
                 'linkKey', case when not p.is_shared then p.link_key end,
                 'resetRequested', p.reset_requested_at is not null,
                 'wishCount', (select count(*) from wishes w where w.owner_id = p.id),
                 'inDraw', exists (select 1 from assignments a where a.giver_id = p.id),
                 'hasDrawn', exists (select 1 from assignments a
                                      where a.giver_id = p.id and a.revealed_at is not null)
               ) order by p.is_shared, lower(p.name)), '[]'::jsonb)
          from people p where p.event_id = me.event_id),
      -- a bejelentett tételt az admin látja, hogy dönthessen róla; a bejelentőt nem
      'reports', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id', r.id, 'reason', r.reason, 'createdAt', r.created_at,
                 'wish', case when w.id is not null then jsonb_build_object(
                           'id', w.id, 'title', w.title, 'url', w.url, 'note', w.note,
                           'image', image_version(w.id), 'owner', o.name) end
               ) order by r.id), '[]'::jsonb)
          from reports r
          left join wishes w on w.id = r.wish_id
          left join people o on o.id = w.owner_id
         where r.event_id = me.event_id)
    ));
  end if;

  return result;
end $$;

-- Az azonosító vagy a személyes link kulcsa, vagy a névválasztó ("id:5", ha az esemény engedi).
create or replace function huzas.find_person(p_who text) returns bigint
language sql stable set search_path = huzas, public as $$
  select p.id from people p join events e on e.id = p.event_id
   where not p.is_shared
     and case when p_who ~ '^id:[0-9]{1,18}$' then 'id:' || p.id = p_who and e.allow_name_login
              else p.link_key = p_who end
$$;

-- A kiesett ember helyére a láncban az utána következő kerül, így a húzás többi része megmarad.
-- Igazat ad, ha sikerült; ha nem, az ajándékozója húzás nélkül marad (az admin látja).
create or replace function huzas.close_gap(p_person bigint) returns boolean
language plpgsql set search_path = huzas, public as $$
declare
  g bigint;  -- aki őt ajándékozta
  r bigint;  -- akit ő ajándékozott
begin
  select giver_id into g from assignments where receiver_id = p_person;
  select receiver_id into r from assignments where giver_id = p_person;
  delete from assignments where giver_id = p_person or receiver_id = p_person;
  if g is null or r is null then return true; end if;
  delete from bought where giver_id = g;
  if g <> r and not exists (select 1 from people a, people b
                             where a.id = g and b.id = r and a.group_id = b.group_id) then
    -- újra kell húznia: a régi eredmény már nem érvényes
    insert into assignments (giver_id, receiver_id) values (g, r);
    return true;
  end if;
  return false;
end $$;

-- ---------- új esemény, belépés ----------

-- Bárki létrehozhat eseményt; ő lesz az első admin.
create or replace function public.huzas_create_event(p_title text, p_name text, p_pin text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  v_title text := btrim(coalesce(p_title, ''));
  v_name  text := btrim(coalesce(p_name, ''));
  v_src   text;
  ev      events;
  who     people;
  tok     text;
begin
  if length(v_title) not between 1 and 60 then raise exception 'Az esemény neve 1–60 karakter.'; end if;
  if length(v_name) not between 1 and 40 then raise exception 'A neved 1–40 karakter.'; end if;
  if p_pin is null or p_pin !~ '^[0-9]{4,6}$' then raise exception 'A PIN-kód 4–6 számjegy.'; end if;

  -- visszaélés ellen: forrásonként napi 5, összesen óránként 300 új esemény
  v_src := encode(digest(coalesce(split_part(
             current_setting('request.headers', true)::json->>'x-forwarded-for', ',', 1), 'ismeretlen'), 'sha256'), 'hex');
  delete from creations where created_at < now() - interval '1 day';
  if (select count(*) from creations where source = v_src) >= 5
     or (select count(*) from creations where created_at > now() - interval '1 hour') >= 300 then
    raise exception 'Túl sok új esemény készült innen. Próbáld újra holnap.';
  end if;
  insert into creations (source) values (v_src);

  loop
    begin
      insert into events (code, title) values (random_code(), v_title) returning * into ev;
      exit;
    exception when unique_violation then null;  -- ritka ütközés: új kód
    end;
  end loop;
  insert into people (event_id, name, is_admin, pin_hash, pin_length)
  values (ev.id, v_name, true, crypt(p_pin, gen_salt('bf')), length(p_pin)) returning * into who;
  tok := encode(gen_random_bytes(32), 'hex');
  insert into sessions values (tok, who.id, now() + interval '60 days');
  return jsonb_build_object('token', tok, 'key', who.link_key, 'code', ev.code);
end $$;

-- Csatlakozási kód → az esemény neve és (ha engedélyezett) a résztvevők nevei.
create or replace function public.huzas_event(p_code text) returns jsonb
language plpgsql stable security definer set search_path = huzas, public as $$
declare ev events;
begin
  select * into ev from events where code = upper(btrim(coalesce(p_code, '')));
  if ev.id is null then return jsonb_build_object('error', 'CODE'); end if;
  return jsonb_build_object('title', ev.title, 'theme', ev.theme, 'code', ev.code,
    'allowNameLogin', ev.allow_name_login,
    'members', case when ev.allow_name_login then (
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by lower(name)), '[]'::jsonb)
        from people where event_id = ev.id and not is_shared) else '[]'::jsonb end);
end $$;

create or replace function public.huzas_whoami(p_key text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  who people;
  ev  events;
begin
  select * into who from people where id = find_person(p_key);
  if who.id is null then return jsonb_build_object('error', 'LINK'); end if;
  select * into ev from events where id = who.event_id;
  return jsonb_build_object('name', who.name, 'hasPin', who.pin_hash is not null,
    'isAdmin', who.is_admin, 'resetPending', who.reset_requested_at is not null,
    'pinLength', case when who.pin_hash is not null then who.pin_length end,
    'eventTitle', ev.title, 'eventCode', ev.code, 'theme', ev.theme,
    -- PIN-t először csak a személyes linkkel lehet megadni
    'needsLink', who.pin_hash is null and p_key like 'id:%'
                 and coalesce(who.pin_setup_until < now(), true));
end $$;

-- Elfelejtett PIN. A PIN csak az admin jóváhagyása után törlődik.
create or replace function public.huzas_forgot_pin(p_key text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare who people;
begin
  select * into who from people where id = find_person(p_key) for update;
  if who.id is null then return jsonb_build_object('error', 'LINK'); end if;
  if who.pin_hash is null then return jsonb_build_object('error', 'Még nincs PIN-kódod, adj meg egyet.'); end if;
  update people set reset_requested_at = coalesce(reset_requested_at, now()) where id = who.id;
  return jsonb_build_object('ok', true);
end $$;

-- Hibát nem dobunk, hanem visszaadunk, hogy a próbálkozás-számláló megmaradjon.
create or replace function public.huzas_login(p_key text, p_pin text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  who people;
  tok text;
begin
  select * into who from people where id = find_person(p_key) for update;
  if who.id is null then return jsonb_build_object('error', 'LINK'); end if;
  if who.locked_until > now() then
    return jsonb_build_object('error', 'Túl sok hibás próbálkozás. Próbáld később, vagy szólj az adminnak.');
  end if;
  if p_pin is null or p_pin !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('error', 'A PIN-kód 4–6 számjegy.');
  end if;

  if who.pin_hash is null then
    if p_key like 'id:%' and coalesce(who.pin_setup_until < now(), true) then
      return jsonb_build_object('error', 'Első alkalommal a saját meghívó linkedet nyisd meg.');
    end if;
    update people set pin_hash = crypt(p_pin, gen_salt('bf')), pin_setup_until = null where id = who.id;
  elsif who.pin_hash <> crypt(p_pin, who.pin_hash) then
    -- minden 5. hiba zárol: először 15 percre, a 15. hibától egy napra
    update people
       set failed_logins = failed_logins + 1,
           locked_until  = case when (failed_logins + 1) % 5 = 0
             then now() + case when failed_logins + 1 >= 15 then interval '24 hours' else interval '15 minutes' end end
     where id = who.id;
    return jsonb_build_object('error', 'Hibás PIN-kód.');
  end if;

  update people set failed_logins = 0, locked_until = null, reset_requested_at = null,
                    pin_length = length(p_pin) where id = who.id;
  delete from sessions where expires_at < now();
  tok := encode(gen_random_bytes(32), 'hex');
  insert into sessions values (tok, who.id, now() + interval '60 days');
  return jsonb_build_object('token', tok);
end $$;

create or replace function public.huzas_logout(p_token text) returns jsonb
language plpgsql security definer set search_path = huzas, public as $$
begin
  delete from sessions where token = p_token;
  return '{}'::jsonb;
end $$;

-- ---------- résztvevők ----------

create or replace function public.huzas_state(p_token text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
begin
  return state(auth(p_token));
end $$;

create or replace function public.huzas_change_pin(p_token text, p_old text, p_new text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  if p_new is null or p_new !~ '^[0-9]{4,6}$' then raise exception 'Az új PIN-kód 4–6 számjegy.'; end if;
  if me.pin_hash <> crypt(coalesce(p_old, ''), me.pin_hash) then raise exception 'A jelenlegi PIN-kód nem jó.'; end if;
  update people set pin_hash = crypt(p_new, gen_salt('bf')), pin_length = length(p_new) where id = me.id;
  delete from sessions where person_id = me.id and token <> p_token;
  return state(me);
end $$;

-- Fiók és minden hozzá tartozó adat törlése (Google Play: fióktörlés az appon belül).
create or replace function public.huzas_delete_me(p_token text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  perform 1 from events where id = me.event_id for update;
  if me.is_admin and not exists (select 1 from people where event_id = me.event_id and is_admin and id <> me.id)
     and exists (select 1 from people where event_id = me.event_id and not is_shared and id <> me.id) then
    raise exception 'Te vagy az egyetlen admin. Előbb tegyél meg valakit adminnak, vagy töröld az egész eseményt.';
  end if;
  if not exists (select 1 from people where event_id = me.event_id and not is_shared and id <> me.id) then
    delete from events where id = me.event_id;   -- utolsó résztvevő: az esemény is megszűnik
  else
    perform close_gap(me.id);
    delete from people where id = me.id;
  end if;
  return jsonb_build_object('deleted', true);
end $$;

create or replace function public.huzas_draw(p_token text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  -- húzáskor a teljes listát látja, az még nem „új”
  update assignments a
     set revealed_at  = coalesce(revealed_at, now()),
         seen_wish_id = coalesce(seen_wish_id,
           (select coalesce(max(id), 0) from wishes w where w.owner_id = a.receiver_id))
   where a.giver_id = me.id;
  if not found then raise exception 'A sorsolás még nem indult el.'; end if;
  return state(me);
end $$;

-- A megjelenített tételeket látottnak jelöli.
create or replace function public.huzas_seen(p_token text, p_wish bigint) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  update assignments a
     set seen_wish_id = greatest(coalesce(seen_wish_id, 0), least(p_wish,
           (select coalesce(max(id), 0) from wishes w where w.owner_id = a.receiver_id)))
   where a.giver_id = me.id and a.revealed_at is not null;
  return state(me);
end $$;

-- p_owner: null a saját lista, egyébként egy közös lista (csak admin)
create or replace function public.huzas_save_wish(
  p_token text, p_id bigint, p_owner bigint, p_title text, p_url text, p_note text,
  p_multi boolean default null,
  p_image text default null) returns jsonb  -- null: marad, '': törlés, egyébként új kép
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  me      people;
  ev      events;
  owner   bigint;
  shared  boolean := p_owner is not null;
  v_id    bigint := p_id;
  v_title text := btrim(coalesce(p_title, ''));
  v_url   text := nullif(btrim(coalesce(p_url, '')), '');
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
begin
  me := auth(p_token);
  select * into ev from events where id = me.event_id;
  if shared then
    if not me.is_admin then raise exception 'Ezt a listát csak az admin szerkesztheti.'; end if;
    select id into owner from people where id = p_owner and event_id = me.event_id and is_shared;
  else
    owner := me.id;
  end if;
  if owner is null then raise exception 'Nincs ilyen lista.'; end if;
  if length(v_title) not between 1 and 120 then raise exception 'Adj meg egy rövid megnevezést (max. 120 karakter).'; end if;
  if v_url is not null and v_url !~* '^https?://' then v_url := 'https://' || v_url; end if;
  if length(v_url) > 1000 then raise exception 'Túl hosszú a link.'; end if;
  if length(v_note) > 500 then raise exception 'A megjegyzés legfeljebb 500 karakter.'; end if;
  if p_image <> '' then
    if not ev.allow_images then raise exception 'Ebben az eseményben a képfeltöltés ki van kapcsolva.'; end if;
    if length(p_image) > 700000 or p_image !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$' then
      raise exception 'A képet nem sikerült feldolgozni (túl nagy vagy hibás).';
    end if;
  end if;

  if p_id is null then
    if (select count(*) from wishes where owner_id = owner) >= ev.wish_limit then
      raise exception 'Egy listán legfeljebb % tétel lehet.', ev.wish_limit;
    end if;
    insert into wishes (owner_id, title, url, note, multi)
    values (owner, v_title, v_url, v_note, shared and coalesce(p_multi, false))
    returning id into v_id;
  else
    perform 1 from wishes where id = p_id and owner_id = owner for update;
    if not found then raise exception 'Ez a tétel már nem létezik.'; end if;
    if p_multi = false and (select count(*) from claims where wish_id = p_id) > 1 then
      raise exception 'Ezt már többen választották, nem állítható egyszemélyesre.';
    end if;
    update wishes set title = v_title, url = v_url, note = v_note,
                      multi = shared and coalesce(p_multi, multi)
     where id = p_id;
  end if;
  if p_image = '' then
    delete from wish_images where wish_id = v_id;
  elsif p_image is not null then
    insert into wish_images (wish_id, data) values (v_id, p_image)
    on conflict (wish_id) do update set data = excluded.data, version = nextval('image_seq');
  end if;
  return state(me);
end $$;

-- A saját tételt bárki törölheti; az admin az esemény bármely tételét (moderálás).
create or replace function public.huzas_delete_wish(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  delete from wishes w using people o
   where w.id = p_id and o.id = w.owner_id and o.event_id = me.event_id
     and (w.owner_id = me.id or me.is_admin);
  return state(me);
end $$;

-- Kép csak ahhoz a tételhez kérhető, amit a kérő amúgy is lát.
create or replace function public.huzas_image(p_token text, p_wish bigint) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  return jsonb_build_object('data', (
    select i.data from wish_images i
      join wishes w on w.id = i.wish_id
      join people o on o.id = w.owner_id
     where i.wish_id = p_wish and o.event_id = me.event_id
       and (o.id = me.id or o.is_shared
            or (me.is_admin and exists (select 1 from reports r where r.wish_id = w.id))
            or exists (select 1 from assignments a
                        where a.giver_id = me.id and a.receiver_id = o.id and a.revealed_at is not null))));
end $$;

-- Az ajándékozó kipipálja, mit szerzett már be a kihúzott ember listájáról.
create or replace function public.huzas_bought(p_token text, p_wish bigint, p_bought boolean) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  if not exists (select 1 from wishes w join assignments a on a.receiver_id = w.owner_id
                  where w.id = p_wish and a.giver_id = me.id and a.revealed_at is not null) then
    raise exception 'Ez a tétel már nem létezik.';
  end if;
  if p_bought then
    insert into bought (giver_id, wish_id) values (me.id, p_wish) on conflict do nothing;
  else
    delete from bought where giver_id = me.id and wish_id = p_wish;
  end if;
  return state(me);
end $$;

-- Közös lista: listánként mindenki legfeljebb claim_limit tételt választhat; egy tételt egy ember,
-- kivéve ha az admin többek számára is megnyitotta.
create or replace function public.huzas_claim(p_token text, p_wish bigint, p_claim boolean) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  me      people;
  v_multi boolean;
  v_owner bigint;
  v_limit smallint;
begin
  me := auth(p_token);
  -- soronként zárolunk, hogy két egyszerre érkező kérés se léphesse túl a limitet
  perform 1 from people where id = me.id for update;

  if not p_claim then
    delete from claims where wish_id = p_wish and buyer_id = me.id;
    return state(me);
  end if;

  select w.multi, w.owner_id into v_multi, v_owner from wishes w join people p on p.id = w.owner_id
   where w.id = p_wish and p.is_shared and p.event_id = me.event_id
     for update of w;
  if not found then raise exception 'Ez a tétel már nem létezik.'; end if;
  if exists (select 1 from claims where wish_id = p_wish and buyer_id = me.id) then
    return state(me);
  end if;
  select claim_limit into v_limit from events where id = me.event_id;
  if (select count(*) from claims c join wishes w on w.id = c.wish_id
       where c.buyer_id = me.id and w.owner_id = v_owner) >= v_limit then
    raise exception 'Erről a listáról legfeljebb % dolgot választhatsz.', v_limit;
  end if;
  if not v_multi and exists (select 1 from claims where wish_id = p_wish) then
    raise exception 'Ezt közben valaki más már választotta.';
  end if;
  insert into claims (wish_id, buyer_id) values (p_wish, me.id);
  return state(me);
end $$;

-- Nem helyénvaló tartalom jelzése az adminoknak. Csak látható tétel jelenthető.
create or replace function public.huzas_report(p_token text, p_wish bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  me       people;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  me := auth(p_token);
  if length(v_reason) not between 1 and 300 then raise exception 'Írd le röviden, mi a gond (max. 300 karakter).'; end if;
  if not exists (
    select 1 from wishes w join people o on o.id = w.owner_id
     where w.id = p_wish and o.event_id = me.event_id and o.id <> me.id
       and (o.is_shared or exists (select 1 from assignments a
             where a.giver_id = me.id and a.receiver_id = o.id and a.revealed_at is not null))) then
    raise exception 'Ez a tétel már nem létezik.';
  end if;
  if (select count(*) from reports where reporter_id = me.id) >= 20 then
    raise exception 'Túl sok bejelentést küldtél. Szólj közvetlenül az adminnak.';
  end if;
  insert into reports (event_id, reporter_id, wish_id, reason) values (me.event_id, me.id, p_wish, v_reason);
  return state(me);
end $$;

-- ---------- admin ----------

-- Az esemény beállításai. Csak a megadott kulcsok változnak.
create or replace function public.huzas_admin_settings(p_token text, p_settings jsonb) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  me people;
  s  jsonb := coalesce(p_settings, '{}'::jsonb);
begin
  me := require_admin(p_token);
  begin
    update events set
      title            = case when s ? 'title' then btrim(s->>'title') else title end,
      theme            = case when s ? 'theme' then s->>'theme' else theme end,
      budget           = case when s ? 'budget' then nullif(btrim(s->>'budget'), '') else budget end,
      gift_date        = case when s ? 'giftDate' then nullif(s->>'giftDate', '')::date else gift_date end,
      message          = case when s ? 'message' then nullif(btrim(s->>'message'), '') else message end,
      claim_limit      = case when s ? 'claimLimit' then (s->>'claimLimit')::smallint else claim_limit end,
      wish_limit       = case when s ? 'wishLimit' then (s->>'wishLimit')::smallint else wish_limit end,
      allow_images     = case when s ? 'allowImages' then (s->>'allowImages')::boolean else allow_images end,
      allow_name_login = case when s ? 'allowNameLogin' then (s->>'allowNameLogin')::boolean else allow_name_login end
    where id = me.event_id;
  exception
    when check_violation or invalid_text_representation or invalid_datetime_format
         or datetime_field_overflow or numeric_value_out_of_range then
      raise exception 'Valamelyik beállítás érvénytelen. Ellenőrizd a megadott értékeket.';
  end;
  return state(me);
end $$;

-- Új csatlakozási kód (ha a régi rossz helyre került). A meglévő belépések megmaradnak.
create or replace function public.huzas_admin_new_code(p_token text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  loop
    begin
      update events set code = random_code() where id = me.event_id;
      exit;
    exception when unique_violation then null;
    end;
  end loop;
  return state(me);
end $$;

-- p_shared: új közös listát vesz fel résztvevő helyett
create or replace function public.huzas_admin_save_person(
  p_token text, p_id bigint, p_name text, p_partner bigint, p_is_admin boolean,
  p_shared boolean default false) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  me      people;
  target  people;
  started boolean;
  other   bigint;  -- a kiválasztott csoporttárs jelenlegi csoportja
  v_name  text := btrim(coalesce(p_name, ''));
begin
  me := require_admin(p_token);
  select draw_at is not null into started from events where id = me.event_id for update;
  if length(v_name) not between 1 and 40 then raise exception 'A név 1–40 karakter.'; end if;
  if exists (select 1 from people where event_id = me.event_id and lower(name) = lower(v_name)
                                    and id is distinct from p_id) then
    raise exception 'Már van ilyen nevű résztvevő vagy lista.';
  end if;

  if p_id is null then
    if coalesce(p_shared, false) then
      if (select count(*) from people where event_id = me.event_id and is_shared) >= 5 then
        raise exception 'Legfeljebb 5 közös lista lehet.';
      end if;
      insert into people (event_id, name, is_shared) values (me.event_id, v_name, true) returning * into target;
    else
      if started then raise exception 'Sorsolás után nem lehet új résztvevőt felvenni. Előbb töröld a sorsolást.'; end if;
      if (select count(*) from people where event_id = me.event_id and not is_shared) >= 100 then
        raise exception 'Egy eseményben legfeljebb 100 résztvevő lehet.';
      end if;
      insert into people (event_id, name) values (me.event_id, v_name) returning * into target;
    end if;
  else
    select * into target from people where id = p_id and event_id = me.event_id;
    if target.id is null then raise exception 'Nincs ilyen résztvevő.'; end if;
  end if;

  if target.is_shared then
    update people set name = v_name where id = target.id;
  else
    if target.id = me.id and not coalesce(p_is_admin, false) then
      raise exception 'A saját admin jogodat nem veheted el.';
    end if;
    -- p_partner: akivel egy csoportba kerül (üresen: kilép a csoportból)
    select group_id into other from people where id = p_partner and event_id = me.event_id;
    if (p_partner is null and target.group_id is not null)
       or (p_partner is not null and (target.group_id is null or other is distinct from target.group_id)) then
      if started then raise exception 'Csoportot csak sorsolás előtt lehet módosítani.'; end if;
      if p_partner = target.id or (p_partner is not null and not exists
           (select 1 from people where id = p_partner and event_id = me.event_id and not is_shared)) then
        raise exception 'Érvénytelen csoporttárs.';
      end if;
      if p_partner is not null and other is null then
        other := nextval('group_seq');
        update people set group_id = other where id = p_partner;
      end if;
      update people set group_id = other where id = target.id;
      -- egyfős csoportnak nincs értelme
      update people set group_id = null where event_id = me.event_id and group_id in
        (select group_id from people where event_id = me.event_id and group_id is not null
          group by group_id having count(*) < 2);
    end if;
    update people set name = v_name, is_admin = coalesce(p_is_admin, false) where id = target.id;
  end if;
  select * into me from people where id = me.id;
  return state(me);
end $$;

-- Sorsolás után is törölhető (pl. kérésre); a húzás lánca ilyenkor bezárul.
create or replace function public.huzas_admin_delete_person(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  if p_id = me.id then raise exception 'Magadat a Fiókom résznél törölheted.'; end if;
  perform 1 from events where id = me.event_id for update;
  if not exists (select 1 from people where id = p_id and event_id = me.event_id) then
    raise exception 'Nincs ilyen résztvevő.';
  end if;
  perform close_gap(p_id);
  delete from people where id = p_id;
  return state(me);
end $$;

create or replace function public.huzas_admin_reset_pin(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  if p_id = me.id then raise exception 'A saját PIN-kódodat itt nem törölheted.'; end if;
  update people set pin_hash = null, failed_logins = 0, locked_until = null,
                    reset_requested_at = null, pin_setup_until = now() + interval '3 days'
   where id = p_id and event_id = me.event_id and not is_shared;
  delete from sessions s using people p where s.person_id = p.id and p.id = p_id and p.event_id = me.event_id;
  return state(me);
end $$;

create or replace function public.huzas_admin_reject_reset(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  update people set reset_requested_at = null where id = p_id and event_id = me.event_id;
  return state(me);
end $$;

-- Új meghívó link (ha a régi rossz helyre került). A régi link és a belépések megszűnnek.
create or replace function public.huzas_admin_new_link(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  update people set link_key = replace(gen_random_uuid()::text, '-', '')
   where id = p_id and event_id = me.event_id and not is_shared;
  delete from sessions s using people p
   where s.person_id = p.id and p.id = p_id and p.event_id = me.event_id and s.token <> p_token;
  select * into me from people where id = me.id;
  return state(me);
end $$;

create or replace function public.huzas_admin_dismiss_report(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  delete from reports where id = p_id and event_id = me.event_id;
  return state(me);
end $$;

-- Az egész sorsolás egyszerre készül el, így senki nem maradhat a végén pár nélkül.
-- A "húzás" gomb mindenkinek csak a saját eredményét fedi fel.
create or replace function public.huzas_admin_start_draw(p_token text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  me        people;
  givers    bigint[];
  receivers bigint[];
  attempt   int;
begin
  me := require_admin(p_token);
  perform 1 from events where id = me.event_id and draw_at is null for update;
  if not found then raise exception 'A sorsolás már elindult.'; end if;

  select array_agg(id order by id) into givers from people where event_id = me.event_id and not is_shared;
  if coalesce(cardinality(givers), 0) < 3 then raise exception 'A sorsoláshoz legalább 3 résztvevő kell.'; end if;

  for attempt in 1..5000 loop
    select array_agg(id order by gen_random_uuid()) into receivers
      from people where event_id = me.event_id and not is_shared;
    if not exists (
      select 1 from unnest(givers, receivers) as pair(g, r)
        join people p on p.id = pair.g
        join people t on t.id = pair.r
       where pair.g = pair.r or p.group_id = t.group_id
    ) then
      insert into assignments (giver_id, receiver_id)
        select g, r from unnest(givers, receivers) as pair(g, r);
      update events set draw_at = now() where id = me.event_id;
      return state(me);
    end if;
  end loop;
  raise exception 'Ezekkel a kizárásokkal nem lehet sorsolni.';
end $$;

create or replace function public.huzas_admin_reset_draw(p_token text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  delete from bought b using people p where p.id = b.giver_id and p.event_id = me.event_id;
  delete from assignments a using people p where p.id = a.giver_id and p.event_id = me.event_id;
  update events set draw_at = null where id = me.event_id;
  return state(me);
end $$;

-- Az esemény és minden adata végleges törlése.
create or replace function public.huzas_admin_delete_event(p_token text, p_title text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare
  me people;
  ev events;
begin
  me := require_admin(p_token);
  select * into ev from events where id = me.event_id;
  if btrim(coalesce(p_title, '')) <> ev.title then
    raise exception 'A megerősítéshez pontosan az esemény nevét írd be.';
  end if;
  delete from events where id = ev.id;
  return jsonb_build_object('deleted', true);
end $$;

-- ---------- karbantartás (csak a service_role, pl. pg_cron) ----------

-- Az adatvédelmi tájékoztatóban vállalt megőrzés: 13 hónap tétlenség után minden adat törlődik.
create or replace function public.huzas_cleanup() returns int
language plpgsql security definer set search_path = huzas, public as $$
declare n int;
begin
  delete from events where last_active_at < now() - interval '13 months';
  get diagnostics n = row_count;
  delete from sessions where expires_at < now();
  delete from creations where created_at < now() - interval '1 day';
  return n;
end $$;

-- ---------- jogosultságok ----------

revoke execute on all functions in schema huzas from public;
revoke execute on function public.huzas_cleanup() from public, anon, authenticated;
grant execute on function public.huzas_cleanup() to service_role;
grant execute on function
  public.huzas_create_event(text, text, text),
  public.huzas_event(text),
  public.huzas_whoami(text),
  public.huzas_login(text, text),
  public.huzas_logout(text),
  public.huzas_forgot_pin(text),
  public.huzas_state(text),
  public.huzas_change_pin(text, text, text),
  public.huzas_delete_me(text),
  public.huzas_draw(text),
  public.huzas_seen(text, bigint),
  public.huzas_save_wish(text, bigint, bigint, text, text, text, boolean, text),
  public.huzas_delete_wish(text, bigint),
  public.huzas_image(text, bigint),
  public.huzas_bought(text, bigint, boolean),
  public.huzas_claim(text, bigint, boolean),
  public.huzas_report(text, bigint, text),
  public.huzas_admin_settings(text, jsonb),
  public.huzas_admin_new_code(text),
  public.huzas_admin_save_person(text, bigint, text, bigint, boolean, boolean),
  public.huzas_admin_delete_person(text, bigint),
  public.huzas_admin_reset_pin(text, bigint),
  public.huzas_admin_reject_reset(text, bigint),
  public.huzas_admin_new_link(text, bigint),
  public.huzas_admin_dismiss_report(text, bigint),
  public.huzas_admin_start_draw(text),
  public.huzas_admin_reset_draw(text),
  public.huzas_admin_delete_event(text, text)
to anon;

notify pgrst, 'reload schema';
