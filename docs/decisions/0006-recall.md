# 0006. Recall of earlier conversations is outside text, and business memories can need a role or an approver

Status: accepted, 4 Dec 2026.

## Question

Memory ([0005](0005-memory.md)) keeps rules and preferences, one sentence each. It does not answer "what did we decide
about Chand Bakers last week?": that is in an earlier conversation, not in a rule. Letting the assistant read earlier
conversations is the first way for old text to reach a new reply. An earlier conversation holds whatever was read
then (a customer note, a document, a web page) and the model's own words about it. How can it be read back safely?

Separately, 0005 let anyone in a tenant save a business memory, used at once in every reply. For a shop of three
that is right; for a business where staff shouldn't set the rules it is not.

## Decision

1. **Recall is a read tool, off by default.** `memory: { recall: true }` adds `recall({ query })`. It searches only
   the person's own conversations (the storage's search takes the tenant and the person), never the current one, and
   returns up to 3 conversations: title, date, summary and the few sentences that match, cut short.
2. **Everything it returns is fenced as outside text.** Titles, summaries, the person's words and the assistant's.
   The model is told they are data; the conversation then counts as having read outside text, so cards made later in
   it are labelled and wait for Confirm, as after a customer note.
3. **It follows the memory switch.** A tenant that turns memory off (`privacy.memory: false`) turns recall off. A
   wipe or `teovo prune` removes the conversations, and with them what recall can find.
4. **Who may write for everyone is the app's choice.** `memory.business: { roles }` limits it to roles;
   `{ approval }` sends each one to a second person through the existing approval flow. The memory keeps who asked.
   A lesson the assistant notices is offered "for everyone" only to someone who could save it without an approver,
   because Keep has no second person. The default stays open, and `teovo audit` lists a check until the app chooses.

## Why

We could have trusted the person's own earlier words and fenced only the rest. But a message can be pasted from
anywhere, and telling the parts of a stored conversation apart means trusting old labels. Fencing all of it is one
rule, already tested, with no new kind of text for the model.

The existing approval flow already has the rules for a second person (nobody approves their own, requests expire,
the change runs as the approver). Reusing it keeps one model for every write, as 0005 did with cards.

## What it costs

- After a recall, a small change that would have been saved at once (a note, a memory) waits for Confirm in that
  conversation.
- Recall finds words, not meaning: it searches for the few longest words of the query, one at a time.
- With `approval`, an approver's own business memory also waits for their Confirm: a kind that can need approval is
  never applied at once.
- Recall is not for the app's data. The tool says so, but a model may still answer from an old conversation when it
  should have read the record again.
