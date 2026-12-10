import type { Query } from './migrate.js'

export interface PruneOptions {
  /** Delete conversations with no message newer than this many days, with their messages, runs, steps and cards. */
  days: number
  /** Count only; delete nothing. */
  dryRun?: boolean
  /**
   * Also delete pictures kept in tv_files older than this many days (they can go sooner than conversations). Only
   * pictures whose bytes are in the table: a picture kept in an object store (Supabase Storage) keeps its row until
   * the store has deleted it (`teovo.removeOldFiles()` with `files.keepDays`), so no file is left behind with nothing
   * pointing at it. Those are counted in `filesInStore`. Default: pictures go only with their conversation.
   */
  fileDays?: number
  /** Also delete card events (tv_card_events) older than this many days. Default: kept. */
  cardEventDays?: number
  /** Also delete unanswered questions (tv_misses) older than this many days. Default: kept. */
  missDays?: number
  /**
   * Also delete audit trail entries (tv_audit) older than this many days. Default: kept forever; nothing else
   * deletes them, not even a wipe. Once old entries are gone, the chain checks only from the oldest kept entry.
   */
  auditDays?: number
  /**
   * Also delete memory suggestions (tv_memories, status 'suggested') nobody kept or dropped for this many days. The
   * server drops them too when their person next opens What I remember (memory.suggestionDays). Default: kept.
   */
  suggestionDays?: number
}

export interface PruneResult {
  threads: number
  usageRows: number
  /** Pictures deleted from tv_files. */
  files: number
  /** Pictures older than the cutoff whose bytes are in an object store: delete them through the store (removeOldFiles). */
  filesInStore: number
  cardEvents: number
  misses: number
  auditEntries: number
  /** Memory suggestions nobody reviewed. */
  suggestions: number
  /** Screen map rows (tv_screen_controls) nobody saw again within `days`. */
  screenControls: number
}

const daysOk = (name: string, n: number | undefined) => {
  if (n !== undefined && (!Number.isFinite(n) || n < 1)) throw new Error(`prune: ${name} must be 1 or more`)
}

/**
 * Delete old conversations and detailed usage rows. Daily usage totals and budgets are kept, so limits and
 * reports still work. Run it on a schedule (e.g. `npx teovo prune --days 90 --yes` in a nightly job).
 */
export async function prune(query: Query, opts: PruneOptions): Promise<PruneResult> {
  const { days, dryRun = false, fileDays, cardEventDays, missDays, auditDays, suggestionDays } = opts
  if (!Number.isFinite(days) || days < 1) throw new Error('prune: days must be 1 or more')
  daysOk('fileDays', fileDays); daysOk('cardEventDays', cardEventDays); daysOk('missDays', missDays); daysOk('auditDays', auditDays); daysOk('suggestionDays', suggestionDays)
  const has = async (t: string) => (await query(`select to_regclass($1) is not null as ok`, [t])).rows[0].ok as boolean
  const old = `select t.id from tv_threads t
    where t.created_at < now() - make_interval(days => $1)
      and not exists (select 1 from tv_messages m where m.thread_id = t.id and m.created_at >= now() - make_interval(days => $1))`
  const count = async (sql: string, args: unknown[]) => (await query(`select count(*)::int as n from (${sql}) x`, args)).rows[0].n as number
  /** A `delete from <table> where …`, or in a dry run the count of what it would delete. */
  const run = async (sql: string, args: unknown[]) => (dryRun
    ? count(`select 1 from ${sql.replace(/^delete from /, '')}`, args)
    : (await query(`${sql} returning 1`, args)).rows.length)
  const older = (column: string) => `${column} < now() - make_interval(days => $1)`
  const files = await has('tv_files')

  let filesGone = 0
  // Pictures held in the table go with their conversation; rows of pictures in an object store stay for the store.
  if (files) filesGone += await run(`delete from tv_files where bytes is not null and thread_id in (${old})`, [days])
  const threads = dryRun ? await count(old, [days]) : (await query(`delete from tv_threads where id in (${old}) returning id`, [days])).rows.length
  const usageRows = await run(`delete from tv_usage where ${older('created_at')}`, [days])
  if (files && fileDays !== undefined) filesGone += await run(`delete from tv_files where bytes is not null and ${older('created_at')}`, [fileDays])
  const filesInStore = files ? await count(`select 1 from tv_files where bytes is null and ${older('created_at')}`, [fileDays ?? days]) : 0
  const cardEvents = cardEventDays === undefined ? 0 : await run(`delete from tv_card_events where ${older('at')}`, [cardEventDays])
  const misses = missDays === undefined ? 0 : await run(`delete from tv_misses where ${older('at')}`, [missDays])
  let auditEntries = 0
  if (auditDays !== undefined && await has('tv_audit')) {
    // The table refuses deletes; tv_prune_audit is the one way, and only for entries older than auditDays.
    auditEntries = dryRun
      ? await count(`select 1 from tv_audit where at::timestamptz < now() - make_interval(days => $1)`, [auditDays])
      : Number((await query('select tv_prune_audit($1) as n', [auditDays])).rows[0].n)
  }
  const suggestions = suggestionDays === undefined || !(await has('tv_memories')) ? 0
    : await run(`delete from tv_memories where status = 'suggested' and ${older('created_at')}`, [suggestionDays])
  // The screen map: a label nobody saw again within `days` goes (an admin's Hide marker, user_id '', stays).
  const screenControls = !(await has('tv_screen_controls')) ? 0 : await run(`delete from tv_screen_controls where user_id <> '' and ${older('seen_at')}`, [days])
  return { threads, usageRows, files: filesGone, filesInStore, cardEvents, misses, auditEntries, suggestions, screenControls }
}
