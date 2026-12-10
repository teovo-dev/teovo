# 0007. What the app can do that the chat can't: honest answers, screen actions, and a coverage check

Status: accepted, 9 Dec 2026.

## Question

People expect the assistant built into an app to do anything they can do with the app's buttons. The model only
knows what the app hands to `createAssistant`: its tools, and one line of free text per screen. When an app adds a
button and never adds a tool or a word about it, the model doesn't know the feature exists, and says so as a fact:
in a real app, asked to "add some dummy data everywhere", the assistant twice said there was no such feature. The
app had a "Demo data" switch on its Settings screen.

Three things went wrong, and each needs its own fix:

1. The model turned "I have no tool for this" into "the app can't do this".
2. Nothing structured said what each screen can do, so the screen's one line went stale when the switch was added.
3. Nothing told the developer that a button had no assistant side. The person using the app found it.

## Decision

1. **Honest answers by default.** Whenever the app has tools, the instructions carry `REACH_RULE`: the model knows the
   app only through its tools and the screens list, the app can do more on its screens, so it must never say the app
   lacks a feature. It says it can't do that from the chat, names the screen where it most likely is, and offers it
   with `open_screen` (and calls `cannot_help`, so the miss is logged). It needs nothing from the app.
2. **A done-check for it, `noDeniedFeatures`.** It refuses a reply that says, in its own words (quotes and fenced text
   aside), that the app has no such feature, option or setting, doesn't support something, or that something isn't
   possible in the app. It nudges once: on the retry it lets the reply through, so a false match never turns into
   "I could not put together a reply". The app adds it to `checks` like `noClaimedChanges`; `teovo audit` lists
   `no-denied-features-check` until it does.
3. **Screens list what they do: `screens[].actions`.** Each action has a `label` (as the button says it) and either
   `tool` (the tool that does it from the chat) or `onScreen: true` (deliberately left to the screen: a password, sign
   out, a photo upload), or neither yet. The model sees each screen's actions with how to do each: call the tool, or
   offer the screen. An action is hidden from roles that can't use it (`roles`, or its tool's `roles`), and one whose
   tool a tenant switched off is shown as on the screen. The list lives on the server, so it works for every screen,
   not only the one that is open: the question about Settings came from the Home screen.
4. **`createAssistant` refuses a broken list.** An action that names a tool the assistant doesn't have, or that has
   both `tool` and `onScreen`, throws at start-up, like a second `open_screen` does today. A typo can't ship.
5. **A coverage check for developers: `teovo.coverage()` and `npx teovo coverage <module>`.** A `gap` for every
   action with neither a tool nor `onScreen`; a `check` for every screen with no `actions` list, and for every
   propose tool no action links to. The CLI exits 1 on gaps; a test can assert there are none.
6. **The panel checks the open screen in development.** With `checkScreen` on the provider (on by default when
   `process.env.NODE_ENV` isn't `'production'`), the panel reads the open screen's buttons and switches a second
   after it settles, asks the server for that screen's declared actions (`GET …/screens?path=`), and writes one
   console warning listing buttons the list doesn't name. This is what catches a switch added without its tool: the
   developer sees it the first time they open the screen. Nothing leaves the browser; it only reads button labels.
   Buttons inside `data-teovo-ignore`, inside the chat, hidden ones and a few words (Cancel, Close, Back, OK) are
   skipped; `controls` on an action names other labels the same action has on screen.

## What was rejected

- **Declaring an action next to its button (a React hook or a data attribute) as the source of truth.** It knows
  only mounted screens, so it can't tell the model about Settings while the person is on Home, which is the case that
  started this. The development check (6) gets the benefit, noticing the button where it is built, without making the
  browser the source.
- **Sending the open page's controls to the model with each message.** It helps only for the screen that is open (not
  the case above), costs tokens on every message (a busy screen has 30 to 60 controls), and button labels hold
  customer names ("Call Riya Sharma"), which would need fencing as outside text and would mark every conversation as
  having read it, so every card would wait for Confirm. The declared list is the app's own words and costs a few
  tokens per screen.
- **Making the new check run without the app adding it.** Every check in Teovo is the app's choice and visible in
  its config; the audit asks for it, as it does for `noClaimedChanges`. The rule, which is free, is always on.
- **A risk in `teovo audit` for coverage.** The audit is about the security model; an action left to the screen is no
  risk. Coverage has its own command and its own exit code.
- **Logging which screen the model offered with each miss.** The misses log, the dashboard and the admin list already
  show what people asked for and didn't get; with the new rule the model calls `cannot_help` for these too.

## What it costs

- One more paragraph in the instructions for every app with tools (about 110 tokens), and a few tokens per action.
- The check matches phrases; a model can deny a feature in other words. The rule is the main guard.
- The development check only sees buttons on screens the developer opens, and matches labels by their words: a
  button renamed without its action is reported, which is the point, but a wording change needs `controls` or a new
  `label`.
