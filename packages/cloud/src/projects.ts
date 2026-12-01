import { generateSql, migrate, postgresFiles, postgresStorage, type Query } from '@teovo/db'
import type { Project } from './endpoint.js'

// The projects behind a data endpoint, on one Postgres. Each project gets a schema of its own, holding its own copy
// of Teovo's tables, and a database role of its own that can use that schema and no other. Nothing in a storage
// query names a project, so no query can be written that crosses from one to another; the role makes the database
// refuse it even if one were.
//
// What the role does not do: stop a connection from changing its own role. A connection opened with
// `-c role=<role>` still signed in as the service's own user, which may `set role` to any project. Every statement
// Teovo runs is fixed, with its values passed apart from it, so no caller can make it run that. A service that
// wants the database itself to refuse it signs each project in as its own role (make the roles `login`).

export interface ProjectsOptions {
  /**
   * Runs SQL as the role that owns the projects: it creates schemas and roles, and keeps the list of projects and
   * keys in a schema of its own (`teovo_cloud`). Must be able to run several statements in one call (node-postgres
   * does, when no parameters are passed).
   */
  admin: Query
  /**
   * A query function for one project: every statement it runs must have `role` as its role and `schema` as its
   * search path, e.g. a pool made with `options: '-c role=<role> -c search_path=<schema>'`. Called once per project
   * and kept; `close` is called with what it returned when the project is removed.
   */
  connect: (project: { id: string; schema: string; role: string }) => Query
  /** Called when a project is removed, to close what `connect` opened for it. */
  close?: (project: { id: string; schema: string; role: string }) => void | Promise<void>
  /**
   * For `upgrade`: runs `work` with a query function on one connection of its own, as the owner, with `schema` as its
   * search path (migrations use transactions, so a pool won't do), then gives the connection back.
   */
  ownerIn?: <T>(schema: string, work: (query: Query) => Promise<T>) => Promise<T>
}

/** What a project used in one calendar month (UTC). */
export interface ProjectUsage {
  /** People who sent at least one message. */
  activeUsers: number
  /** Messages answered. */
  replies: number
}

export interface ProjectInfo { id: string; name: string; schema: string; role: string; createdAt: string }
export interface KeyInfo { id: string; projectId: string; createdAt: string; lastUsedAt?: string; revokedAt?: string }

const CONTROL = `
create schema if not exists teovo_cloud;
create table if not exists teovo_cloud.projects (
  id uuid primary key, name text not null, schema_name text not null unique, role_name text not null unique, created_at timestamptz not null default now()
);
create table if not exists teovo_cloud.keys (
  id uuid primary key, project_id uuid not null references teovo_cloud.projects (id) on delete cascade,
  hash text not null unique, created_at timestamptz not null default now(), last_used_at timestamptz, revoked_at timestamptz
);
create index if not exists keys_project on teovo_cloud.keys (project_id);`

/** Every project gets every feature's tables. */
const FEATURES = { proposals: true, files: true }
/** What a project's role may do in its schema. Run after the tables are made, and again after an upgrade adds some. */
const grants = (n: string) => `
grant usage on schema ${n} to ${n};
grant select, insert, update, delete on all tables in schema ${n} to ${n};
grant usage, select on all sequences in schema ${n} to ${n};
-- The project's role never touches the migration ledger, and the audit trail stays append-only for it.
revoke insert, update, delete on ${n}.tv_migrations from ${n};
revoke update, delete on ${n}.tv_audit from ${n};
revoke execute on function ${n}.tv_prune_audit(int) from public;`
/** The first and last day of a month (UTC), as dates. */
const monthOf = (at: Date) => [new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString().slice(0, 10), new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).toISOString().slice(0, 10)]

const enc = new TextEncoder()
async function sha256(text: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('')
}
/** A new key: 'tvc_' and 32 random bytes. Long and random, so a plain hash of it is safe to keep. */
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return `tvc_${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}
const iso = (v: unknown) => new Date(v as string).toISOString()
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** The schema and role of a project: made only from its id's hex digits, so it is safe inside SQL. */
const nameOf = (id: string) => `tvp_${id.replace(/-/g, '')}`

/**
 * Projects for `dataEndpoint`: `dataEndpoint({ project: projects(o).find })`. Keys are kept only as hashes; `create`
 * and `addKey` return a key once and it can't be read again.
 */
export function projects(o: ProjectsOptions) {
  const open = new Map<string, Project>()
  const touched = new Map<string, number>()
  const info = (r: any): ProjectInfo => ({ id: r.id, name: r.name, schema: r.schema_name, role: r.role_name, createdAt: iso(r.created_at) })
  const keyInfo = (r: any): KeyInfo => ({ id: r.id, projectId: r.project_id, createdAt: iso(r.created_at), ...(r.last_used_at ? { lastUsedAt: iso(r.last_used_at) } : {}), ...(r.revoked_at ? { revokedAt: iso(r.revoked_at) } : {}) })

  async function addKey(projectId: string): Promise<{ id: string; key: string }> {
    const key = newKey()
    const id = crypto.randomUUID()
    await o.admin('insert into teovo_cloud.keys (id, project_id, hash) values ($1, $2, $3)', [id, projectId, await sha256(key)])
    return { id, key }
  }

  return {
    /** Create the tables that list projects and keys. Safe to run again. */
    async setup(): Promise<void> { await o.admin(CONTROL) },

    /**
     * A new project: its schema, its role, Teovo's tables in the schema (every feature), and its first key. The
     * schema, role and tables are made in one transaction: a project is whole or absent.
     */
    async create(name: string): Promise<{ project: ProjectInfo; key: string }> {
      const id = crypto.randomUUID()
      const n = nameOf(id)
      const label = name.trim().slice(0, 200).replace(/'/g, "''")
      // One call with several statements is one transaction in Postgres: all of it happens or none of it.
      await o.admin(`
create schema ${n};
create role ${n} nologin;
grant ${n} to current_user;
select set_config('search_path', '${n}', true);
${generateSql({ features: FEATURES })}
${grants(n)}
insert into teovo_cloud.projects (id, name, schema_name, role_name) values ('${id}', '${label}', '${n}', '${n}');`)
      const { key } = await addKey(id)
      const row = (await o.admin('select * from teovo_cloud.projects where id = $1', [id])).rows[0]
      return { project: info(row), key }
    },

    /** The project a key opens, or null: unknown, revoked, or its project is gone. Give this to `dataEndpoint`. */
    async find(key: string): Promise<Project | null> {
      if (!/^tvc_[\w-]{40,50}$/.test(key)) return null
      const r = (await o.admin(
        `select k.id as key_id, p.* from teovo_cloud.keys k join teovo_cloud.projects p on p.id = k.project_id where k.hash = $1 and k.revoked_at is null`, [await sha256(key)])).rows[0]
      if (!r) return null
      // When it was last used, for the dashboard; written at most once a minute per key.
      if (Date.now() - (touched.get(r.key_id) ?? 0) > 60_000) {
        touched.set(r.key_id, Date.now())
        void o.admin('update teovo_cloud.keys set last_used_at = now() where id = $1', [r.key_id]).catch(() => {})
      }
      let p = open.get(r.id)
      if (!p) {
        const query = o.connect({ id: r.id, schema: r.schema_name, role: r.role_name })
        p = { id: r.id, storage: postgresStorage(query), files: postgresFiles(query) }
        open.set(r.id, p)
      }
      return p
    },

    /** Another key for a project (to rotate: add one, move the app to it, revoke the old). */
    addKey,
    /** Stop a key working, at once. False when there is no such key or it was already revoked. */
    async revokeKey(keyId: string): Promise<boolean> {
      if (!UUID.test(keyId)) return false
      return (await o.admin('update teovo_cloud.keys set revoked_at = now() where id = $1 and revoked_at is null returning id', [keyId])).rows.length > 0
    },
    async keys(projectId: string): Promise<KeyInfo[]> {
      if (!UUID.test(projectId)) return []
      return (await o.admin('select * from teovo_cloud.keys where project_id = $1 order by created_at', [projectId])).rows.map(keyInfo)
    },
    async list(): Promise<ProjectInfo[]> { return (await o.admin('select * from teovo_cloud.projects order by created_at')).rows.map(info) },

    async get(projectId: string): Promise<ProjectInfo | null> {
      if (!UUID.test(projectId)) return null
      const row = (await o.admin('select * from teovo_cloud.projects where id = $1', [projectId])).rows[0]
      return row ? info(row) : null
    },

    /**
     * What a project used in the month `at` falls in (default: now), from its daily totals, which a wipe or a prune
     * leaves in place. Replies the app started itself are counted with the person they were for.
     */
    async usage(projectId: string, at = new Date()): Promise<ProjectUsage | null> {
      const p = await this.get(projectId)
      if (!p || p.schema !== nameOf(p.id)) return null
      const r = (await o.admin(
        `select count(distinct (tenant_id, user_id)) filter (where user_id <> '') as people, coalesce(sum(amount) filter (where user_id = ''), 0) as replies
         from ${p.schema}.tv_usage_daily where unit = 'messages' and day between $1 and $2`, monthOf(at))).rows[0]
      return { activeUsers: Number(r.people), replies: Number(r.replies) }
    },
    /** Whether this person already sent a message in the month `at` falls in. */
    async isActive(projectId: string, tenantId: string, userId: string, at = new Date()): Promise<boolean> {
      const p = await this.get(projectId)
      if (!p || p.schema !== nameOf(p.id)) return false
      return (await o.admin(`select 1 from ${p.schema}.tv_usage_daily where unit = 'messages' and tenant_id = $1 and user_id = $2 and day between $3 and $4 limit 1`, [tenantId, userId, ...monthOf(at)])).rows.length > 0
    },

    /**
     * Bring a project's tables up to this version of Teovo (after an update that adds a migration), and give its role
     * its rights on any new table. Needs `ownerIn`. Returns the migrations applied; none when it was up to date.
     */
    async upgrade(projectId: string): Promise<string[]> {
      if (!o.ownerIn) throw new Error('teovo cloud: upgrade needs the ownerIn option')
      const p = await this.get(projectId)
      if (!p || p.schema !== nameOf(p.id)) throw new Error('teovo cloud: no such project')
      const applied = await o.ownerIn(p.schema, (query) => migrate(query, { features: FEATURES }))
      if (applied.length) await o.admin(grants(p.schema))
      return applied
    },

    /** Delete a project and everything it holds: its schema, its role and its keys. Can't be undone. False when there is no such project. */
    async remove(projectId: string): Promise<boolean> {
      if (!UUID.test(projectId)) return false
      const row = (await o.admin('select * from teovo_cloud.projects where id = $1', [projectId])).rows[0]
      if (!row) return false
      const p = info(row)
      if (p.schema !== nameOf(p.id) || p.role !== nameOf(p.id)) throw new Error('teovo cloud: this project\'s schema or role is not the one its id gives; not removed')
      open.delete(p.id)
      await o.close?.(p)
      await o.admin(`drop schema if exists ${p.schema} cascade; drop role if exists ${p.role}; delete from teovo_cloud.projects where id = '${p.id}';`)
      return true
    },
  }
}
