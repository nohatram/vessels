-- Vessels: who can sign in, what they see, what they can change.
-- Signing in gives nothing by itself; an email has to be in members.

create table public.members (
  email text primary key check (email = lower(email)),
  person text not null default '',
  role text not null check (role in ('admin','editor','viewer')),
  sees_private boolean not null default false
);

create table public.docs (
  coll text not null check (coll in ('people','vessels','tasks','log','idprojects','idparts','idthread')),
  id text not null,
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  primary key (coll, id)
);
create index docs_log_at on public.docs (((data->>'at')::bigint)) where coll = 'log';

-- Realtime only ever says "this collection changed"; pages then refetch through the rules.
create table public.pings (coll text primary key, at timestamptz not null default now());

create schema if not exists private;
grant usage on schema private to authenticated;

create function private.me() returns public.members
language sql stable security definer set search_path = '' as $$
  select m from public.members m join auth.users u on lower(u.email) = m.email
  where u.id = auth.uid() and u.email_confirmed_at is not null
$$;
create function private.my_role() returns text
language sql stable security definer set search_path = '' as $$ select (private.me()).role $$;
create function private.sees_private() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((private.me()).role = 'admin' or (private.me()).sees_private, false)
$$;
create function private.vessel_hidden(v text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.docs where coll = 'vessels' and id = v and data->'private' = 'true'::jsonb)
$$;
create function private.task_hidden(t text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.docs d where d.coll = 'tasks' and d.id = t and private.vessel_hidden(d.data->>'vessel'))
$$;
create function private.can_see(c text, i text, d jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.sees_private() or case c
    when 'vessels' then coalesce(d->'private', 'false'::jsonb) <> 'true'::jsonb and not private.vessel_hidden(i)
    when 'tasks' then not private.vessel_hidden(d->>'vessel')
    when 'log' then not private.vessel_hidden(d->>'vessel') and not private.task_hidden(d->>'task')
    else true end
$$;
revoke all on all functions in schema private from public;
grant execute on all functions in schema private to authenticated;

alter table public.members enable row level security;
alter table public.docs enable row level security;
alter table public.pings enable row level security;
revoke all on public.members, public.docs, public.pings from anon, authenticated;
grant select, insert, update, delete on public.members, public.docs to authenticated;
grant select on public.pings to authenticated;

create policy "own row, or all for admin" on public.members for select to authenticated
  using (email = (private.me()).email or (select private.my_role()) = 'admin');
create policy "admin adds" on public.members for insert to authenticated
  with check ((select private.my_role()) = 'admin');
create policy "admin changes others" on public.members for update to authenticated
  using ((select private.my_role()) = 'admin' and email <> (private.me()).email)
  with check ((select private.my_role()) = 'admin');
create policy "admin removes others" on public.members for delete to authenticated
  using ((select private.my_role()) = 'admin' and email <> (private.me()).email);

create policy "members ping" on public.pings for select to authenticated
  using ((select private.my_role()) is not null);

create policy "members read" on public.docs for select to authenticated
  using ((select private.my_role()) is not null and private.can_see(coll, id, data));
create policy "admin writes all" on public.docs for all to authenticated
  using ((select private.my_role()) = 'admin') with check ((select private.my_role()) = 'admin');
-- editors: tasks and industrial design. Projects, people and past log entries stay with the admin.
create policy "editors add" on public.docs for insert to authenticated
  with check ((select private.my_role()) = 'editor' and private.can_see(coll, id, data)
    and coll in ('tasks','log','idprojects','idparts','idthread'));
create policy "editors change" on public.docs for update to authenticated
  using ((select private.my_role()) = 'editor' and private.can_see(coll, id, data)
    and coll in ('tasks','idprojects','idparts'))
  with check ((select private.my_role()) = 'editor' and private.can_see(coll, id, data)
    and coll in ('tasks','idprojects','idparts'));
create policy "editors remove" on public.docs for delete to authenticated
  using ((select private.my_role()) = 'editor' and private.can_see(coll, id, data)
    and coll in ('tasks','idthread'));

-- The name on a change comes from the login, not from the page.
create function private.stamp() returns trigger
language plpgsql security definer set search_path = '' as $$
declare who text;
begin
  if tg_op = 'UPDATE' then new.version := old.version + 1; end if;
  new.updated_at := now();
  if auth.uid() is not null and coalesce(current_setting('vessels.importing', true), '') <> 'yes' then
    who := (private.me()).person;
    if new.coll = 'tasks' then new.data := new.data || jsonb_build_object('updatedBy', who); end if;
    if tg_op = 'INSERT' and new.coll in ('log','idthread') then
      new.data := new.data || jsonb_build_object('by', who);
      if new.coll = 'log' then new.data := new.data || '{"source":"app"}'::jsonb; end if;
    end if;
  end if;
  return new;
end $$;
create trigger stamp before insert or update on public.docs for each row execute function private.stamp();

create function private.ping() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.pings (coll, at) values (coalesce(new.coll, old.coll), clock_timestamp())
    on conflict (coll) do update set at = excluded.at;
  return null;
end $$;
create trigger ping after insert or update or delete on public.docs for each row execute function private.ping();

-- Merge some fields into a document in one step, so two people editing different fields both win.
create function public.patch_doc(c text, i text, p jsonb) returns int
language plpgsql security invoker set search_path = '' as $$
declare v int;
begin
  update public.docs set data = data || p where coll = c and id = i returning version into v;
  if v is null then raise exception 'not found or not allowed'; end if;
  return v;
end $$;
revoke all on function public.patch_doc(text, text, jsonb) from public, anon;
grant execute on function public.patch_doc(text, text, jsonb) to authenticated;

-- One-time move from the old page: admin only, only while there are no tasks yet.
-- Keeps who did what. Projects and tasks named in hide go in as hidden.
create function public.import_docs(payload jsonb, hide text default '', hide_tasks text[] default '{}') returns int
language plpgsql security invoker set search_path = '' as $$
declare n int;
begin
  if private.my_role() is distinct from 'admin' then raise exception 'admins only'; end if;
  if exists (select 1 from public.docs where coll = 'tasks') then raise exception 'already imported'; end if;
  perform set_config('vessels.importing', 'yes', true);
  insert into public.docs (coll, id, data)
    select c.key, d.key, case
      when c.key = 'vessels' and d.key = hide then d.value || '{"private":true}'::jsonb
      when c.key = 'tasks' and d.key = any(hide_tasks) then d.value || jsonb_build_object('vessel', hide)
      else d.value end
    from jsonb_each(payload) c, jsonb_each(c.value) d
    on conflict do nothing;
  get diagnostics n = row_count;
  perform set_config('vessels.importing', '', true);
  return n;
end $$;
revoke all on function public.import_docs(jsonb, text, text[]) from public, anon;
grant execute on function public.import_docs(jsonb, text, text[]) to authenticated;

alter publication supabase_realtime add table public.pings;
