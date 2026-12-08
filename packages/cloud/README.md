# @teovo/cloud

Keep [Teovo](https://github.com/teovo-dev/teovo)'s data in a hosted store instead of your own tables: conversations,
cards, the run log, usage, settings, the audit trail, memory, reports, the long-run queue and files. No migrations.

**Private beta: not on npm yet, and no public service to point it at.** See
[decision 0006](../../docs/decisions/0006-teovo-cloud.md) and the Teovo Cloud section of
[the security model](../../docs/security.md), which lists what is built and what is still a gap.

```ts
import { createAssistant } from '@teovo/server'
import { cloudStorage, cloudFiles } from '@teovo/cloud'

const cloud = {
  key: process.env.TEOVO_CLOUD_KEY!,
  url: process.env.TEOVO_CLOUD_URL!,
  secret: process.env.TEOVO_CLOUD_SECRET!,   // your own, 32+ characters; never sent
}

export const teovo = createAssistant({
  storage: cloudStorage(cloud),
  files: { store: cloudFiles(cloud) },
  // identify, asUser, models, tools and cards stay exactly as they are: they run in your server.
})
```

- The key is a server key. `cloudStorage` refuses to start in a browser, and the service refuses a browser's request.
- `url` must be `https` (plain `http` only on the local machine).
- A call that fails throws `CloudError` and is not sent again.
- `secret` signs cards, undo data, queued jobs and tenant settings before they are stored, and checks them when they
  come back. One that was changed in the store is refused with `SealError`, so the store can't change what `apply`,
  Undo or a worker gets. Keep it for as long as the data: to rotate, pass `[newSecret, oldSecret]`.
  `sealedStorage(storage, secret)` gives the same guard on any other storage.

## The other half

`@teovo/cloud/endpoint` is the server these talk to. It takes a web `Request` and returns a `Response`:

```ts
import { dataEndpoint } from '@teovo/cloud/endpoint'

const data = dataEndpoint({
  // Everything that keeps projects apart is here: return this key's own storage, or null.
  project: async (key) => projectForKeyHash(await sha256(key)),
})
// POST /v1/data → data(request)
```

On Postgres, `@teovo/cloud/projects` gives each project a schema and a database role of its own, and keeps keys only
as hashes:

```ts
import { projects } from '@teovo/cloud/projects'

const all = projects({
  admin: (text, params) => (params ? adminPool.query(text, params) : adminPool.query(text)),
  // Every statement for a project runs as its role, in its schema.
  connect: (p) => { const pool = new Pool({ connectionString, options: `-c role=${p.role} -c search_path=${p.schema}` }); return (t, a) => pool.query(t, a) },
})
await all.setup()
const { project, key } = await all.create('Little Oven')   // the key is shown once
const data = dataEndpoint({ project: all.find })
```
