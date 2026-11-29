# 0002. Secure by default, and every security claim has a test

Status: accepted, 28 Nov 2026.

## Question

Teovo is positioned as the most secure AI assistant for an app. What does that commit us to when we build?

## Decision

1. **The safe choice is the default.** An option that loosens a guard is opt-in and named for what it allows (for
   example `risk: 'low'`, a link host on the allowlist). Nothing turns a guard off by being left out of the config.
2. **The model is never trusted to keep a rule.** A rule the model is told (in the prompt) is backed by a rule the
   server enforces: tools a role may not use are not offered, changes wait for a card, outside text stops a card from
   applying itself. The prompt only helps the model behave well; the server decides.
3. **Outside text taints what follows it.** Once a conversation has read outside text, everything it produces is
   treated as possibly steered by it, until that text leaves the history the model sees.
4. **Every promise in [security.md](../security.md) names its test.** A promise without one is marked as a gap. A
   pull request that changes a guard updates that page.
5. **The attack suite is part of the build.** Recorded injection conversations replay in CI; a change that makes one
   pass where it failed, or fail where it passed, is reviewed as a security change.
6. **Security fixes go before features.** A gap listed in security.md is worked on before new v2 rows.

## Why

A superlative claim is only worth what it can show. Buyers who care about security will test it, and an assistant
that acts as the user is only as safe as its weakest default. Keeping the proof in the repository (tests, the threat
table, the attack suite) is what makes the claim checkable rather than a slogan.

## What it costs

- Some convenience: apps that sign in with cookies must list their origins, and apps that want links in replies must
  list their hosts.
- Some speed: guards are built and tested before the features that need them.
