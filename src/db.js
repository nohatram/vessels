// The small document API the page is written against, on top of Supabase.
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SUPABASE_KEY } from './config.js'

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: 'pkce' } })
const must = ({ data, error }) => { if (error) throw error; return data }

export async function signIn() {
  must(await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } }))
}
export const signOut = () => sb.auth.signOut({ scope: 'local' })

// null = signed out, {email, role: null} = signed in but not invited
export async function whoami() {
  const { data: { session } } = await sb.auth.getSession()
  if (!session) return null
  const email = (session.user.email || '').toLowerCase()
  const row = must(await sb.from('members').select('*').eq('email', email).maybeSingle())
  return row || { email, role: null }
}

export const members = {
  list: async () => must(await sb.from('members').select('*').order('email')),
  add: async m => must(await sb.from('members').insert(m)),
  update: async (email, patch) => must(await sb.from('members').update(patch).eq('email', email).select().single()),
  remove: async email => must(await sb.from('members').delete().eq('email', email).select().single()),
}

export async function importDocs(payload) {
  const n = must(await sb.rpc('import_docs', { payload }))
  refreshAll()
  return n
}

const subs = new Map()
async function fetchAll(coll, latest) {
  if (latest) return must(await sb.from('docs').select('id,data').eq('coll', coll).order('data->at', { ascending: false }).limit(latest))
  const rows = []
  for (let from = 0; ; from += 1000) {
    const page = must(await sb.from('docs').select('id,data').eq('coll', coll).order('id').range(from, from + 999))
    rows.push(...page)
    if (page.length < 1000) return rows
  }
}
async function refresh(coll) {
  const s = subs.get(coll)
  if (!s) return
  if (s.running) { s.again = true; return }
  s.running = true
  try { do { s.again = false; s.next((await fetchAll(coll, s.latest)).map(r => ({ id: r.id, data: () => r.data }))) } while (s.again) }
  catch (e) { s.fail(e) } finally { s.running = false }
}
const refreshAll = () => { for (const c of subs.keys()) refresh(c) }

const subscribe = (coll, latest, next, fail) => { subs.set(coll, { latest, next: docs => next({ docs }), fail }); refresh(coll) }
export const db = {
  collection: coll => ({
    onSnapshot: (next, fail) => subscribe(coll, 0, next, fail),
    orderBy: () => ({ limit: n => ({ onSnapshot: (next, fail) => subscribe(coll, n, next, fail) }) }),
    async add(data) { const id = crypto.randomUUID(); must(await sb.from('docs').insert({ coll, id, data })); refresh(coll); return { id } },
    doc: id => ({
      async update(p) { must(await sb.rpc('patch_doc', { c: coll, i: id, p })); refresh(coll) },
      async set(data) { must(await sb.from('docs').insert({ coll, id, data })); refresh(coll) },
      async delete() { must(await sb.from('docs').delete().eq('coll', coll).eq('id', id).select('id').single()); refresh(coll) },
    }),
  }),
}

export function live() {
  let dropped = false
  sb.channel('pings').on('postgres_changes', { event: '*', schema: 'public', table: 'pings' }, e => refresh(e.new?.coll))
    .subscribe(s => { if (s === 'SUBSCRIBED') { if (dropped) refreshAll(); dropped = false } else dropped = true })
  addEventListener('online', refreshAll)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll() })
}
