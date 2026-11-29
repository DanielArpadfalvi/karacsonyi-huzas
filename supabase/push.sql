-- Push értesítések. A schema.sql után kell lefuttatni (többször is futtatható).
-- A küldést a supabase/functions/kari-push Edge Function végzi.

-- a kimenő HTTP hívásokhoz; nélküle csak a push marad el
do $$ begin
  create extension if not exists pg_net;
exception when others then
  raise notice 'A pg_net nem elérhető, push értesítés nem lesz.';
end $$;

alter table karacsony.settings
  add column if not exists vapid_public  text,
  add column if not exists vapid_private text,  -- csak a service_role olvashatja ki
  add column if not exists push_url      text,  -- a kari-push függvény címe
  add column if not exists push_auth     text;  -- a projekt nyilvános (anon) kulcsa

create table if not exists karacsony.push_subscriptions (
  endpoint   text primary key,
  person_id  bigint not null references karacsony.people(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create table if not exists karacsony.push_queue (
  person_id bigint not null references karacsony.people(id) on delete cascade,
  kind      text not null check (kind in ('wish', 'pin', 'test')),
  pending   boolean not null default true,
  sent_at   timestamptz,
  primary key (person_id, kind)
);
alter table karacsony.push_subscriptions enable row level security;
alter table karacsony.push_queue         enable row level security;

-- Sorba állít és szól a küldőnek. Azonos fajtából 10 percenként legfeljebb egy megy.
-- Hiba esetén sem akaszthatja meg az eredeti műveletet.
create or replace function karacsony.enqueue_push(p_person bigint, p_kind text) returns void
language plpgsql set search_path = karacsony, public as $$
declare cfg settings;
begin
  if not exists (select 1 from push_subscriptions where person_id = p_person) then return; end if;
  insert into push_queue (person_id, kind) values (p_person, p_kind)
  on conflict (person_id, kind) do update set pending = true
   where push_queue.sent_at is null or push_queue.sent_at < now() - interval '10 minutes'
      or excluded.kind = 'test';
  if not found then return; end if;
  select * into cfg from settings;
  if cfg.push_url is not null then
    perform net.http_post(url => cfg.push_url, body => '{}'::jsonb,
      headers => jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || cfg.push_auth));
  end if;
exception when others then
  raise warning 'A push értesítés nem indult el: %', sqlerrm;
end $$;

-- új kívánság → az ajándékozó (ha már húzott) értesítést kap
create or replace function karacsony.wish_added() returns trigger
language plpgsql security definer set search_path = karacsony, public as $$
begin
  perform enqueue_push(a.giver_id, 'wish') from assignments a
   where a.receiver_id = new.owner_id and a.revealed_at is not null;
  return null;
end $$;
drop trigger if exists wish_added on karacsony.wishes;
create trigger wish_added after insert on karacsony.wishes
  for each row execute function karacsony.wish_added();

-- új PIN-kérés → az adminok értesítést kapnak
create or replace function karacsony.reset_requested() returns trigger
language plpgsql security definer set search_path = karacsony, public as $$
begin
  perform enqueue_push(p.id, 'pin') from people p where p.is_admin and p.id <> new.id;
  return null;
end $$;
drop trigger if exists reset_requested on karacsony.people;
create trigger reset_requested after update of reset_requested_at on karacsony.people
  for each row when (old.reset_requested_at is null and new.reset_requested_at is not null)
  execute function karacsony.reset_requested();

-- törölt PIN vagy új link: a korábbi eszközök nem kapnak több értesítést
create or replace function karacsony.forget_devices() returns trigger
language plpgsql security definer set search_path = karacsony, public as $$
begin
  delete from push_subscriptions where person_id = new.id;
  return null;
end $$;
drop trigger if exists forget_devices on karacsony.people;
create trigger forget_devices after update of pin_hash, link_key on karacsony.people
  for each row when (new.link_key <> old.link_key or (old.pin_hash is not null and new.pin_hash is null))
  execute function karacsony.forget_devices();

-- ---------- a böngésző hívja ----------

create or replace function public.kari_push_key() returns jsonb
language sql stable security definer set search_path = karacsony, public as $$
  select jsonb_build_object('key', (select vapid_public from settings))
$$;

create or replace function public.kari_push_subscribe(p_token text, p_endpoint text, p_p256dh text, p_auth text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  -- csak ismert push szolgáltatás, hogy a küldő ne legyen bárhová irányítható
  if p_endpoint is null or length(p_endpoint) > 1000 or p_endpoint !~
     '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)/' then
    raise exception 'Ez a böngésző értesítési szolgáltatása nem támogatott.';
  end if;
  if coalesce(length(p_p256dh), 0) not between 1 and 200 or coalesce(length(p_auth), 0) not between 1 and 100 then
    raise exception 'Hibás feliratkozás.';
  end if;
  insert into push_subscriptions (endpoint, person_id, p256dh, auth) values (p_endpoint, me.id, p_p256dh, p_auth)
  on conflict (endpoint) do update set person_id = me.id, p256dh = excluded.p256dh, auth = excluded.auth;
  -- emberenként a 6 legutóbbi eszköz marad
  delete from push_subscriptions where person_id = me.id and endpoint not in
    (select endpoint from push_subscriptions where person_id = me.id order by created_at desc, endpoint limit 6);
  return '{}'::jsonb;
end $$;

create or replace function public.kari_push_unsubscribe(p_token text, p_endpoint text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  delete from push_subscriptions where endpoint = p_endpoint and person_id = me.id;
  return '{}'::jsonb;
end $$;

create or replace function public.kari_push_test(p_token text) returns jsonb
language plpgsql security definer set search_path = karacsony, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  perform enqueue_push(me.id, 'test');
  return '{}'::jsonb;
end $$;

-- ---------- csak a küldő függvény (service_role) hívhatja ----------

create or replace function public.kari_push_init(p_public text, p_private text) returns void
language sql security definer set search_path = karacsony, public as $$
  update settings set vapid_public = p_public, vapid_private = p_private where vapid_private is null
$$;

-- Kiveszi a sorból a küldendőket. A szövegek szándékosan nem árulnak el neveket és tárgyakat.
create or replace function public.kari_push_take() returns jsonb
language plpgsql security definer set search_path = karacsony, public as $$
declare
  cfg  settings;
  jobs jsonb;
begin
  select * into cfg from settings;
  if cfg.vapid_private is null then
    return jsonb_build_object('vapid', null, 'jobs', '[]'::jsonb);
  end if;
  with taken as (
    update push_queue set pending = false, sent_at = now() where pending returning person_id, kind
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'tag', t.kind,
           'title', 'Karácsonyi húzás',
           'body', case t.kind
                     when 'wish' then '🎁 Akit ajándékozol, új kívánságot vett fel.'
                     when 'pin'  then '🔑 PIN-törlési kérés érkezett.'
                     else '🔔 Az értesítések működnek.' end)), '[]'::jsonb)
    into jobs
    from taken t join push_subscriptions s on s.person_id = t.person_id;
  return jsonb_build_object('vapid', jsonb_build_object('public', cfg.vapid_public, 'private', cfg.vapid_private), 'jobs', jobs);
end $$;

create or replace function public.kari_push_gone(p_endpoint text) returns void
language sql security definer set search_path = karacsony, public as $$
  delete from push_subscriptions where endpoint = p_endpoint
$$;

-- ---------- jogosultságok ----------

revoke execute on all functions in schema karacsony from public;
revoke execute on function public.kari_push_init(text, text), public.kari_push_take(), public.kari_push_gone(text)
  from public, anon, authenticated;
grant execute on function public.kari_push_init(text, text), public.kari_push_take(), public.kari_push_gone(text)
  to service_role;
grant execute on function public.kari_push_key(), public.kari_push_subscribe(text, text, text, text),
  public.kari_push_unsubscribe(text, text), public.kari_push_test(text)
  to anon;

notify pgrst, 'reload schema';
