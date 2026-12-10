import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { generateSql, migrate, migrations, missingTables, prune, type Query, type SchemaOptions } from '@teovo/db'

export const CONFIG_FILE = 'teovo.config.json'

/** What `teovo.config.json` holds: the same options the tables are built from. */
export interface CliConfig extends SchemaOptions {
  $schema?: string
}

export interface Io {
  cwd: string
  env: Record<string, string | undefined>
  out: (line: string) => void
  /** Opens a database connection. Injected so tests and other drivers can supply their own. */
  connect: (url: string) => Promise<{ query: Query; close: () => Promise<void> }>
  now?: () => Date
  /** Loads the app's module for `audit` and `coverage`. Default: a dynamic import. */
  load?: (path: string) => Promise<Record<string, unknown>>
}

interface Finding { level: 'risk' | 'check'; rule: string; message: string; subject?: string; accepted?: string }
type Auditable = { audit: () => Finding[] }
interface Gap { level: 'gap' | 'check'; rule: string; message: string; screen?: string; subject?: string }
type Coverable = { coverage: () => Gap[] }

const HELP = `Usage: teovo <command> [options]

Commands
  init        Write teovo.config.json (features and row-level rules)
  generate    Write the tables as SQL, for apps that keep their own migrations (e.g. Supabase)
  migrate     Create or update the tables in the database at TEOVO_DATABASE_URL (or DATABASE_URL)
  status      Show which migrations ran and which tables are missing
  prune       Delete conversations older than --days (asks for --yes)
  audit       Check an assistant's setup against Teovo's security model: teovo audit <module>
              (the file that exports your createAssistant result; .ts needs Node 23.6+ or tsx).
              Exits 1 when a guard is turned off.
  coverage    Check that every action on the app's screens (screens[].actions) has a tool or is marked
              onScreen: teovo coverage <module>. Exits 1 when one has neither.

Options
  --url <postgres-url>     Instead of TEOVO_DATABASE_URL / DATABASE_URL
  --features <list>        For init: comma list, e.g. proposals
  --tenant-sql <expr>      For init: SQL that returns the current tenant id as text
  --user-sql <expr>        For init: SQL that returns the current user id as text
  --supabase               For init: use Supabase's auth.uid() for the user; a signed-in browser may then read
                           its own conversations, never write (the server writes with its own key)
  --server-only            For init: only the server's own key may use the tables (supabaseStorage); the
                           browser's database login sees nothing
  --out <file>             For generate: where to write (default: a new file in supabase/migrations if that
                           folder exists, else print)
  --days <n>               For prune
  --file-days <n>          For prune: also delete pictures (tv_files) older than this
  --card-event-days <n>    For prune: also delete card events (tv_card_events) older than this
  --miss-days <n>          For prune: also delete unanswered questions (tv_misses) older than this
  --audit-days <n>         For prune: also delete audit trail entries (tv_audit) older than this (default: kept)
  --suggestion-days <n>    For prune: also delete memory suggestions nobody reviewed for this long
  --yes                    For prune: really delete
`

export async function main(argv: string[], io: Io): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      url: { type: 'string' }, features: { type: 'string' }, 'tenant-sql': { type: 'string' }, 'user-sql': { type: 'string' },
      supabase: { type: 'boolean' }, 'server-only': { type: 'boolean' }, out: { type: 'string' }, days: { type: 'string' }, 'file-days': { type: 'string' },
      'card-event-days': { type: 'string' }, 'miss-days': { type: 'string' }, 'audit-days': { type: 'string' }, 'suggestion-days': { type: 'string' }, yes: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  })
  const command = positionals[0]
  if (!command || values.help) { io.out(HELP); return command || values.help ? 0 : 1 }

  const configPath = join(io.cwd, CONFIG_FILE)
  const readConfig = (): CliConfig => {
    if (!existsSync(configPath)) throw new UserError(`No ${CONFIG_FILE} here. Run: npx teovo init`)
    return JSON.parse(readFileSync(configPath, 'utf8')) as CliConfig
  }
  const withDb = async <T>(fn: (q: Query) => Promise<T>): Promise<T> => {
    const url = values.url ?? io.env.TEOVO_DATABASE_URL ?? io.env.DATABASE_URL
    if (!url) throw new UserError('Set TEOVO_DATABASE_URL (or DATABASE_URL) or pass --url.')
    const db = await io.connect(url)
    try { return await fn(db.query) } finally { await db.close() }
  }

  try {
    switch (command) {
      case 'init': {
        if (existsSync(configPath)) throw new UserError(`${CONFIG_FILE} already exists. Edit it, then run generate or migrate.`)
        const features = Object.fromEntries((values.features ?? 'proposals').split(',').map((f) => f.trim()).filter(Boolean).map((f) => [f, true]))
        const unknown = Object.keys(features).filter((f) => f !== 'proposals' && f !== 'files')
        if (unknown.length) throw new UserError(`Unknown feature: ${unknown.join(', ')}. Known: proposals, files`)
        const user = values['user-sql'] ?? (values.supabase ? 'auth.uid()::text' : undefined)
        const tenant = values['tenant-sql']
        if (Boolean(user) !== Boolean(tenant)) throw new UserError('Row-level rules need both --tenant-sql and --user-sql (or --supabase for the user).')
        if (values['server-only'] && (user || tenant)) throw new UserError('Choose either --server-only or row-level rules (--tenant-sql and --user-sql), not both.')
        // On Supabase the browser may read its own conversations (never write); the server writes with its own key.
        const rls = user && tenant ? { tenant, user, ...(values.supabase ? { readers: ['authenticated'] } : {}) } : undefined
        const config: CliConfig = { features, ...(values['server-only'] ? { rls: 'server-only' as const } : rls ? { rls } : {}) }
        writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n')
        io.out(`Wrote ${CONFIG_FILE}.`)
        io.out(config.rls === 'server-only' ? 'Tables: server key only (the browser sees nothing).' : config.rls ? `Row-level rules: on. Only the server writes Teovo's tables${values.supabase ? '; a signed-in browser can read its own conversations' : ''}.` : 'Row-level rules: off. Add --tenant-sql and --user-sql to turn them on (recommended when the browser can reach the database).')
        io.out(existsSync(join(io.cwd, 'supabase', 'migrations')) ? 'Next: npx teovo generate   (adds a migration to supabase/migrations)' : 'Next: npx teovo migrate    (or generate, to keep the SQL with your own migrations)')
        return 0
      }
      case 'generate': {
        const sql = generateSql(readConfig())
        const supa = join(io.cwd, 'supabase', 'migrations')
        const out = values.out ? join(io.cwd, values.out) : existsSync(supa) ? join(supa, `${stamp(io.now?.() ?? new Date())}_teovo.sql`) : undefined
        if (!out) { io.out(sql); return 0 }
        mkdirSync(dirname(out), { recursive: true })
        writeFileSync(out, sql)
        io.out(`Wrote ${relative(io.cwd, out)}. It is safe to apply again: every statement checks before it creates.`)
        return 0
      }
      case 'migrate': {
        const config = readConfig()
        const applied = await withDb((q) => migrate(q, config))
        io.out(applied.length ? `Applied: ${applied.join(', ')}` : 'Already up to date.')
        return 0
      }
      case 'status': {
        const config = readConfig()
        return await withDb(async (q) => {
          const done = new Set((await q(`select id from tv_migrations`).catch(() => ({ rows: [] }))).rows.map((r) => r.id as string))
          for (const m of migrations(config)) io.out(`${done.has(m.id) ? 'done   ' : 'pending'}  ${m.id}`)
          const missing = await missingTables(q, config.features)
          io.out(missing.length ? `Missing tables: ${missing.join(', ')}` : 'All tables are there.')
          return missing.length ? 1 : 0
        })
      }
      case 'prune': {
        const days = Number(values.days)
        if (!values.days || !Number.isInteger(days) || days < 1) throw new UserError('Say how old: --days 90')
        const daysOf = (flag: 'file-days' | 'card-event-days' | 'miss-days' | 'audit-days' | 'suggestion-days') => {
          if (values[flag] === undefined) return undefined
          const n = Number(values[flag])
          if (!Number.isInteger(n) || n < 1) throw new UserError(`--${flag} must be a whole number of days`)
          return n
        }
        const fileDays = daysOf('file-days'), cardEventDays = daysOf('card-event-days'), missDays = daysOf('miss-days'), auditDays = daysOf('audit-days'), suggestionDays = daysOf('suggestion-days')
        const r = await withDb((q) => prune(q, { days, dryRun: !values.yes, ...(fileDays ? { fileDays } : {}), ...(cardEventDays ? { cardEventDays } : {}), ...(missDays ? { missDays } : {}), ...(auditDays ? { auditDays } : {}), ...(suggestionDays ? { suggestionDays } : {}) }))
        const extra = [
          fileDays ? `${r.files} pictures older than ${fileDays} days` : '',
          cardEventDays ? `${r.cardEvents} card events older than ${cardEventDays} days` : '',
          missDays ? `${r.misses} unanswered questions older than ${missDays} days` : '',
          auditDays ? `${r.auditEntries} audit entries older than ${auditDays} days` : '',
          suggestionDays ? `${r.suggestions} memory suggestions older than ${suggestionDays} days` : '',
          r.screenControls ? `${r.screenControls} screen map rows not seen for ${days} days` : '',
        ].filter(Boolean).map((x) => `, ${x}`).join('')
        io.out(values.yes
          ? `Deleted ${r.threads} conversations and ${r.usageRows} usage rows older than ${days} days${extra}.`
          : `Would delete ${r.threads} conversations and ${r.usageRows} usage rows older than ${days} days${extra}. Add --yes to delete.`)
        if (r.filesInStore) io.out(`${r.filesInStore} older pictures are kept in an object store: the app's teovo.removeOldFiles() (files.keepDays) deletes them, then their rows.`)
        return 0
      }
      case 'audit': {
        const file = positionals[1]
        const mod = await loadModule(io, file, 'audit')
        const found = Object.entries(mod).filter(([, v]) => v && typeof (v as Auditable).audit === 'function') as [string, Auditable][]
        if (!found.length) throw new UserError(`${file} exports no assistant. Export the result of createAssistant (e.g. export const teovo = createAssistant(…)).`)
        let risks = 0
        for (const [name, a] of found) {
          const all = a.audit()
          const findings = all.filter((f) => !f.accepted)
          const accepted = all.filter((f) => f.accepted)
          risks += findings.filter((f) => f.level === 'risk').length
          const also = accepted.length ? ` (${accepted.length} accepted)` : ''
          io.out(findings.length ? `${name}:` : `${name}: nothing to fix.${also}`)
          for (const f of [...findings].sort((x, y) => (x.level === y.level ? 0 : x.level === 'risk' ? -1 : 1))) {
            io.out(`  ${f.level === 'risk' ? 'RISK ' : 'check'}  ${f.rule}${f.subject ? ` (${f.subject})` : ''}: ${f.message}`)
          }
          if (findings.length && accepted.length) io.out(`  ${accepted.length} accepted:`)
          for (const f of accepted) io.out(`  ok     ${f.rule}${f.subject ? ` (${f.subject})` : ''}: ${f.accepted}`)
        }
        if (risks) io.out(`\n${risks} risk${risks === 1 ? '' : 's'}: a guard is off or a change can't be taken back. See docs/security.md.`)
        return risks ? 1 : 0
      }
      case 'coverage': {
        const mod = await loadModule(io, positionals[1], 'coverage')
        const found = Object.entries(mod).filter(([, v]) => v && typeof (v as Coverable).coverage === 'function') as [string, Coverable][]
        if (!found.length) throw new UserError(`${positionals[1]} exports no assistant with coverage(). Export the result of createAssistant (Teovo 0.2.7 or later).`)
        let gaps = 0
        for (const [name, a] of found) {
          const all = a.coverage()
          gaps += all.filter((f) => f.level === 'gap').length
          io.out(all.length ? `${name}:` : `${name}: every screen action has a tool or is marked onScreen.`)
          for (const f of [...all].sort((x, y) => (x.level === y.level ? 0 : x.level === 'gap' ? -1 : 1))) {
            io.out(`  ${f.level === 'gap' ? 'GAP  ' : 'check'}  ${f.rule}: ${f.message}`)
          }
        }
        if (gaps) io.out(`\n${gaps} gap${gaps === 1 ? '' : 's'}: an action people can do on a screen that the chat can neither do nor knows is screen-only.`)
        return gaps ? 1 : 0
      }
      default:
        io.out(`Unknown command: ${command}\n\n${HELP}`)
        return 1
    }
  } catch (e) {
    if (e instanceof UserError) { io.out(e.message); return 1 }
    throw e
  }
}

class UserError extends Error {}

/** The app's module that exports the assistant, for audit and coverage. */
async function loadModule(io: Io, file: string | undefined, command: string): Promise<Record<string, unknown>> {
  if (!file) throw new UserError(`Say which file exports the assistant: teovo ${command} src/assistant.ts`)
  const path = resolve(io.cwd, file)
  if (!existsSync(path)) throw new UserError(`No file at ${path}`)
  return (io.load ?? ((p) => import(pathToFileURL(p).href)))(path)
}

/** Supabase migration names start with a UTC timestamp: 20261127093000. */
const stamp = (d: Date) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14)
