# Plan

Teovo is extracted from a live app (scoops) and goes public only after a second app (scobly) runs on it.
See [architecture](architecture.md) for how it works, [features](features.md) for what each release holds and
[security](security.md) for what it promises and how each promise is tested.

## Build phases

Each phase ends with a test in a real app.

1. **Safety net in scoops.** Record real conversations and replay them as tests against a scripted model.
   - Ends when: the saved conversations replay with the same cards and tool calls on every run.
   - Status: done in the scoops repository (10 recorded conversations).
2. **Build the packages.** The tool loop, the three tool types, cards with undo, screen context, limits, the run log, the tables, the setup command and the panel.
   - Ends when: every v1 row in [features](features.md) is built and tested here.
   - Status: done. Every v1 row is built and merged (pull requests 1–33), each checked by hand in the example shop where it can be seen (the "Checked in the app" column).
3. **Move scoops onto the packages.** Scoops' behaviour does not change; its phase 1 replays still pass. Starts only after phase 2 is finished.
   - Ends when: scoops runs on the packages in production, and a thread opens on a second device.
   - Status: built in scoops (its pull request 3, stacked on 2): all 10 recorded conversations replay the same, and it was
     checked locally with Gemini. Waiting until the product is finished: production migrations and the deploy are not done.
4. **Ready for other businesses (v1.1).**
   - Ends when: a second business uses the assistant in scoops with its own settings, limits and privacy notice.
   - Status: every v1.1 row is built and merged in Teovo (pull requests 34–39), checked by hand in the example shop;
     what is left is the test in scoops itself.
5. **Second app: scobly.** Long runs on a queue, done-checks, the run viewer and trace export.
   - Ends when: scobly's chat runs on the kit with its queue, resume and credit hold intact.
6. **A new app from day one.**
   - Ends when: a developer who did not write the kit has a working assistant without reading its source.
7. **Secure by default.** Teovo is positioned as the most secure AI assistant for an app
   ([decision 0002](decisions/0002-secure-by-default.md)). Every gap in [security](security.md) is closed, and the
   attack suite runs in CI with its pass rate published. Runs alongside phases 4 to 6; its gaps go before new v2 rows.
   - Ends when: security.md lists no gaps, and someone outside the team has tried to break it and reported back.
   - Status: the first six gaps (from a quick read, not an audit) are closed and the attack suite (34 attacks against a
     hijacked model) holds in CI. An internal review (29 Nov 2026) found 63 issues; its results are in security.md.
     Since then (1 Dec 2026): the npm supply chain is locked down, cards can be built from their payload (`describe`),
     a load review fixed hostile-document parsing and capped bursts, and the attacks ran on five Gemini models (all held).
     Left: the attacks on providers other than Gemini (needs an AI Gateway key), the weekly run in CI (needs a model
     key as a repository secret), and an outside test.
8. **Public release.** Docs site, example app and a versioning policy.
   - Ends when: someone outside the team installs it from the docs alone.
9. **Teovo Cloud.** A hosted service in two modes, priced by active user
   ([decision 0006](decisions/0006-teovo-cloud.md)). The packages stay MIT and complete. Its private beta runs
   alongside phases 7 and 8; nobody is charged before the outside pen-test.
   1. **Threat model.** The service's threats and promises go in [security](security.md) before any code.
      - Ends when: security.md has a Cloud section, each promise naming the test it will get.
   2. **Cloud data, private beta, free.** A private `teovo-cloud` repository (organisations, projects, API keys, one
      Postgres with a schema and a database role of its own per project, the dashboard). Here: a `@teovo/cloud` package with `cloudStorage` and
      `cloudFiles`, and `teovo login` and `teovo link` in the CLI.
      - Status: the client, the endpoint, signing by the app's own secret and the per-project schemas (`projects`)
        are built and tested on Postgres. Measured on the way: a reply makes about 23 storage calls, nearly all in
        sequence and about 12 before the model starts, so the latency to fix is those start-up reads in
        `@teovo/server`, not batching. The private `teovo-cloud` repository holds the service (accounts,
        projects, keys, usage, Free's cap, the run viewer), the data endpoint and the per-project schemas, which
        moved there from this repository; this one keeps the client and the wire format. It runs at
        cloud.teovo.dev. Left: publishing the client, checking email addresses, the CLI commands, and the gaps in
        security.md.
      - Ends when: the example shop and scobly run on it with no `tv_` tables of their own, and a long run resumes
        after its server is killed.
   3. **Billing.** Plans, the count of active users, the Free cap, the fair-use cap and invoices for extra users.
      - Ends when: a test project passes its cap and is billed, or stopped, as its plan says.
   4. **AI keys and models from the dashboard** ([decision 0010](decisions/0010-cloud-models.md)). Keys are sealed
      in the browser so only the app can open them; the app still calls the provider itself. Monthly and per-reply
      caps. Managed models (credits sold by Teovo, through a gateway) stay later.
      - Ends when: scoops answers with no AI key in its own secrets, a model changed in the dashboard answers within
        a minute with no redeploy, and a project at its cap stops with a sentence.
   5. **Public launch of cloud data**, with the public release (phase 8).
      - Ends when: someone outside the team goes from sign-up to a first reply without a database.
   6. **Hosted assistant.** The loop runs on Teovo Cloud; tools are endpoints in the app, called as the user; Confirm
      is checked by the app.
      - Ends when: the attack suite passes in hosted mode, and a card can't be applied by Teovo Cloud alone.
   7. **Larger customers.** Regions, SSO for the dashboard, a database per customer, an outside audit.

## Decisions

Settled on 27 Nov 2026 unless noted.

| Question | Decision |
| --- | --- |
| Name and licence | Teovo, MIT |
| Where the code lives | This repository, all packages together (npm workspaces) |
| Database | Postgres only. No browser-only history mode |
| Wire format | The Vercel AI SDK UI message stream with `data-*` parts. Confirmed by a trial: [0001](decisions/0001-wire-format.md) |
| Where a confirmed card is applied | **Changed while building:** on the server by default (`POST /cards/:id/confirm` calls the app's `apply`, as the user), which gives one place for the double-tap guard, the changed-record check and stored undo. An app can still apply in the browser through the panel's `onCard`. The original plan said browser for v1, server from v2 |
| Panel foundation | **Changed while building:** the panel uses the AI SDK's `useChat` directly. assistant-ui is still planned for attachments, markdown, edit and regenerate, but isn't a dependency yet |
| Follow-up suggestions | **Built:** both. The model offers up to 3 in the same reply (`suggest_follow_ups`, called with its answer, so no extra step; `followUps`, on by default), and the app's `suggestions` callback adds its own after. After outside text a tap only fills the box (#115) |
| Second app | scobly; parityai tests done-checks and version-restore undo |
| Log retention | Run steps 30 days; conversations and change history until deleted (`npx teovo prune --days N`) |
| Order of work | All Teovo pull requests are finished before scoops moves onto Teovo |
| Positioning (28 Nov 2026) | The most secure AI assistant for an app. Safe defaults, server-enforced rules, and a test for every promise: [0002](decisions/0002-secure-by-default.md) |
| Hosted service (30 Nov 2026) | Teovo Cloud, in two modes: cloud data first (the app keeps the loop and its tools), then a hosted assistant. Priced by active user; model fees separate: [0006](decisions/0006-teovo-cloud.md) |

## Risks

- **Shaped around one app.** Scoops is quick and single-request; scobly is queued and long-running. The interface isn't stable until both run on it.
- **Moving foundations.** The Vercel AI SDK changed major versions in 2026. Versions are pinned and used through thin layers.
- **Neighbours.** CopilotKit and Mastra cover nearby ground. Teovo's difference is security: acting as the user, confirm-before-write cards, outside text that can't give orders, and its tables arriving as one install with row-level rules.
- **A service holds customers' conversations.** Teovo Cloud makes "most secure" a claim about a service as well as
  about code. One project reading another's data would cost more than any bug in the packages.
- **A claim that must stay true.** "Most secure" is tested by the people who care most. Every promise needs its test, open gaps are listed in public, and a reported problem is fixed before new features.
