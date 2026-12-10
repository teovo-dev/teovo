# 0008. The screen map: buttons people see, learned while the app is used

Status: accepted, 9 Dec 2026.

## Question

[0007](0007-screen-actions.md) lets an app list what each screen's buttons do, and warns in development about buttons
the list doesn't name. Both depend on the developer: a screen nobody opened in development, or a list nobody kept up,
still leaves the assistant blind. The panel already reads the open screen's buttons. Could what people see while
using the app teach Teovo the rest of the map, for every screen, without a release?

## Decision

1. **The panel reports the buttons it sees.** A second and a half after a screen settles, the panel reads its buttons
   and switches (not the chat's, not `data-teovo-ignore`, not plain words like Cancel, not tabs, and not buttons inside
   table rows or list items, which belong to one record) and posts the labels with the path to `POST …/screens/seen`, once
   per path per browser session. `<AssistantProvider reportScreen={false}>` turns it off.
2. **The server keeps only what fits a screen it knows.** The path must be one of the person's screens; the server
   stores the screen's pattern (`/orders/:no`), never the path, and a hash of the record's id, never the id. It drops
   labels the screen's `actions` already name, and labels that look like data: digits in a row, money, an email or a
   phone number, more than six words, or anything but letters, spaces and simple punctuation. At most 40 labels a
   report, and each person reports a screen at most once in ten minutes. Rows are one per tenant, screen, label,
   person and record (`tv_screen_controls`, migration 0041).
3. **A label counts once it is the app's, not a record's.** It must be seen by `people` different people (default 3)
   and, on a screen with a record in its path, on `records` different records (default 3). A customer's name on a
   button changes with the record and is seen by few; "Demo data" on Settings is the same for everyone.
4. **The model hears counted labels as buttons it can't press.** Each screen in the screens map lists them after its
   actions ("buttons seen there"), and the rule says: you can't press them; if one fits, say it is on that screen and
   offer it with `open_screen`. So from Home, "add some dummy data" gets "That's Demo data on the Settings screen",
   before any developer lists it. `screenMap: { model: false }` keeps them out of the model.
5. **Admins see the whole map.** `GET …/screens/seen` (the `dashboard` power) lists every label with who saw it and
   whether the model is told; `<ScreenMap />` shows it on the app's admin screen, with Hide (the `settings` power,
   recorded in the audit trail) for a label the model should not hear. The list is the developer's to-do list too: each
   label belongs in `actions`, with a tool or `onScreen: true`.
6. **It goes with the person's data.** A person's wipe takes their rows; `teovo prune --days n` deletes rows not seen
   for n days. `screenMap: false` turns it all off; it needs a storage that keeps it (memory, Postgres, Supabase).

## What was rejected

- **Pressing the buttons for the person.** A label says nothing of what the button changes; pressing it would skip
  the card, Confirm and Undo, and text on a page could ask for a press. The map only points.
- **Fencing the labels as outside text.** Every conversation would then count as having read outside text and every
  card would wait for Confirm. Instead a label reaches the model only after it is the same across people and records,
  short and plain; what is left is a few plain words that can only lead to an `open_screen` button.
- **Asking an admin to approve each label before the model hears it.** Safer, but the case that started this had no
  admin looking; the defaults above keep record text out, and Hide is there when one slips through.
- **Sending all the open screen's labels with each message.** Covered in 0007: one screen only, tokens, customer names.

## What it costs

- One small request per screen per session from each browser, and one storage read per reply (kept for five minutes).
- A new screen's buttons reach the model only once three people have opened it.
- A label is only words: "Sync" tells the model little. Listing the action in `actions` is still the better fix.
- A label made of record text, the same for three people on a screen with no record in its path and not in a row
  (the "top customer" on a dashboard, say), would be heard by the model as a button. It can only produce a button to
  that screen; Hide removes it.
