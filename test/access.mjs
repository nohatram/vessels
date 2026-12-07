// Runs the real schema in an in-memory Postgres and checks each role.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
const db = new PGlite()
await db.exec(`create role anon; create role authenticated; create schema auth;
create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true),'')::uuid $$;
grant usage on schema auth to authenticated, anon; grant execute on function auth.uid() to authenticated, anon;
create publication supabase_realtime;`)
await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const ids = {}
const who = ['admin', 'founder', 'editor', 'viewer', 'stranger', 'unconfirmed']
for (const [n, w] of who.entries()) {
  ids[w] = `00000000-0000-0000-0000-00000000000${n}`
  await db.query('insert into auth.users values ($1,$2,$3)', [ids[w], w + '@x.co', w === 'unconfirmed' ? null : new Date()])
}
await db.exec(`insert into members values ('admin@x.co','noah','admin',false),('founder@x.co','jeffrey','editor',true),
('editor@x.co','vik','editor',false),('viewer@x.co','','viewer',false),('unconfirmed@x.co','','admin',false);
insert into docs(coll,id,data) values ('vessels','pub','{"name":"P"}'),('vessels','team','{"name":"T","private":true}'),
('tasks','a','{"vessel":"pub","title":"a","due":""}'),('tasks','h','{"vessel":"team","title":"h"}'),
('log','l1','{"vessel":"pub","task":"a","at":1}'),('log','l2','{"vessel":"team","task":"h","at":2}'),('log','l3','{"vessel":"pub","task":"h","at":3}'),
('people','vik','{"name":"Vik"}')`)
let bad = 0
const as = async (w, sql, role = 'authenticated') => {
  await db.exec(`select set_config('test.uid','${ids[w] || ''}',false); set role ${role}`)
  try { const r = await db.query(sql); return r.rows.length || r.affectedRows ? (r.rows.length ? r.rows : r.affectedRows) : 0 }
  catch (e) { return 'denied' } finally { await db.exec(`reset role; select set_config('test.uid','',false)`) }
}
const ok = (name, got, want) => { const g = JSON.stringify(got), p = g === JSON.stringify(want); if (!p) bad++; console.log(p ? 'ok  ' : 'FAIL', name, p ? '' : g) }
const n = async (w, role) => { const r = await as(w, 'select count(*)::int n from public.docs', role); return Array.isArray(r) ? r[0].n : r }
ok('admin sees everything', await n('admin'), 8)
ok('founder sees hiring', await n('founder'), 8)
ok('editor does not see hiring', await n('editor'), 4)
ok('viewer does not see hiring', await n('viewer'), 4)
ok('signed in but not invited sees nothing', await n('stranger'), 0)
ok('unconfirmed email sees nothing', await n('unconfirmed'), 0)
ok('signed out is refused', await n('none', 'anon'), 'denied')
const patch = (c, i, p) => `select public.patch_doc('${c}','${i}','${p}') v`
ok('editor edits a task', await as('editor', patch('tasks', 'a', '{"due":"2026-12-09","updatedBy":"noah"}')), [{ v: 2 }])
ok('  and is named on it', (await db.query(`select data->>'updatedBy' b, data->>'title' t from docs where id='a'`)).rows, [{ b: 'vik', t: 'a' }])
ok('viewer cannot edit', await as('viewer', patch('tasks', 'a', '{"due":"x"}')), 'denied')
ok('viewer cannot add', await as('viewer', `insert into public.docs(coll,id,data) values('tasks','z','{"vessel":"pub"}')`), 'denied')
ok('viewer cannot delete', await as('viewer', `delete from public.docs where id='a'`), 0)
ok('editor cannot edit hidden task', await as('editor', patch('tasks', 'h', '{"vessel":"pub"}')), 'denied')
ok('editor cannot delete hidden task', await as('editor', `delete from public.docs where id='h'`), 0)
ok('editor cannot move a task into hidden', await as('editor', patch('tasks', 'a', '{"vessel":"team"}')), 'denied')
ok('editor cannot unhide a project', await as('editor', patch('vessels', 'team', '{"private":false}')), 'denied')
ok('founder edits hidden task', await as('founder', patch('tasks', 'h', '{"due":"x"}')), [{ v: 2 }])
ok('editor cannot rewrite history', await as('editor', patch('log', 'l1', '{"text":"x"}')), 'denied')
ok('editor logs a change', await as('editor', `insert into public.docs(coll,id,data) values('log','n','{"vessel":"pub","task":"a","by":"noah","source":"slack"}')`), 1)
ok('  under their own name', (await db.query(`select data->>'by' b, data->>'source' s from docs where id='n'`)).rows, [{ b: 'vik', s: 'app' }])
ok('editor cannot promote self', await as('editor', `update public.members set role='admin' where email='editor@x.co'`), 0)
ok('editor cannot invite', await as('editor', `insert into public.members values('q@x.co','','admin',true)`), 'denied')
ok('editor sees only own membership', (await as('editor', 'select email from public.members')), [{ email: 'editor@x.co' }])
ok('admin invites', await as('admin', `insert into public.members values('q@x.co','','viewer',false)`), 1)
ok('admin cannot lock self out', await as('admin', `delete from public.members where email='admin@x.co'`), 0)
ok('stranger gets no pings', await as('stranger', 'select * from public.pings'), 0)
const imp = `select public.import_docs('{"people":{"vik":{"name":"V2"},"new":{"name":"N"}},"vessels":{"x":{"name":"X"},"hid":{"name":"H"}},"tasks":{"q":{"vessel":"x","updatedBy":"vik"},"m":{"vessel":"x"}},"log":{"g":{"vessel":"x","task":"m","by":"vik","source":"slack"}}}','hid','{m}') n`
ok('import refused once there are tasks', await as('admin', imp), 'denied')
await db.exec("delete from docs where coll='tasks'")
ok('editor cannot import', await as('editor', imp), 'denied')
ok('admin imports, existing rows kept', await as('admin', imp), [{ n: 6 }])
ok('  history keeps its author', (await db.query(`select data->>'by' b, data->>'source' s from docs where id='g'`)).rows, [{ b: 'vik', s: 'slack' }])
ok('  hidden project, task and its history stay hidden', await as('editor', `select id from public.docs where id in ('hid','m','g','q')`), [{ id: 'q' }])
ok('  stamping is back on after', await as('admin', patch('tasks', 'q', '{"due":"x"}')), [{ v: 2 }])
ok('  with the right name', (await db.query(`select data->>'updatedBy' b from docs where id='q'`)).rows, [{ b: 'noah' }])
console.log(bad ? bad + ' failed' : 'all passed'); process.exit(bad ? 1 : 0)
