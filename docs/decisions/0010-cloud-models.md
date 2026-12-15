# 0010. Teovo Cloud: AI keys and models set from the dashboard

Status: proposed, 15 Dec 2026. Nothing is built.

## Question

An app on Teovo Cloud still keeps its own AI key (for example `GEMINI_API_KEY`) and lists its models in code.
Changing a model or a key means a redeploy, and AI cost isn't shown beside usage. Can a project keep its keys for
Gemini, Anthropic, OpenAI and others in Teovo Cloud and pick its models there?

There are two ways to do it:

- **A gateway.** Teovo Cloud holds the keys and calls the provider. The app sends every model step to Teovo Cloud,
  which forwards it and streams the answer back.
- **Sealed keys.** Teovo Cloud holds the keys encrypted so that only the app can open them. The app fetches the
  sealed key, opens it and calls the provider itself, as it does today.

## Decision

1. **Sealed keys, not a gateway.** The app keeps calling the provider directly. Prompts and answers never pass
   through Teovo Cloud, and Teovo Cloud can't read the keys it holds.
2. **Only the app can open a key.** At start-up the app derives a key pair from `TEOVO_CLOUD_SECRET` (X25519, using
   HKDF with a fixed label) and gives Teovo Cloud the public half. The dashboard encrypts a pasted key in the browser
   with that public key: an ephemeral X25519 key, HKDF-SHA256 and AES-256-GCM, bound to the project, the provider
   and the key's id. The plain key goes from the person's browser to their app's server and nowhere else. The page
   needs JavaScript; without it, it says so and takes nothing.
3. **What Teovo Cloud keeps in plain text.** The providers, the model ids in fallback order, the spending caps and
   each key's last 4 characters. None of these opens anything. Each sealed key sits beside them.
4. **The app checks a new key.** Teovo Cloud can't try a key it can't read. The next time the app reads the list, it
   makes one tiny call per new key and reports "works" or "refused by the provider". The dashboard shows that, or
   "not checked yet" until the app has run.
5. **One line in the app.** It installs the providers it allows and hands them over. Nothing else changes:

   ```ts
   import { cloudModels } from '@teovo/cloud'
   import { createGoogleGenerativeAI } from '@ai-sdk/google'
   import { createAnthropic } from '@ai-sdk/anthropic'
   import { createOpenAI } from '@ai-sdk/openai'

   createAssistant({
     models: cloudModels(cloud, { google: createGoogleGenerativeAI, anthropic: createAnthropic, openai: createOpenAI }),
     storage: cloudStorage(cloud),
     /* … */
   })
   ```

   A provider the app didn't hand over can't be used, whatever the dashboard says. `@teovo/cloud` doesn't depend on
   any provider package itself.
6. **`models` may be a function** in `@teovo/server`: `() => Promise<LanguageModel[]>`, read at the start of each
   reply. `cloudModels` reads the list at most every 30 seconds, so a change in the dashboard reaches replies within
   half a minute without a redeploy. If Teovo Cloud can't be reached, the last list read is used. If no list has ever
   been read, the reply fails with a sentence saying so.
7. **Spending caps are part of the first version.** Each project gets a monthly AI cap in dollars, and optionally one
   per reply. The app counts against them using the usage rows it already stores (tokens per model) and a price table
   in `@teovo/cloud`, which the dashboard can override. At the cap, replies stop with a sentence, an alert goes out,
   and the dashboard shows it. The per-reply cap becomes `replyLimits.cost`.
8. **A tenant's own key still wins.** `tenantKeys` (a business pays for its own AI) is unchanged. A tenant with its
   own key answers on it; everyone else uses the project's keys from the dashboard.
9. **Keys can be rotated and removed.** Adding a second key for the same provider puts it first; removing one deletes
   the sealed copy at once. A new `TEOVO_CLOUD_SECRET` gives a new key pair, so the keys are pasted again (the
   dashboard says so). This is the same rule as stored cards and settings today.
10. **Every plan, Free included.** Holding a sealed key costs Teovo Cloud almost nothing. Selling AI usage (the
    "managed models" in decision 0006) stays later, and would need the gateway.

## Why

- **The gateway makes Teovo Cloud a bigger target for a small gain.** With the gateway, every customer's keys sit
  where the service can use them, and every conversation passes through it. A breach would spend customers' money and
  read live prompts. With sealed keys, a copy of the database, a staff member or a stolen project key gets ciphertext.
- **The legal pages stay nearly true.** They say Teovo Cloud doesn't call AI models. With sealed keys that is still
  so; the privacy policy and DPA only add that encrypted AI keys are held.
- **No new capacity.** A relay would hold one long stream open per reply on a service kept to one small instance
  under the US$50 budget. Sealed keys add one small read every 30 seconds per server.
- **No extra hop.** Model steps go straight from the app to the provider, as now.
- **What people asked for is still there.** Keys and models change in the dashboard without a redeploy, the app's
  code holds no AI key, and AI cost shows beside usage.

## What it costs

- **Someone in control of the running service could still get a key.** They could hand the dashboard their own
  public key in place of the app's, or change the page's script, and read the next key pasted. Sealing protects keys
  at rest, not from a service that was taken over while someone was typing. Two things limit it. The dashboard shows
  the app's key fingerprint, and the app logs the same fingerprint at start-up, so a swap can be seen. And a key that
  was already stored can't be read this way.
- **The app still holds the plain key while it runs.** That is the same as today, where it sits in an environment
  variable.
- **Caps are counted by the app, not enforced by Teovo Cloud.** A changed or broken app could go past them. The
  provider's own limits remain the backstop, and the dashboard says to set them.
- **The dashboard can't check a key straight away.** It shows "not checked yet" until the app runs.
- **Browsers need X25519 in Web Crypto**, which Chrome, Safari and Firefox have had since 2024–25; Node 20+ and
  Cloudflare Workers have it too. An older browser is told to use a newer one.
- **Changing `TEOVO_CLOUD_SECRET` means pasting the keys again.**

## Work

In this repository:

1. `@teovo/server`: `models` may be an async function, with a test that a reply uses the list read at its start.
2. `@teovo/cloud`: `cloudModels`, the key pair from the secret, opening and checking keys, the price table, caps,
   and new wire calls (`models.publicKey`, `models.list`, `models.report`). Tests: a key sealed for one project or
   provider doesn't open for another; a changed list or blob is refused; a cap stops a reply; the last list is used
   when Teovo Cloud is down.
3. `security.md`: promise C7 and the threats below, each with its test.
4. `AGENTS.md`, the README and `docs/features.md`: the one-line setup.

In `teovo-cloud`:

5. Tables for the providers, models, caps and sealed keys, per project. The wire calls.
6. A **Models** page for each project: add a key (sealed in the browser), pick and order the models, set the caps,
   see each key's status and last 4 characters, and see the app key's fingerprint. The Usage page gets AI cost per
   model and the month against the cap.
7. The privacy policy and DPA: encrypted AI keys are held; Teovo Cloud still doesn't call AI models. `LEGAL_VERSION`
   moves on.

Scoops moves first: its `GEMINI_API_KEY` goes into the dashboard, and the Worker secret is removed once a reply has
used the dashboard's key.

## Not decided

- Whether to offer the gateway later for managed models (credits sold by Teovo), and at what markup.
- Whether caps should also be per tenant.
- Which providers the dashboard lists first. Proposed: Google, Anthropic and OpenAI, then any Vercel AI SDK provider
  the app hands over.
