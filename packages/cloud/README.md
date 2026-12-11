# @teovo/cloud

Keep [Teovo](https://github.com/teovo-dev/teovo)'s data in a hosted store instead of your own tables: conversations,
cards, the run log, usage, settings, the audit trail, memory, reports, the long-run queue and files. No migrations.

**Beta.** The service is at [cloud.teovo.dev](https://cloud.teovo.dev): create a project there to get a key.

```bash
npm install @teovo/cloud
```

See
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

## The service

This package is the client only. The data service it talks to, Teovo Cloud at `https://cloud.teovo.dev`, is not
open source: create a project there to get a key. `@teovo/cloud/wire` is the format the two speak (the list of calls
and how values are carried), for anyone checking what leaves their server.
