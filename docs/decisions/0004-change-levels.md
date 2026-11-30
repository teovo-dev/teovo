# 0004. How far a change goes without Confirm is set in config

Status: accepted, 29 Nov 2026.

## Question

Teovo's promise was "nothing changes without a yes": every change waits for Confirm, and after outside text even
`risk: 'low'` changes do. Scobly, Teovo's second app, is built the other way: its Head agent acts straight away and
reads web pages in almost every answer; it is kept safe after the change, by review policies on the work it queues and
an undo ledger. On Teovo as it was, its owner would tap Confirm all day. How can an app like that use Teovo without
dropping the promise for everyone?

## Decision

1. **The promise becomes two parts.** Nothing changes without a card the person can see and undo; nothing goes
   further than the app's config allows without Confirm. Every change is still a card, in the audit trail, with Undo.
2. **The level is config, per kind of change, on the applier (`risk`).** Three levels:
   - no `risk` (default): Confirm, always;
   - `'low'`: applied at once with Undo, but Confirm once outside text was read (as before);
   - `'gated'`: applied at once with Undo even after outside text, because the app guards what happens after it.
     The card names the outside text, and `apply` gets it in `ctx.change.outside`, so the app can hold the work for
     review (Scobly puts it on the owner's desk).
3. **The app sets the most; each tenant can only lower it** (`changeLevels` in tenant settings), like `toolsOff`.
4. **Some guards hold whatever the config says:** a gated kind must be undoable (createAssistant refuses it otherwise);
   at most `cardRules.gatedPerReply` (3) gated changes apply at once in a reply, the rest wait; a reply the app started
   (webhook, schedule, MCP), a role that may not confirm, `approval` and a refusing `allow` all mean Confirm.
5. **Changes that reach outside the app follow the same config.** `reach: 'outside'` labels them (publishes, posts,
   sends, spends). There is no hard ceiling, but `teovo audit` reports a risk when one is gated and a check when it is
   low, so the choice is seen.

## Why

One rule can't fit both a payments app and an agent that queues drafts. The danger of outside text is that it steers a
change nobody checks; a gated change is still checked, later, by the app's own review, and Teovo makes sure the app
knows when to apply it. Keeping it in config (and in the audit) keeps the safe choice the default (0002): an app has
to name each kind it lets go further, and a tenant can always take it back to Confirm.

## What it costs

- "Nothing changes without a yes" is no longer true word for word for apps that use `gated`. security.md says so.
- A gated kind is only as safe as the app's guard after it. Teovo can't check that guard; the audit asks for it to be
  looked at, and the attack suite covers the cap and the label.

## Added 29 Nov 2026: harmless work (`'none'`)

Scobly's owner asks for checks again all day ("re-run the audit on /pricing"). Such work adds a fresh result and changes
nothing anyone relies on, so there is nothing to undo, and every level above needed an undo; it waited for Confirm.
A fourth level, `risk: 'none'`, is done as the card is made, even after outside text, and the card shows it done with
no Undo. The test for it: if outside text tricked the model into running it a few times, nothing is lost besides some
work. So it is capped (`cardRules.harmlessPerReply`, 3), it can't be `reach: 'outside'` (createAssistant refuses it),
the audit asks for each such kind to be looked at, and the other guards (a reply the app started, roles, `approval`,
`allow`, the tenant's lower level) still mean Confirm. Falling back to Confirm after outside text, like `'low'`, was
weighed and left out: Scobly reads web pages in almost every answer, so the level would almost never apply.
