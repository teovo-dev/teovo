# 0010. Kept answers that apps can share: what tools showed, a lifetime per answer, roles, meaning

Status: accepted, 16 Dec 2026.

## Question

`cache` keeps the answer to a conversation's first question and gives it again when the same question comes back.
GeographyWorlds AI, a geography learning app, found it kept almost nothing: nearly every reply puts something on the
map through `ctx.show`, and a reply that showed something was never kept. So the app built its own answer library
next to Teovo. It serves answers through the `answer` hook, saves them in `on.reply` by reading the conversation back
from storage, decides per answer how long it stays right (how the water cycle works: two years; "recent earthquakes":
never), and matches questions by meaning with embeddings plus its own guards. Embeddings alone confused "volcanoes"
with "earthquakes" (cosine 0.82) and "India in 2000" with "India in 2020" (0.94).

Can Teovo do this itself, so apps don't each rebuild it, without loosening what a kept answer may hold?

## Decision

Four opt-ins on `cache`, and two more fields on `on.reply`. With none of them set, nothing changes: the same keys,
the same rules, the same stored values.

1. **`shown: true` keeps what tools put on the screen.** Each tool call's `ctx.show` data is kept with the answer,
   with that call's name and its input and output as in the run log (redacted, clipped). On a hit, each goes to the
   browser again as a transient `data-shown` part marked `replayed`, with an id of its own, before the words. The
   React provider has no tool call to pair it with, so it hands it to `onToolResult` / `useToolResult` when the reply
   ends, once, as a result of its own. As in a live reply, it is never saved with the conversation and a reopened
   conversation hands nothing over. A kept value with shown data is no hit when `shown` is off (the words alone
   would leave the map where it was).
2. **`keep(reply)` decides per answer.** It runs only for replies that already passed every rule below, with the
   question (redacted), the words, the tools called with their input, the views and the shown data. `false` or
   `null` keeps nothing; `{ seconds }` sets the lifetime; `{ tags }` go to the store. A throw goes to `on.error` and
   keeps nothing. It cannot keep anything the rules refuse.
3. **`AnswerStore.set` gets a fourth argument**, `{ question, tags, scope }`, and stores may add `retire(tag)`
   (the default store has it). Keys stay hashes; the question in this argument is the only place a store sees it.
   Existing stores ignore the argument and keep working.
4. **`anyRole: true` leaves the role out of the key**, for apps whose roles have the same tools and see the same
   data (a learning app with students and teachers). The key holds a marker in the role's place, so it never equals a
   key made with a role. A kept answer records the tools it used; it is not given to a person whose role lacks one of
   them or whose tenant switched one off. `teovo audit` lists it as the check `answers-across-roles`.
5. **`similar: { embed, min?, accept?, limit? }` matches by meaning.** On a miss for the exact question, the question
   is embedded and the store's `near(scope, vector)` gives the closest kept questions in the same scope: everything in
   the key except the question (who may share it, role, screen, settings, prompt version, mode, the app's `key`). A
   candidate is taken when it scores at least `min` (default 0.9, higher than GeographyWorlds' 0.8 because Teovo has
   no guards of its own) and the app's `accept(asked, kept, score)` agrees. The vector is computed once and reused
   when the answer is kept. An embedder that fails sends the question to the model. `createAssistant` refuses a store
   without `keepVector` and `near`. `teovo audit` lists `similar` without `accept` as the check `answers-by-meaning`.
6. **`on.reply` gets `views`, `shown` and `kept`**, so an app can record an answer without reading the conversation
   back from storage.

## What stays the same

Every rule that keeps an answer out of the cache holds whatever these options say: no card, report, form or tick
list; no outside text (fenced fields, pictures, the screen summary unless trusted, tool errors); no browser tool; no
failed tool, joined message, reply limit or miss; no memories when shared; only a conversation's first message, in
words alone, not Try again and not a message the app started. A kept answer's buttons are checked again when read
back, so they still open only the app's own pages, and its follow-ups are put in the box after outside text as before.

## Risks, and why they are accepted

- **Shown data reaches others.** `ctx.show` data is not redacted; it was for one person's screen. With `share` it
  now reaches others, as the answer's views already did. It was read with the first asker's access, so the same rule
  applies: share only what everyone it reaches may see. That is the app's call, made by turning both on.
- **Roles that differ.** With `anyRole` an answer written with one role's tools reaches every role. The tool check
  catches the plain case (the tool is not theirs); it can't catch a tool that returns different data by role. Hence
  opt-in and the audit check.
- **The store holds questions.** With `similar`, and with `set`'s new argument, a store sees questions in clear
  (with `redact` applied). Keys stay hashes; the app picks the store.
- **Near is not the same.** A wrong match gives a confident wrong answer. The default `min` is high, `accept` is how
  an app adds what must be equal (places, years, numbers, topic words), and the audit asks for it.

## Not done

- No vector index in `@teovo/db`: the default store keeps vectors in memory, and an app with a database brings a
  store with `near` (pgvector, a KV with vector search). A Postgres store can follow once an app needs it.
- No admin screen to list or retire kept answers; `retire(tag)` is the hook for the app's own.
