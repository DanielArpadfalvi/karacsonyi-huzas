-- Push értesítések. A schema.sql után kell lefuttatni (többször is futtatható).
-- A küldést a supabase/functions/huzas-push Edge Function végzi.

-- a kimenő HTTP hívásokhoz; nélküle csak a push marad el
do $$ begin
  create extension if not exists pg_net;
exception when others then
  raise notice 'A pg_net nem elérhető, push értesítés nem lesz.';
end $$;

create table if not exists huzas.push_config (
  id            boolean primary key default true check (id),
  vapid_public  text,
  vapid_private text,  -- csak a service_role olvashatja ki
  push_url      text,  -- a huzas-push függvény címe
  push_auth     text   -- a projekt nyilvános (anon) kulcsa
);
insert into huzas.push_config default values on conflict (id) do nothing;
alter table huzas.push_config enable row level security;

create table if not exists huzas.push_subscriptions (
  endpoint   text primary key,
  person_id  bigint not null references huzas.people(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create table if not exists huzas.push_queue (
  person_id bigint not null references huzas.people(id) on delete cascade,
  kind      text not null check (kind in ('wish', 'pin', 'report', 'test')),
  pending   boolean not null default true,
  sent_at   timestamptz,
  primary key (person_id, kind)
);
alter table huzas.push_subscriptions enable row level security;
alter table huzas.push_queue         enable row level security;

-- Sorba állít és szól a küldőnek. Azonos fajtából 10 percenként legfeljebb egy megy.
-- Hiba esetén sem akaszthatja meg az eredeti műveletet.
create or replace function huzas.enqueue_push(p_person bigint, p_kind text) returns void
language plpgsql set search_path = huzas, public as $$
declare cfg push_config;
begin
  if not exists (select 1 from push_subscriptions where person_id = p_person) then return; end if;
  insert into push_queue (person_id, kind) values (p_person, p_kind)
  on conflict (person_id, kind) do update set pending = true
   where push_queue.sent_at is null or push_queue.sent_at < now() - interval '10 minutes'
      or excluded.kind = 'test';
  if not found then return; end if;
  select * into cfg from push_config;
  if cfg.push_url is not null then
    perform net.http_post(url => cfg.push_url, body => '{}'::jsonb,
      headers => jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || cfg.push_auth));
  end if;
exception when others then
  raise warning 'A push értesítés nem indult el: %', sqlerrm;
end $$;

-- új kívánság → az ajándékozó (ha már húzott) értesítést kap
create or replace function huzas.wish_added() returns trigger
language plpgsql security definer set search_path = huzas, public as $$
begin
  perform enqueue_push(a.giver_id, 'wish') from assignments a
   where a.receiver_id = new.owner_id and a.revealed_at is not null;
  return null;
end $$;
drop trigger if exists wish_added on huzas.wishes;
create trigger wish_added after insert on huzas.wishes
  for each row execute function huzas.wish_added();

-- új PIN-kérés → az adminok értesítést kapnak
create or replace function huzas.reset_requested() returns trigger
language plpgsql security definer set search_path = huzas, public as $$
begin
  perform enqueue_push(p.id, 'pin') from people p
   where p.event_id = new.event_id and p.is_admin and p.id <> new.id;
  return null;
end $$;
drop trigger if exists reset_requested on huzas.people;
create trigger reset_requested after update of reset_requested_at on huzas.people
  for each row when (old.reset_requested_at is null and new.reset_requested_at is not null)
  execute function huzas.reset_requested();

-- új bejelentés → az esemény adminjai értesítést kapnak
create or replace function huzas.report_added() returns trigger
language plpgsql security definer set search_path = huzas, public as $$
begin
  perform enqueue_push(p.id, 'report') from people p
   where p.event_id = new.event_id and p.is_admin and p.id is distinct from new.reporter_id;
  return null;
end $$;
drop trigger if exists report_added on huzas.reports;
create trigger report_added after insert on huzas.reports
  for each row execute function huzas.report_added();

-- törölt PIN vagy új link: a korábbi eszközök nem kapnak több értesítést
create or replace function huzas.forget_devices() returns trigger
language plpgsql security definer set search_path = huzas, public as $$
begin
  delete from push_subscriptions where person_id = new.id;
  return null;
end $$;
drop trigger if exists forget_devices on huzas.people;
create trigger forget_devices after update of pin_hash, link_key on huzas.people
  for each row when (new.link_key <> old.link_key or (old.pin_hash is not null and new.pin_hash is null))
  execute function huzas.forget_devices();

-- ---------- a böngésző hívja ----------

create or replace function public.huzas_push_key() returns jsonb
language sql stable security definer set search_path = huzas, public as $$
  select jsonb_build_object('key', (select vapid_public from push_config))
$$;

create or replace function public.huzas_push_subscribe(p_token text, p_endpoint text, p_p256dh text, p_auth text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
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

create or replace function public.huzas_push_unsubscribe(p_token text, p_endpoint text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  delete from push_subscriptions where endpoint = p_endpoint and person_id = me.id;
  return '{}'::jsonb;
end $$;

create or replace function public.huzas_push_test(p_token text) returns jsonb
language plpgsql security definer set search_path = huzas, public, extensions as $$
declare me people;
begin
  me := auth(p_token);
  perform enqueue_push(me.id, 'test');
  return '{}'::jsonb;
end $$;

-- ---------- csak a küldő függvény (service_role) hívhatja ----------

create or replace function public.huzas_push_init(p_public text, p_private text) returns void
language sql security definer set search_path = huzas, public as $$
  update push_config set vapid_public = p_public, vapid_private = p_private where vapid_private is null
$$;

-- Kiveszi a sorból a küldendőket. A szövegek szándékosan nem árulnak el neveket és tárgyakat.
create or replace function public.huzas_push_take() returns jsonb
language plpgsql security definer set search_path = huzas, public as $$
declare
  cfg  push_config;
  jobs jsonb;
begin
  select * into cfg from push_config;
  if cfg.vapid_private is null then
    return jsonb_build_object('vapid', null, 'jobs', '[]'::jsonb);
  end if;
  with taken as (
    update push_queue set pending = false, sent_at = now() where pending returning person_id, kind
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'tag', t.kind,
           'title', e.title,
           'body', case t.kind
                     when 'wish'   then '🎁 Akit ajándékozol, új kívánságot vett fel.'
                     when 'pin'    then '🔑 PIN-törlési kérés érkezett.'
                     when 'report' then '⚑ Egy tételt bejelentettek, nézd meg az Admin fülön.'
                     else '🔔 Az értesítések működnek.' end)), '[]'::jsonb)
    into jobs
    from taken t join push_subscriptions s on s.person_id = t.person_id
    join people p on p.id = t.person_id join events e on e.id = p.event_id;
  return jsonb_build_object('vapid', jsonb_build_object('public', cfg.vapid_public, 'private', cfg.vapid_private), 'jobs', jobs);
end $$;

create or replace function public.huzas_push_gone(p_endpoint text) returns void
language sql security definer set search_path = huzas, public as $$
  delete from push_subscriptions where endpoint = p_endpoint
$$;

-- ---------- jogosultságok ----------

revoke execute on all functions in schema huzas from public;
revoke execute on function public.huzas_push_init(text, text), public.huzas_push_take(), public.huzas_push_gone(text)
  from public, anon, authenticated;
grant execute on function public.huzas_push_init(text, text), public.huzas_push_take(), public.huzas_push_gone(text)
  to service_role;
grant execute on function public.huzas_push_key(), public.huzas_push_subscribe(text, text, text, text),
  public.huzas_push_unsubscribe(text, text), public.huzas_push_test(text)
  to anon;

notify pgrst, 'reload schema';
