-- Családi karácsonyi húzás – adatbázis
-- Minden tábla a "karacsony" sémában van, amit a Supabase API nem lát.
-- A böngésző kizárólag a public.kari_* függvényeket hívhatja.
-- Egy meglévő Supabase projektben is futtatható, mást nem érint.

create extension if not exists pgcrypto with schema extensions;
create schema if not exists karacsony;

create table if not exists karacsony.settings (
  id           boolean primary key default true check (id),
  draw_at      timestamptz
);

create table if not exists karacsony.people (
  id            bigint generated always as identity primary key,
  name          text not null unique check (length(btrim(name)) between 1 and 40),
  is_baby       boolean not null default false,
  is_admin      boolean not null default false,
  partner_id    bigint references karacsony.people(id) on delete set null,
  pin_hash      text,
  failed_logins int not null default 0,
  locked_until  timestamptz
);

-- mindenkinek saját, kitalálhatatlan meghívó linkje van
alter table karacsony.people
  add column if not exists link_key text not null unique default replace(gen_random_uuid()::text, '-', '');

-- elfelejtett PIN: a kérés az admin jóváhagyására vár
alter table karacsony.people
  add column if not exists reset_requested_at timestamptz,
  add column if not exists reset_notified_at  timestamptz;

create table if not exists karacsony.sessions (
  token      text primary key,
  person_id  bigint not null references karacsony.people(id) on delete cascade,
  expires_at timestamptz not null
);

create table if not exists karacsony.wishes (
  id         bigint generated always as identity primary key,
  owner_id   bigint not null references karacsony.people(id) on delete cascade,
  title      text not null check (length(btrim(title)) between 1 and 120),
  url        text check (url is null or (url ~* '^https?://' and length(url) <= 1000)),
  note       text check (note is null or length(note) <= 500),
  created_at timestamptz not null default now()
);

-- A baba listájának foglalásai: egy tétel csak egyszer foglalható
create table if not exists karacsony.claims (
  wish_id  bigint primary key references karacsony.wishes(id) on delete cascade,
  buyer_id bigint not null references karacsony.people(id) on delete cascade
);

create table if not exists karacsony.assignments (
  giver_id    bigint primary key references karacsony.people(id) on delete cascade,
  receiver_id bigint not null unique references karacsony.people(id) on delete cascade,
  revealed_at timestamptz,
  check (giver_id <> receiver_id)
);

-- az e-mail értesítő (Google Apps Script) webcíme, az admin felületen adható meg
alter table karacsony.settings add column if not exists notify_url text;

-- a kimenő HTTP hívásokhoz (Supabase-en elérhető); nélküle csak az e-mail marad el
do $$ begin
  create extension if not exists pg_net;
exception when others then
  raise notice 'A pg_net nem elérhető, e-mail értesítés nem lesz.';
end $$;

-- korábbi verzió (közös családi kód) eltakarítása
alter table karacsony.settings drop column if exists family_code;
drop function if exists public.kari_members(text);
drop function if exists public.kari_login(text, bigint, text);
drop function if exists public.kari_admin_set_code(text, text);
insert into karacsony.settings default values on conflict (id) do nothing;

alter table karacsony.settings    enable row level security;
alter table karacsony.people      enable row level security;
alter table karacsony.sessions    enable row level security;
alter table karacsony.wishes      enable row level security;
alter table karacsony.claims      enable row level security;
alter table karacsony.assignments enable row level security;
revoke all on schema karacsony from public;

-- ---------- belső segédfüggvények ----------

create or replace function karacsony.auth(p_token text) returns karacsony.people
language plpgsql set search_path = karacsony, public, extensions as $$
declare me karacsony.people;
begin
  select p.* into me from sessions s join people p on p.id = s.person_id
   where s.token = p_token and s.expires_at > now();
  if me.id is null then raise exception 'SESSION'; end if;
  return me;
end $$;

create or replace function karacsony.require_admin(p_token text) returns karacsony.people
language plpgsql set search_path = karacsony, public, extensions as $$
declare me karacsony.people;
begin
  me := auth(p_token);
  if not me.is_admin then raise exception 'Ehhez admin jogosultság kell.'; end if;
  return me;
end $$;

create or replace function karacsony.wishes_json(p_owner bigint) returns jsonb
language sql stable set search_path = karacsony, public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'title', title, 'url', url, 'note', note) order by id), '[]'::jsonb)
    from wishes where owner_id = p_owner
$$;

-- Amit a bejelentkezett ember láthat. Mások húzása és a foglalók neve soha nem kerül ki.
create or replace function karacsony.state(me karacsony.people) returns jsonb
language plpgsql set search_path = karacsony, public as $$
declare
  cfg    settings;
  mine   assignments;
  baby   people;
  result jsonb;
begin
  select * into cfg from settings;
  select * into mine from assignments where giver_id = me.id;
  select * into baby from people where is_baby order by id limit 1;

  result := jsonb_build_object(
    'me', jsonb_build_object('id', me.id, 'name', me.name, 'isAdmin', me.is_admin),
    'drawStarted', cfg.draw_at is not null,
    'inDraw', mine.giver_id is not null,
    'myWishes', wishes_json(me.id),
    'target', null,
    'baby', null
  );

  if mine.revealed_at is not null then
    result := jsonb_set(result, '{target}', (
      select jsonb_build_object('name', name, 'wishes', wishes_json(id))
        from people where id = mine.receiver_id));
  end if;

  if baby.id is not null then
    result := jsonb_set(result, '{baby}', jsonb_build_object(
      'id', baby.id,
      'name', baby.name,
      'myCount', (select count(*) from claims where buyer_id = me.id),
      'maxCount', 2,
      'wishes', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id', w.id, 'title', w.title, 'url', w.url, 'note', w.note,
                 'claimed', c.wish_id is not null,
                 'mine', coalesce(c.buyer_id = me.id, false)) order by w.id), '[]'::jsonb)
          from wishes w left join claims c on c.wish_id = w.id
         where w.owner_id = baby.id)
    ));
  end if;

  if me.is_admin then
    result := result || jsonb_build_object('admin', jsonb_build_object(
      'notifySet', cfg.notify_url is not null,
      'people', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id', p.id, 'name', p.name, 'isAdmin', p.is_admin, 'isBaby', p.is_baby,
                 'partnerId', p.partner_id, 'hasPin', p.pin_hash is not null,
                 'linkKey', case when not p.is_baby then p.link_key end,
                 'resetRequested', p.reset_requested_at is not null,
                 'wishCount', (select count(*) from wishes w where w.owner_id = p.id),
                 'hasDrawn', exists (select 1 from assignments a
                                      where a.giver_id = p.id and a.revealed_at is not null)
               ) order by p.is_baby, p.name), '[]'::jsonb)
          from people p)
    ));
  end if;

  return result;
end $$;

-- E-mail kérése a Google Apps Script értesítőtől. Ha nem sikerül, a művelet attól még lefut.
create or replace function karacsony.notify(p_payload jsonb) returns boolean
language plpgsql set search_path = karacsony, public as $$
declare v_url text;
begin
  select notify_url into v_url from settings;
  if v_url is null then return false; end if;
  perform net.http_post(url => v_url, body => p_payload);
  return true;
exception when others then
  raise warning 'Az értesítés nem ment el: %', sqlerrm;
  return false;
end $$;

-- ---------- belépés ----------

create or replace function public.kari_whoami(p_key text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare who people;
begin
  select * into who from people where link_key = p_key and not is_baby;
  if who.id is null then return jsonb_build_object('error', 'LINK'); end if;
  return jsonb_build_object('name', who.name, 'hasPin', who.pin_hash is not null,
    'isAdmin', who.is_admin, 'resetPending', who.reset_requested_at is not null);
end $$;

-- Elfelejtett PIN. A PIN csak az admin jóváhagyása után törlődik.
create or replace function public.kari_forgot_pin(p_key text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare who people;
begin
  select * into who from people where link_key = p_key and not is_baby for update;
  if who.id is null then return jsonb_build_object('error', 'LINK'); end if;
  if who.pin_hash is null then return jsonb_build_object('error', 'Még nincs PIN-kódod, adj meg egyet.'); end if;

  update people set reset_requested_at = coalesce(reset_requested_at, now()) where id = who.id;
  -- óránként legfeljebb egy e-mail emberenként
  if who.reset_notified_at is null or who.reset_notified_at < now() - interval '1 hour' then
    if notify(jsonb_build_object('name', who.name, 'isAdmin', who.is_admin)) then
      update people set reset_notified_at = now() where id = who.id;
    end if;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Hibát nem dobunk, hanem visszaadunk, hogy a próbálkozás-számláló megmaradjon.
create or replace function public.kari_login(p_key text, p_pin text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare
  who   people;
  tok   text;
begin
  select * into who from people where link_key = p_key and not is_baby for update;
  if who.id is null then return jsonb_build_object('error', 'LINK'); end if;
  if who.locked_until > now() then
    return jsonb_build_object('error', 'Túl sok hibás próbálkozás. Várj 15 percet.');
  end if;
  if p_pin is null or p_pin !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('error', 'A PIN-kód 4–6 számjegy.');
  end if;

  if who.pin_hash is null then
    update people set pin_hash = crypt(p_pin, gen_salt('bf')) where id = who.id;
  elsif who.pin_hash <> crypt(p_pin, who.pin_hash) then
    update people
       set failed_logins = case when failed_logins >= 4 then 0 else failed_logins + 1 end,
           locked_until  = case when failed_logins >= 4 then now() + interval '15 minutes' end
     where id = who.id;
    return jsonb_build_object('error', 'Hibás PIN-kód.');
  end if;

  -- sikeres belépés: a korábbi PIN-kérés tárgytalan
  update people set failed_logins = 0, locked_until = null, reset_requested_at = null where id = who.id;
  delete from sessions where expires_at < now();
  tok := encode(gen_random_bytes(32), 'hex');
  insert into sessions values (tok, who.id, now() + interval '60 days');
  return jsonb_build_object('token', tok);
end $$;

create or replace function public.kari_logout(p_token text) returns jsonb
language plpgsql security definer set search_path = karacsony, public as $$
begin
  delete from sessions where token = p_token;
  return '{}'::jsonb;
end $$;

-- ---------- családtagok ----------

create or replace function public.kari_state(p_token text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
begin
  return state(auth(p_token));
end $$;

create or replace function public.kari_draw(p_token text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  update assignments set revealed_at = coalesce(revealed_at, now()) where giver_id = me.id;
  if not found then raise exception 'A sorsolás még nem indult el.'; end if;
  return state(me);
end $$;

create or replace function public.kari_save_wish(
  p_token text, p_id bigint, p_for_baby boolean, p_title text, p_url text, p_note text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare
  me    people;
  owner bigint;
  v_title text := btrim(coalesce(p_title, ''));
  v_url   text := nullif(btrim(coalesce(p_url, '')), '');
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
begin
  me := auth(p_token);
  if p_for_baby then
    if not me.is_admin then raise exception 'Ezt a listát csak az admin szerkesztheti.'; end if;
    select id into owner from people where is_baby order by id limit 1;
  else
    owner := me.id;
  end if;
  if owner is null then raise exception 'Nincs ilyen lista.'; end if;
  if length(v_title) not between 1 and 120 then raise exception 'Adj meg egy rövid megnevezést (max. 120 karakter).'; end if;
  if v_url is not null and v_url !~* '^https?://' then v_url := 'https://' || v_url; end if;
  if length(v_url) > 1000 then raise exception 'Túl hosszú a link.'; end if;
  if length(v_note) > 500 then raise exception 'A megjegyzés legfeljebb 500 karakter.'; end if;

  if p_id is null then
    if (select count(*) from wishes where owner_id = owner) >= 50 then
      raise exception 'Egy listán legfeljebb 50 tétel lehet.';
    end if;
    insert into wishes (owner_id, title, url, note) values (owner, v_title, v_url, v_note);
  else
    update wishes set title = v_title, url = v_url, note = v_note
     where id = p_id and owner_id = owner;
    if not found then raise exception 'Ez a tétel már nem létezik.'; end if;
  end if;
  return state(me);
end $$;

create or replace function public.kari_delete_wish(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  delete from wishes w
   where w.id = p_id
     and (w.owner_id = me.id
          or (me.is_admin and exists (select 1 from people p where p.id = w.owner_id and p.is_baby)));
  return state(me);
end $$;

-- A baba listája: egy tételt egy ember vehet meg, egy ember legfeljebb kettőt.
create or replace function public.kari_claim(p_token text, p_wish bigint, p_claim boolean) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  -- soronként zárolunk, hogy két egyszerre érkező kérés se léphesse túl a limitet
  perform 1 from people where id = me.id for update;

  if not p_claim then
    delete from claims where wish_id = p_wish and buyer_id = me.id;
    return state(me);
  end if;

  if not exists (select 1 from wishes w join people p on p.id = w.owner_id
                  where w.id = p_wish and p.is_baby) then
    raise exception 'Ez a tétel már nem létezik.';
  end if;
  if exists (select 1 from claims where wish_id = p_wish and buyer_id = me.id) then
    return state(me);
  end if;
  if (select count(*) from claims where buyer_id = me.id) >= 2 then
    raise exception 'Legfeljebb 2 dolgot választhatsz.';
  end if;
  insert into claims values (p_wish, me.id) on conflict (wish_id) do nothing;
  if not found then raise exception 'Ezt közben valaki más már lefoglalta.'; end if;
  return state(me);
end $$;

-- ---------- admin ----------

create or replace function public.kari_admin_save_person(
  p_token text, p_id bigint, p_name text, p_partner bigint, p_is_admin boolean) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare
  me      people;
  target  people;
  started boolean;
  v_name  text := btrim(coalesce(p_name, ''));
begin
  me := require_admin(p_token);
  select draw_at is not null into started from settings for update;
  if length(v_name) not between 1 and 40 then raise exception 'A név 1–40 karakter.'; end if;
  if exists (select 1 from people where lower(name) = lower(v_name) and id is distinct from p_id) then
    raise exception 'Már van ilyen nevű családtag.';
  end if;

  if p_id is null then
    if started then raise exception 'Sorsolás után nem lehet új embert felvenni. Előbb töröld a sorsolást.'; end if;
    insert into people (name) values (v_name) returning * into target;
  else
    select * into target from people where id = p_id;
    if target.id is null then raise exception 'Nincs ilyen családtag.'; end if;
  end if;

  if target.is_baby then
    update people set name = v_name where id = target.id;
  else
    if target.id = me.id and not coalesce(p_is_admin, false) then
      raise exception 'A saját admin jogodat nem veheted el.';
    end if;
    if p_partner is distinct from target.partner_id then
      if started then raise exception 'Párt csak sorsolás előtt lehet módosítani.'; end if;
      if p_partner = target.id or (p_partner is not null and not exists
           (select 1 from people where id = p_partner and not is_baby)) then
        raise exception 'Érvénytelen pár.';
      end if;
      update people set partner_id = null where partner_id in (target.id, p_partner);
      update people set partner_id = p_partner where id = target.id;
      update people set partner_id = target.id where id = p_partner;
    end if;
    update people set name = v_name, is_admin = coalesce(p_is_admin, false) where id = target.id;
  end if;
  select * into me from people where id = me.id;
  return state(me);
end $$;

create or replace function public.kari_admin_delete_person(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  if exists (select 1 from settings where draw_at is not null) then
    raise exception 'Sorsolás után nem lehet törölni. Előbb töröld a sorsolást.';
  end if;
  if p_id = me.id then raise exception 'Magadat nem törölheted.'; end if;
  delete from people where id = p_id and not is_baby;
  return state(me);
end $$;

create or replace function public.kari_admin_reset_pin(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  if p_id = me.id then raise exception 'A saját PIN-kódodat itt nem törölheted.'; end if;
  update people set pin_hash = null, failed_logins = 0, locked_until = null,
                    reset_requested_at = null, reset_notified_at = null
   where id = p_id;
  delete from sessions where person_id = p_id;
  return state(me);
end $$;

create or replace function public.kari_admin_reject_reset(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  update people set reset_requested_at = null where id = p_id;
  return state(me);
end $$;

-- Csak Google Apps Script cím adható meg, hogy a szerver ne legyen bárhová irányítható.
create or replace function public.kari_admin_set_notify(p_token text, p_url text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare
  me    people;
  v_url text := nullif(btrim(coalesce(p_url, '')), '');
begin
  me := require_admin(p_token);
  if v_url is not null and v_url !~ '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec$' then
    raise exception 'A cím https://script.google.com/macros/s/…/exec alakú legyen.';
  end if;
  update settings set notify_url = v_url where true;
  return state(me);
end $$;

create or replace function public.kari_admin_test_notify(p_token text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  if not notify(jsonb_build_object('name', me.name, 'test', true)) then
    raise exception 'Nem sikerült elküldeni. Meg van adva az értesítő címe?';
  end if;
  return state(me);
end $$;

-- Új meghívó link (ha a régi rossz helyre került). A régi link és a belépések megszűnnek.
create or replace function public.kari_admin_new_link(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  update people set link_key = replace(gen_random_uuid()::text, '-', '') where id = p_id and not is_baby;
  delete from sessions where person_id = p_id and token <> p_token;
  select * into me from people where id = me.id;
  return state(me);
end $$;

-- Az egész sorsolás egyszerre készül el, így senki nem maradhat a végén pár nélkül.
-- A "húzás" gomb mindenkinek csak a saját eredményét fedi fel.
create or replace function public.kari_admin_start_draw(p_token text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare
  me        people;
  givers    bigint[];
  receivers bigint[];
  attempt   int;
begin
  me := require_admin(p_token);
  perform 1 from settings where draw_at is null for update;
  if not found then raise exception 'A sorsolás már elindult.'; end if;

  select array_agg(id order by id) into givers from people where not is_baby;
  if coalesce(cardinality(givers), 0) < 3 then raise exception 'A sorsoláshoz legalább 3 ember kell.'; end if;

  for attempt in 1..5000 loop
    select array_agg(id order by gen_random_uuid()) into receivers from people where not is_baby;
    if not exists (
      select 1 from unnest(givers, receivers) as pair(g, r)
        join people p on p.id = pair.g
       where pair.g = pair.r or p.partner_id = pair.r
    ) then
      insert into assignments (giver_id, receiver_id)
        select g, r from unnest(givers, receivers) as pair(g, r);
      update settings set draw_at = now();
      return state(me);
    end if;
  end loop;
  raise exception 'Ezekkel a kizárásokkal nem lehet sorsolni.';
end $$;

create or replace function public.kari_admin_reset_draw(p_token text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := require_admin(p_token);
  delete from assignments where true;
  update settings set draw_at = null where true;
  return state(me);
end $$;

-- ---------- jogosultságok ----------

revoke execute on all functions in schema karacsony from public;
grant execute on function
  public.kari_whoami(text),
  public.kari_login(text, text),
  public.kari_logout(text),
  public.kari_state(text),
  public.kari_draw(text),
  public.kari_save_wish(text, bigint, boolean, text, text, text),
  public.kari_delete_wish(text, bigint),
  public.kari_claim(text, bigint, boolean),
  public.kari_admin_save_person(text, bigint, text, bigint, boolean),
  public.kari_admin_delete_person(text, bigint),
  public.kari_admin_reset_pin(text, bigint),
  public.kari_admin_new_link(text, bigint),
  public.kari_forgot_pin(text),
  public.kari_admin_reject_reset(text, bigint),
  public.kari_admin_set_notify(text, text),
  public.kari_admin_test_notify(text),
  public.kari_admin_start_draw(text),
  public.kari_admin_reset_draw(text)
to anon;

notify pgrst, 'reload schema';
