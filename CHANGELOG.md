# Changelog

## 0.2.24

### Fixed

- **Chat:** a slow scroll up from the end of a conversation is no longer pulled back down. The panel went to the end
  each time it rendered while the person was within 40px of it; now any scroll up stops that, and coming back near the
  end follows new text again.

## 0.2.23

### Fixed

- **A model that stalls is not waited on again in the same reply.** Each step of a reply (after each round of tool
  calls) began at the first model again, so a model that stayed silent past `timeouts.firstChunkMs` cost that wait once
  more at every step, and a long reply with several rounds of tools ran past `totalMs` and was stopped. Once a model
  stalls, the rest of that reply goes straight to the model that answered.

## 0.2.22

### Fixed

- **A question sent while a remembered conversation is still loading** (an app that opens on a question from its
  address, `/?q=…`, right after a reload) is no longer stopped and replaced when that conversation arrives. The
  conversation that loaded late is dropped, so the reply goes on streaming and its tool results still reach
  `onToolResult`; before, they were marked as seen and never played. Opening a conversation is dropped the same way
  after a new chat or another open.
- **Chat:** the user's own bubble shows its text selection, and tooltips are no longer cut off.

## 0.2.21

### Added

- **`answers: false` on `defineView`** marks a view that supports the answer without being it (an illustration, a
  photo kept beside the words). It is drawn as before, but showing it no longer counts as the answer: a reply that
  shows only such views and ends with no words still gets the ask to answer in words. Views without it are the answer,
  as before (default `true`).

## 0.2.20

### Added

- **Full screen and Download on every view and picture in a message.** One frame holds the two buttons in its corner
  (shown on hover or keyboard focus, always on touch screens). Full screen opens a viewer over the whole page that
  draws the view again, still working (a chart switches to its table, a drawing keeps its chips); Escape, ✕ or a
  click beside it closes it, the keyboard stays inside, and focus goes back after. Download offers what suits each
  kind: a picture as its file (the phone's share sheet), a table as CSV, copied for a spreadsheet, PNG or PDF; a chart
  as PNG, SVG, CSV or PDF; a record and tiles as PNG or PDF; an html drawing as a web page or PDF. Choices and forms
  get no frame.
- **An app's own view gets it too.** `views` on `AssistantPanel` takes `{ draw, expand, export }` as well as a
  component: Full screen draws it with the new `expanded` prop, and `export: (data) => [{ label, file, name }]` gives
  its files. Without `export` it offers a picture of what it shows; `export: false` and `expand: false` turn them off.
- **`expand={false}`** on `AssistantPanel` turns Full screen off; `share={false}` still turns every Download off.
- **`labels` on `AssistantProvider`** words the viewer and the menu in the app's language (`defaultLabels` lists them).
- **`ViewFrame`, `FullScreen` and `DownloadMenu`** for an app's own screens, with `viewDownloads`, `svgFile`,
  `printHtml` and `sheetTsv`.

### Changed

- The CSV and PDF links under tables, charts, records and tiles moved into the Download menu. The picture viewer
  (`.tv-zoom`) is replaced by the full-screen viewer, which also saves the picture.

## 0.2.19

### Fixed

- **The "Jump to latest" button no longer covers the suggestion chips.** It sat a fixed distance above the bottom of
  the panel, so chips, attached files or a notice below the conversation could slide under it. It is now pinned to
  the bottom of the message list itself.

## 0.2.18

### Added

- **`formatText` on `AssistantPanel`: rewrite reply text before it is shown.** Called with the whole text so far on
  every update while a reply streams (`streaming: true`) and on the finished reply, for the user's messages too
  (`role`). Teovo's Markdown and link rules still draw the result, unlike `renderText`, which replaces them; Copy and
  Read aloud use the rewritten text.
- **`stripHtml(text, { streaming })`.** Turns HTML a model wrote into its reply by mistake
  (`<div style="…"><span>…</span></div>`) into Markdown instead of showing the tags: bold, italics, line breaks,
  headings, list items and links survive (links still go through the link rules), `<style>` and `<script>` go with
  their contents, code and outside-text markers are left alone. With `streaming`, a tag still being written at the end
  is held back. Use it as `formatText={(t, m) => m.role === 'assistant' ? stripHtml(t, m) : t}`.

## 0.2.17

### Added

- **The chat can fill the screen.** `AssistantSheet` has a full-screen button in its header (wide screens): earlier
  chats sit in a column on the left, with New chat and search, and the conversation in a centred column, as in a chat
  app. Escape or the same button goes back to the docked or floating chat, and so does a button in the chat that opens
  one of the app's screens, so the person sees it. It isn't remembered, and it never opens by itself at the start.
  `fullScreen={false}` hides the button; `layout="full"` starts there when the person opens the chat. While full,
  `<html>` gets `data-tv-sheet="full"`.
- **`AssistantPage`: the chat as a screen of its own.** The same layout for apps where the chat is the main view:
  `<AssistantPage><AssistantPanel /></AssistantPage>` in the app's main area (give it a height). Below 900px the column
  of earlier chats gives way to the header's History button.
- **Kept answers that apps can share** ([0010](docs/decisions/0010-shared-answers.md)). Four opt-ins on `cache`;
  with none set, nothing changes (the same keys and stored values).
  - `shown: true` keeps replies whose tools used `ctx.show`. What each call showed is kept with the answer and sent
    again on a hit as a transient `data-shown` part, which `@teovo/react` hands to `onToolResult` /
    `useToolResult` once, with the call's input and output as in the run log. Before, such a reply was never kept,
    so an app whose replies put something on a map kept almost nothing.
  - `keep(reply)` decides per answer: `false`/`null` keeps nothing, `{ seconds }` sets its lifetime, `{ tags }` go
    to the store. `AnswerStore.set` gets an optional fourth argument `{ question, tags, scope }`, and stores may add
    `retire(tag)` (`memoryAnswers` has it).
  - `anyRole: true` shares answers between roles (the role leaves the key), never with a role that lacks a tool the
    answer used. `teovo audit`: check `answers-across-roles`.
  - `similar: { embed, min, accept, limit }` gives the answer kept for a question that means the same, within the
    same scope, when it scores at least `min` (default 0.9) and the app's `accept` agrees. Needs a store with
    `keepVector` and `near` (`memoryAnswers` has them). `teovo audit`: check `answers-by-meaning` without `accept`.
- **`on.reply` tells `views`, `shown` and `kept`**: the views a reply showed, what its tools sent with `ctx.show`,
  and how long the answer was kept, so an app can record answers without reading the conversation back.

## 0.2.16

### Fixed

- **Replies end in words, not in silence.** Gemini calls `suggest_follow_ups` together with its look-ups and no text,
  and the reply stopped right there, so almost every reply needed the extra "answer in words" call at the end. Now
  follow-ups end the reply only once it has words; before that it carries on and writes them. In GeographyWorlds AI
  that extra call went from nearly every reply to none in 32.
- **The ask for words can no longer end in silence too.** After a step limit cut its look-ups short, Gemini called a
  tool even when told to use none, and the person saw "I could not put an answer together". The ask now goes with no
  tools at all and the reply's tool calls told as notes (`inWords`, exported), so all the model can do is answer.

## 0.2.15

### Changed

- **The chat starts open.** With `AssistantSheet`, the chat is now open when the app loads wherever it sits beside
  the page (wide screens, docked or floating), so people see the assistant without finding its button. It stays
  closed at the start where it would cover the page (phones, or `modal` set to true), and it takes no keyboard focus
  when it opens this way. A person who closes it keeps it closed for that browser tab. To keep the old behaviour, set
  `defaultOpen={false}` on `AssistantProvider`; `defaultOpen` (true) still opens it everywhere. If the app's layout
  doesn't make room for the docked panel yet, add
  `html[data-tv-sheet="docked"] .app { margin-right: var(--tv-sheet-width) }`.
- **`onCard` no longer gets kinds the server applies.** With `onCard` set on `AssistantProvider`, a card whose kind
  has an applier on the server (in `cards`, not `inApp`) now goes to the server alone: before, `onCard` ran for it
  and then the server applied it too, so the change could happen twice, and a refusal from the server (a role,
  `allow`, an old card) left the card showing Done. `onCard` still gets `inApp` kinds and kinds with no `cards`
  entry; use `onCardDecided` to hear about the others. The server lists those kinds in `GET …/policy`
  (`serverCards`); with an older server the provider behaves as before.

### Fixed

- **The prompt names only the views an app has.** The rule about views told the model to call `show_table`,
  `show_record` and `show_chart` whenever the app had any view, even one with only its own (a map stage). Asked for a
  list ("top 10 lithium producing countries"), Gemini then tried a tool it hadn't been given and ended with no words,
  so the person saw "I could not put an answer together". The rule now names only the built-in views that are on;
  with all of them on it is unchanged (`viewsRule(views)`, exported).

### Added

- **`reachRule`**: the rule that the model knows the app only through its tools and screens (so it never says the app
  lacks a feature) can be replaced with a string, or left out with `false`, for an assistant that also answers from
  general knowledge (a tutor, a guide). Default unchanged.
- **`formats` can be a function** of the person and their screen, e.g. to write money and dates the way the reader's
  language does. Its answer is checked each time; one `Intl` doesn't know falls back to the defaults and goes to
  `on.error`.

## 0.2.14

### Added

- **More of the look comes from the app's design.** New `theme` fields: `accentFill` fills the send button, the open
  button, Confirm and other primary buttons with any CSS background, so a gradient works (`accent` stays a colour for
  links, focus rings and charts); `blur` frosts what is behind a see-through `background`, and is off unless set;
  `shadow` replaces the sheet's and the open button's shadows; `headingFont` sets the header title, the welcome text
  and report titles; and `subtle`, `error`, `success` and `warning` set the matching colours. Every default is
  unchanged.
- **The sheet can sit on the left.** `<AssistantSheet side="left">` docks, floats and puts its open button on the left
  on wide screens; phones keep the bottom sheet. While it is open beside the page, `<html>` gets
  `data-tv-sheet-side`, so the page can make room on that side. `width` sets the docked panel's and the floating
  window's width (default 440px).

### Changed

- Inside the sheet, the panel and its header no longer paint their own background over the window's, so a
  see-through `background` isn't doubled. With an opaque background nothing looks different.

## 0.2.13

### Changed

- **Save as a picture looks like the chat.** The picture of a reply is now a copy of the reply as the panel shows it:
  the same fonts, colours, cards, tables and charts, without its buttons, time, steps or export links. Where it can't
  be copied (a drawing in a frame, a browser that refuses), it is drawn from the reply's pieces as before.
  `elementPicture(el, { name, date })` is exported.

### Fixed

- **The buttons under a reply say what they do at once.** Hovering or tabbing to one shows its name right away; the
  browser's own tooltip took a second or more.
- **Read aloud stayed silent in Chrome.** It cancelled any reading and spoke straight after, and Chrome drops an
  utterance spoken right after `cancel()`. It now cancels only when something is playing and then waits a moment, and
  otherwise speaks inside the tap (Safari on a phone reads nothing later).

## 0.2.12

### Fixed

- **CSV files from Windows can be attached.** Windows names a `.csv` as an old Excel sheet
  (`application/vnd.ms-excel`) when Excel is installed, so the panel refused it even with `DOCUMENT_TYPES` on. The
  panel now sends a `.csv` with that type as `text/csv`; an `.xls` keeps its type.
- **No empty line under each message.** The time of a message took a line of its own, hidden until the pointer was
  over it, which left a gap above the buttons. It now sits in the row of buttons and shows with them.
- **The send arrow keeps its colour.** `.tv-panel button { color: inherit }` outranked `.tv-send`, so the arrow took
  the text colour (dark on a dark accent) and ignored `accentText`.

## 0.2.11

### Added

- **`@teovo/cloud` on npm.** The client for [Teovo Cloud](https://cloud.teovo.dev), which keeps the assistant's data
  (conversations, cards, the run log, usage, settings, the audit trail, memory, reports, the long-run queue, files)
  so the app needs no Teovo tables or migrations: `storage: cloudStorage({ key, url, secret })` and
  `files: { store: cloudFiles(…) }`. Models, tools and cards still run in the app's own server. Published after the
  other packages' 0.2.11, at the same version. Its data endpoint is part of the hosted service and is not in this
  repository.

### Changed

- **A reply reads its conversation's messages twice, not four times.** One message in an existing conversation
  called `storage.listMessages` 4 times (5 with `titles`); now 2: once when the request comes, shared by the
  duplicate check, the history for the model, the outside text the conversation has read and the "first message?"
  check for titles, and once near the end to see a message sent mid-reply. A new conversation reads once (it was 3).
  Store calls per reply go from 18 to 16 (17 to 15 for a new conversation). With a store reached over the network
  (`supabaseStorage`, a hosted store) each read saved is a round trip. Nothing about `Storage`, what is saved or
  what is sent changes.

## 0.2.10

### Fixed

- **A drawing's frame fits it.** `show_html` now asks the model for `height`, worked out from what it drew (a rule
  per line, grid row and box, plus about 10%), instead of an optional guess with a 360 px default. Calendars and
  timelines that left half the frame blank are now within about 15 px of the drawing. The frame can't measure its
  drawing, because it runs no scripts and shares no origin with the page.
- **The "after reading" line only where outside text was read.** The audit has a new check, `screen-untrusted`, for
  a `screen` without `screenTrusted`: the whole summary then counts as outside text, so every card on a screen says
  "after reading screen" and none applies by itself. Upgrading: if only part of the summary comes from outside the
  app (a customer's note), wrap that part with `ctx.untrusted(note, 'customer note')` and set `screenTrusted: true`.
  The line then shows, naming the note, only when such text is on screen. Nothing changes for apps that leave it as
  it is. examples/shop now does this.

## 0.2.9

### Added

- **Model-written HTML** ([0009](docs/decisions/0009-html-view.md), `html: true`, off by default): `show_html` draws
  what the views can't, a timeline, a week calendar, a heat map, a diagram, as HTML, CSS and SVG in an
  `<iframe sandbox="">` with no scripts and a policy that loads nothing. The markup is checked on the server (the
  model is told what to fix) and again in the panel. Each drawing has a `summary` (read aloud, shared and printed in
  its place) and up to 4 `actions`, drawn as chips outside the frame. `{ maxChars, perReply }` (defaults 30 000 and
  2). `teovo audit` lists it as a check. React: `Html`, `safeMarkup` and `htmlDocument` are exported, and the panel
  draws `html` views by default.

## 0.2.8

### Changed

- **The read-only views are on by default.** An assistant with no `views` option can now show a chart, table, tiles,
  record card or choices in a reply (before, it had no `show_*` tools and said it couldn't draw a chart). The form view
  comes on when `forms` has handlers; tick lists still need `picks`. Upgrading: an app that passes `views` is
  unchanged; one that left it out gains these tools and the views rule in its prompt, which costs a few hundred
  tokens per reply. Pass `views: false` to keep the old behaviour. `viewsFor(views, forms)` gives the list used.

## 0.2.7

### Added

- **The chat no longer says the app lacks a feature it has** ([0007](docs/decisions/0007-screen-actions.md)). Every
  assistant is now told it knows the app only through its tools and screens, so when it can't do something it says it
  can't do it from the chat, names the likely screen and offers it. `noDeniedFeatures` is a done-check for the replies
  that still say "there is no such feature"; `teovo audit` asks for it when the app has screens.
- **`screens[].actions`**: what each screen's buttons do, each linked to the `tool` that does it from the chat or
  marked `onScreen: true`. The model hears the whole list, for every screen, not only the open one. `createAssistant`
  throws when an action names a tool it doesn't have.
- **`teovo.coverage()` and `npx teovo coverage <module>`**: a gap for each listed action with neither a tool nor
  `onScreen` (exit 1), and checks for screens with no list and propose tools on no screen.
- **A development check in the panel** (`checkScreen` on `AssistantProvider`, on unless `NODE_ENV` is production):
  it warns in the console about buttons on the open screen that the screen's `actions` don't name. Mark parts of a
  page it should skip with `data-teovo-ignore`. New route: `POST …/screens`.
- **The screen map** ([0008](docs/decisions/0008-screen-map.md), `screenMap`, on by default): in production the panel
  reports the labels of each screen's buttons (not those in rows, lists or the chat; `reportScreen={false}` turns it
  off). The server keeps them by screen pattern, drops labels that look like data, and once a label was seen by 3
  people (and on 3 records, on a screen like `/orders/:no`) tells the model it is a button on that screen, which it
  can point to with `open_screen` but not press. `<ScreenMap />` lists them for admins, with Hide. New routes:
  `POST/GET …/screens/seen`, `POST …/screens/seen/hide`. `teovo prune` deletes rows not seen within `--days`.

### Upgrading

- One more paragraph in every reply's instructions (`REACH_RULE`, about 110 tokens).
- In development the console may now list your screens' buttons until each screen has `actions`.
- Run `npx teovo migrate` (0041, `tv_screen_controls`; on Supabase, `teovo generate` first). Without the table the
  report route fails quietly and the map stays empty. `screenMap: false` turns it off.

## 0.2.6

### Fixed

- **"I could not put an answer together" after a turn whose tool calls never ran.** Gemini can end a turn with tool
  calls (cards, say) and a finish reason the AI SDK doesn't run tools on. Nothing was done, and the next request (the
  ask for words, a done-check's retry, or the next message) failed with `AI_MissingToolResultsError`. Now such calls
  are answered as not run, and the reply carries on once with tools on, so the model makes them again (each card
  once). It is reported through `on.error`.
- **"Requests ending with a model turn are not supported" from Gemini.** A step of one empty text part (only a thought
  signature) was sent back as the last turn when the reply carried on. Empty model turns are now left out of every
  request.
- **Cards shown twice after a done-check.** When a check refused a reply's words, Gemini often called the same propose
  tools again in the rewrite, and each card was made twice. In a rewrite, a propose call with the same tool and input
  as a card already made in that reply now gets the earlier result back instead of a new card.

## 0.2.5

### Upgrading from 0.2.4

- **Run `npx teovo migrate`** (or `migrate(query, …)`) before deploying if you use `memory`: saving a memory now
  writes the new `pinned` column (0037). Two more small migrations add a `seal` column (0038 on `tv_memories`, 0039 on
  `tv_proposals`); nothing in `@teovo/server` reads it (it is for stores an app doesn't run itself), and an app that
  hasn't run them keeps working.
- **Changed default:** what a `browserTool` reads now counts as outside text (see below). Set `trusted: true` on a
  browser tool whose screen never shows text written outside the app to keep the old behaviour.

### Added and changed

- **Changed: what a browser tool reads counts as outside text.** A `browserTool`'s answer is now fenced for the model
  and cards made later in that conversation are labelled and wait for Confirm, as with the screen summary; before,
  this happened only with `untrusted` set. `untrusted: 'name'` still names the source (default `screen`). If what is
  open on that screen never holds text written outside the app, set `trusted: true` to get the old behaviour;
  `teovo audit` lists `browser-tool-trusted` for it. The model now gets the answer as fenced JSON text.
- **Memory, second round.** Six additions to `memory`; all optional, and `memory: true` behaves as before.
  - *Who writes for everyone.* `memory: { business: { roles: ['owner'] } }` lets only those roles save a business
    memory (others are told, and can keep it for themselves). `business: { approval: { roles: ['owner'] } }` sends
    each one to an approver (`<Approvals />`); the memory keeps who asked. `teovo audit` lists a new check,
    `business-memory-open`, while neither is set.
  - *Picking.* `memory.embeddings` picks by meaning as well as words once a person has more memories than fit in a
    reply. A memory can be pinned so every reply gets it: Pin in `<MemoryList />`, `PATCH …/memories/:id { pinned }`.
    **Run `npx teovo migrate` (0037)** before deploying: saving a memory writes the new `pinned` column.
  - *Languages.* A correction is noticed in Hindi and Hinglish as well as English; `memory.learn.pattern` adds your
    own languages' words. Lessons are written in the person's language.
  - *Upkeep.* Memories no reply has used for `staleDays` (90) are marked "not used lately". Suggestions nobody kept
    or dropped for `suggestionDays` (30) are removed (`npx teovo prune --suggestion-days 30` does it in the database).
    At the limit, the sentence names the least used.
  - *From your code.* `teovo.memories.add({ identity, text, forEveryone?, pinned? })`, `.list(identity)` and
    `.remove(tenantId, id)`; `on.memory(event)` hears every save, suggestion, keep, drop, change and forget. The run
    log has a `memories` step saying which memories a reply was given.
  - *Recall.* `memory: { recall: true }` adds a read tool, `recall`, that looks through the person's own earlier
    conversations. What it finds is outside text, so cards made later in that conversation wait for Confirm
    ([decision 0006](docs/decisions/0006-recall.md)). `teovo audit` lists `recall-on`.
- **Fewer waits on the store before a reply starts.** The settings and the limit reads go out together, the
  conversation's row is read once per request, and its cards and messages are read together: a message in an existing
  conversation waits on its store 10 times before the model starts, down from 16. Nothing to change.

## 0.2.4

- **The run viewer follows a whole reply.** It shows the pictures sent with a message, readable steps, and each card's
  outcome (who decided, when, and what it changed; `cards[kind].changed` on an applier gives the words and a link).
  Admins only, as before.
- **A reply cut off at the model's output limit is carried on.** When the provider reports that the last step ended
  with finish reason `length`, the reply carries on once from where it stopped, with tools still on, and the words
  that follow join the cut-off text as one piece (in the panel, and in the saved conversation). Nothing to set up. A
  reply cut off a second time stays as it is. The carry-on is one more model step, counted in `replyLimits` and usage.
- **Traces go to your collector.** `traces: { send: postTrace('https://…/v1/traces', { headers }) }` sends every
  reply's OpenTelemetry trace (OTLP JSON: a span for the reply, one per tool call and done-check) to a collector as
  the reply ends: an OpenTelemetry Collector, Grafana Tempo, Honeycomb, Langfuse. It is sent after the reply, so a
  slow or failing collector never holds one up; a failed send goes to `on.error`. By default the trace carries names,
  timings, statuses, models, tokens and ids only; `content: true` adds tool inputs and results (as the run log has
  them, after `redact`), refused replies, tool error text and rating notes, and `teovo audit` then lists
  `traces-with-content`. `send` can be your own function (it also gets whose run it was, to skip some or pick a
  destination per tenant). `runTrace(run, { content: false })` builds the same lean trace. On Workers pass the
  ExecutionContext (`teovo.fetch(req, ctx)`). Server only: no migration, nothing to change in the panel.
- **Read aloud says when the browser stays silent.** A browser whose speech is stuck takes the text and never starts
  or reports anything, so the button sat on Stop reading for good. Now, if reading has not started after 4 seconds,
  the panel tries once more in the browser's default voice, and after another 4 frees the button and says the
  browser didn't start reading. Browser only: no server change, no migration.
- **Modes: a menu of ways to answer.** `modes` lets the person pick how the assistant answers from a menu beside the
  message box, e.g. Quick and Thorough. Each mode names its `models`, how hard they think (`reasoning`: none to max,
  or `providerOptions` for one provider), who may pick it (`roles`) and its own `replyLimits`. The browser sends only
  the mode's name: the server looks it up, checks the role, and uses `defaultMode` for anything else. A tenant's own
  key still answers on its own models; `modelsOff` holds in every mode; `cache` keeps an answer per mode. `route`,
  `replyLimits` and `spend.hold` are told the mode; the run log, the trace (`teovo.mode`), the reply's metadata and
  `on.reply` say which one answered. `teovo.start({ mode })` and `useAssistant().ask(text, { mode })` ask in a mode
  from the app; `useAssistant()` has `mode` and `setMode`. The menu shows when a person has two or more modes;
  `<AssistantPanel modes={false} />` hides it. `workersAi` now follows the call's reasoning level. `teovo audit` lists
  a new check, `costly-mode-for-everyone`. Run `npx teovo migrate` (0036: `tv_runs.mode`) before turning `modes` on
  with `postgresStorage` or `supabaseStorage`; apps without modes need nothing. A provider option that sets
  thinking itself wins over `reasoning` (Google: a `thinkingBudget` in the mode's `providerOptions` or in the model's
  default settings), so set the budget in the mode when the model already has one. The example shop now uses `modes`,
  `answer`, `cache`, and `ctx.show` with `useToolResult` (its Orders screen shows the orders the assistant looked up).
- **Data for the screen that the model never reads.** In a tool's `run`, `ctx.show(data)` sends data to the app's own
  screen (a place's outline for the map, a quiz's questions) while the tool returns only the short answer the model
  needs: fewer tokens, and nothing for the model to read back. The app gets it as `shown` in `useToolResult` and
  `onToolResult`, with that call's result. It goes to the person's own browser as it is (not through `redact`), is
  not saved with the conversation or in the run log, and a reply that showed something is never kept by `cache`. At
  most 200,000 characters of JSON. No migration.
- **Tool results for the app's screen.** `onToolResult` on `AssistantProvider`, and `useToolResult(name, handler)`
  in a screen, hand the app each tool's result as the reply is written: a map moves or a preview opens while the
  assistant is still working. Each tool call is handed over once, before `onReply`, and only for a reply written in
  this browser: a conversation opened from History or after a reload replays nothing. The output is what the model
  saw, so fields hidden by `redact` stay hidden. Browser only: no server change, no migration.
- **Answers without a model.** `answer` lets the app answer a message itself: a command it knows, a fact straight
  from its data. It is asked before every reply to a person's message (return nothing to let the model answer), again
  when the limit is reached, and when no model can answer (every model off or failed before writing anything; `models`
  may now be empty when `answer` is set). The answer is a reply like any other (saved, in the run log as `app`,
  `on.reply` with `source: 'app'`), counts against no limit and holds no spend. No migration.
- **Answer cache.** `cache` keeps the answer to a conversation's first question and gives it again when the same
  question is asked again (default: for a day, to the same person only; `share` widens it within a role). Only plain
  answers are kept: never one with a card, a report or outside text. `store` takes a KV or Redis; the default is the
  server's memory. `teovo audit` lists a new check, `shared-answers`, when `share` is `'tenant'` or `'everyone'`. No
  migration.
- **Share and download.** Under each reply, a button makes a picture of it (its words, tables, charts, records and
  tiles) and hands it to the phone's share sheet (WhatsApp), or saves it on a desktop. Under each table and chart:
  CSV and PDF (the browser's own Save as PDF); under a record and tiles: PDF. Everything is made in the browser from
  what the reply already shows. On by default; `<AssistantPanel share={false} />` turns it off. No migration.

## 0.2.3

A security release. Upgrade if your app takes documents in the chat (`attachments` with `DOCUMENT_TYPES`): a crafted
HTML or Office file could hold the server for minutes.

### Upgrading from 0.2.2

- No migration and no breaking change.
- `teovo audit` lists a new check, `card-without-describe`, for each card kind without `describe` (see below). It is a
  check, not a risk: a test that asserts no risks still passes. Add `describe`, or accept it in `auditAccepted`.
- A few new refusals, all 429 with a sentence the panel shows: more than `limits.maxRunning` readers or recordings at
  once per person, more than 6 live streams or long polls per person on a server, and more than 10 messages added to
  one running reply.

### Security

- **Hostile documents.** The HTML, Word, Excel, PowerPoint and OpenDocument readers used patterns that took quadratic
  time on a file of opening tags with no closing ones (`<script ` 80,000 times took minutes; a small zip unpacking to
  20 MB was enough). Tags are now read in one pass, and documents are read after the limits check.
- **Two routes skipped the sign-in checks.** Renaming a conversation and choosing a reply version called `identify`
  directly (no failed-sign-in brake, no refusal of an identity with no tenant or tenant `'*'`) and read a body of any
  size. Both now go through the same checks as every route, with a 4 KB body.
- **Cards built from their payload.** `cards[kind].describe(payload, ctx)` returns what the card shows (title, before,
  after, lines, items). Teovo uses it for every card of that kind, from a tool, form or tick list, and drops what the
  tool wrote, so a card can't show one amount and apply another.
- **Bursts and floods.** Readers and voice run at most `limits.maxRunning` at once per person; a thumbs-down note asks
  the model for a lesson once per reply; refused requests and admin views go on the audit trail once a minute per
  person, so it can't be flooded; suggestions (15 s), completions (60 s), view refreshes (5 s) and the audit-trail check
  (60 s) are kept briefly per person, never shared.
- **Supply chain.** CI and the release build install with no install scripts, check that every dependency comes from
  the npm registry with a hash and a registry signature, fail on high advisories, and fail a release that would
  publish a test, fixture or `.env` file. GitHub Actions are pinned to commits. cross-spawn (through `@ai-sdk/react`) is
  7.1.2 in the lock file (critical advisory GHSA-ghv9-86vm-4v8m); apps get it on a fresh install.
- **Real models.** The attack suite ran on gemini-3.8-flash and gemini-4-neon: 66 of 66 held. Results in
  `docs/security.md`.

### Fixed

- **A reply no longer fails when the model calls a tool with tools off.** gemini-3.8-flash sometimes called
  `suggest_follow_ups` on the last step of a reply, and the whole reply failed ("could not finish"). The call is
  dropped and its words are the answer.
- **Money in views stays the tools' own numbers.** A memory like "show money in lakhs" made a model write ₹3,150 as
  0.0315 in a money column, shown as ₹0.03. Table, record, chart and tiles views refuse money with more than 2 decimal
  places, telling the model why.

## 0.2.2

### Upgrading from 0.2.1

- No migration and no breaking change. Two new options are off until you set them: `replyRules` and `replyTool`.
  On Gemini, both make replies faster; together they took Scobly's chat on Teovo to the same speed and cost as its
  own chat.

### New

- `replyRules`: the app's rules for how to write a reply go beside the user's last message instead of in the
  system prompt (for the model only, never stored). Gemini thinks far less with them there: on Scobly's chat a
  first call that thought for about 1,000 tokens in 4 or 5 tries of 10 did so in 0 to 1 of 10. Teovo's own rules
  stay in the system prompt.
- `replyTool: true`: the model answers by calling a `reply` tool (its words and follow-ups) instead of writing text,
  so a reply that shows a card or offers follow-ups takes one model turn instead of two. Gemini never writes words in
  a turn that calls a tool; on Scobly's chat this took the last step of a reply from two calls to one. The panel and
  done-checks see an ordinary reply. A `reply` sent beside a tool that reads or changes data is dropped, and the model
  answers after it. `withReplyTool(model)` does the same for one model.

### Fixes

- A change applied at once (`risk: 'low'` or `'none'`) told the model only "say it is done". What the applier's
  `note` says now reaches the model too, so work that was only started ("Started: results in a minute or two.")
  isn't called finished.
- A reply whose last try (asked for words with tools off) wrote the answer and then ended in an error showed the
  answer and then "I could not put an answer together for that." Now the words stand and the error is left out
  (seen from gemini-3.8-flash).
- Tool schemas go to the model without their `"$schema"` line (the AI SDK puts one on every tool): on an app with
  80 tools that is about 4,000 characters less in every model call.

## 0.2.1

### Upgrading from 0.2.0

- No migration and no breaking change. Things to know:
  - every API answer now says `cache-control: private, no-store`;
  - pictures and PDFs in one message may be 12 MB together (`attachments.maxTotalBytes`);
  - the newest earlier PDF goes to the model again with later questions (`attachments.earlierPdfs: 0` to stop it);
  - usage has a new unit, `cached_input_tokens` (part of `input_tokens`, not on top), if you sum usage by unit.

### Security

- A document added to a running reply reached the model as the file as well as its fenced text, so its words were
  not all fenced; now only the fenced text goes. A picture added to a running reply with a file store reached the
  model as a stored id; now it is loaded back as the picture.
- Every API answer says `cache-control: private, no-store` (the chat stream said `no-cache`, which a proxy may still
  store).
- `ToolError`: a refusal the app wrote itself, thrown from a tool, reaches the model as it is and does not make the
  conversation count as having read outside text. Other errors are still fenced.

### New

- `risk: 'none'` on a card applier, for harmless work with nothing to undo (re-run a check, refresh numbers): done
  as the card is made, even after outside text, shown done with no Undo, at most `cardRules.harmlessPerReply` (3) per
  reply. createAssistant refuses it with `reach: 'outside'`; `teovo audit` asks for a look at each such kind.
- More files in the chat: PowerPoint (.pptx), Excel (.xlsx), OpenDocument (.odt, .ods, .odp), RTF, HTML and TSV are
  read into text on the server (in `DOCUMENT_TYPES`; office files' parts together unpack to at most 20 MB). The panel
  sends a GIF as a PNG of its first frame, so GIFs can be picked wherever PNGs are taken.
- `gcsFiles(bucket, { prefix })` in `@teovo/db`: chat pictures and documents in a private Google Cloud Storage
  bucket (`new Storage().bucket(name)`), owner in the object's metadata, wipes and removeOldFiles touching only
  objects Teovo wrote.
- The newest PDF shared earlier in a conversation goes to the model again with later questions
  (`attachments.earlierPdfs`, default 1, 0 for none), while it fits in `maxTotalBytes` with the new message's own
  files, so follow-ups about it work. Earlier pictures still go once.
- `name` and `links.hosts` can be functions of the person, so each tenant gets its own (e.g. links to the tenant's
  own website), as the app decides; hosts that aren't a host or '*.host' are dropped.
- `auditAccepted: { rule | 'rule:kind': reason }`: an audit check the app has looked at is listed as accepted, with its
  reason, and `teovo audit` shows it apart. A risk can't be accepted (createAssistant refuses it). Findings about one
  card kind or tool now name it (`subject`).
- Cached input tokens: usage records the input tokens a provider read from its cache as `cached_input_tokens` (part
  of `input_tokens`, not on top); `replyLimits.prices` takes `cachedInput` to price them; the dashboard shows them.
- The panel attaches a pasted file (a screenshot) or files dragged onto the message box, like picked ones; a type the
  server doesn't take is refused with a sentence.
- Tools get `ctx.runId`, `ctx.threadId` and `ctx.signal` (aborted on Stop); `instructions` as a function gets the
  message's `text`, `runId` and `threadId`; done-checks get each tool call's `output` or `error`, and `runId` and
  `threadId`.
- Pictures and PDFs in one message may be at most 12 MB together (`attachments.maxTotalBytes`). Four 5 MB pictures
  passed every check and then failed the whole reply at Gemini's 20 MB request cap. Word and text files don't count.

### Fixes

- A reply carried on by another server whose model refuses the replayed tool calls (a provider that won't take
  back another try's calls) is asked again with those steps told as a note, instead of failing. `on.error` hears it.
- `memoryStorage`'s queue no longer sets a handed-back run's attempts back by one (Postgres and Supabase never did),
  so the next try finds the finished steps instead of running them again and logging over them.
- Stop pressed while the message was still on its way (before the server answered) let the reply run on with long
  runs: the panel dropped the request and never learned which reply to stop. Now the request goes on, and the reply
  is stopped as soon as the server answers (stream and poll).
- When `runs.enqueue` throws, the reply still waits (the error goes to `on.error`), and `sweep` hands a reply still
  waiting after `runs.requeueMs` (60 s) to the app's queue again. Key jobs by `runId` so repeats collapse.
- A tool that runs longer than 25 s (or a long wait in the queue) no longer makes the panel say "Connection lost.
  Reconnecting…": the server streaming or polling a reply says it is still going every 10 s (`runs.aliveMs`).
- A worker that lets a reply go (shutting down, or its lease ran out) no longer shows the person "could not finish"
  before another worker carries the reply on, and no longer reports it to `on.error`.

## 0.2.0

### Upgrading from 0.1.x

- **Run `npx teovo migrate`** (or `migrate(query, …)`): new tables and columns for the audit trail, search, pins,
  tenant model keys, change levels, memory and reports, and the access rules that keep the browser out of Teovo's
  tables. On Supabase, run `teovo generate` and apply the new files.
- **Try again and edits now send `again: true`.** The panel does this itself. A client that calls `POST …/chat`
  directly and resends a message on purpose must send it too; without it, the same message again is treated as a
  duplicate and gets the reply it already has.
- **Defaults that changed:**
  - follow-up chips written by the model are on (`followUps: false` turns them off);
  - `builtinViews` includes `tiles`;
  - a reply may take 180 s in all (`replyLimits.seconds`);
  - a message sent while a reply is being written joins it (`midReply: 'queue'` for one reply each);
  - requests that change something must come from the app's own site (`allowedOrigins` when the page and the API are
    on different origins).

### New

- **Changes and safety:**
  - how far each kind of change goes without Confirm (`risk: 'low' | 'gated'`, `reach`, tenant `changeLevels`);
  - rules on a change and second-person approval;
  - undo by restoring a saved version;
  - a hash-chained audit trail;
  - outside text counted across the whole conversation;
  - an attack suite and `teovo audit`;
  - `noClaimedChanges` also catches a card claimed but never made.
- **Replies:**
  - limits per reply (steps, seconds, model fees) with a last-step warning;
  - messages sent mid-reply join the reply;
  - duplicate sends get the reply they already have;
  - the panel reconnects when a connection drops;
  - done-checks see shared documents;
  - a reply-finished event (`on.reply`, `onReply`).
- **Content in replies:**
  - charts, tiles and tick lists (ticked rows become one card);
  - live views that re-read themselves;
  - follow-ups written by the model;
  - reports with versions, Copy and CSV;
  - PDF, Word and text files in the chat.
- **Memory:** personal and business-wide, with lessons the assistant notices offered as suggestions.
- **Long runs:**
  - on the app's own job queue (`runs.enqueue`, `teovo.runQueued`, `teovo.sweep`);
  - `SKIP LOCKED` claims by priority on Teovo's own queue.
- **Panel:**
  - read aloud;
  - a reason with a thumbs-down;
  - drafts and ↑ for the last question;
  - message times, "Jump to latest", Continue and quoting;
  - History search, rename and pin;
  - Try again keeps earlier answers;
  - nudges and habits.
- **Admin:**
  - a usage dashboard;
  - a tenant's own model key;
  - browser tools that read the open screen.

Every item is listed, with how it was checked, in [docs/features.md](docs/features.md).
