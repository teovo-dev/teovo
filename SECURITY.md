# Security policy

Teovo's aim is to be the most secure way to put an AI assistant inside an app. What it promises, the attacks it
expects and the tests that prove each promise are in [docs/security.md](docs/security.md).

## Reporting a problem

Please don't open a public issue. Use GitHub's private reporting instead: the **Security** tab of this repository,
then **Report a vulnerability**.

Say what you found, how to reproduce it, and what it lets someone do. A recorded conversation (`recordChat`) or a
failing test is the most useful thing you can send.

| What happens | When |
| --- | --- |
| We reply to say we have it | Within 2 working days |
| We say whether it is a real problem, and how serious | Within 7 days |
| A fix is released for a serious problem | Within 30 days, sooner when it is being used |

We credit you in the release notes unless you would rather we didn't.

## What counts

Anything that breaks a promise in [docs/security.md](docs/security.md) counts, for example:

- the assistant changing data without the user confirming a card;
- text from outside (a note, a picture, a web page, a help page) making the assistant call a tool or apply a change;
- one tenant or person reading another's conversations, cards, files or runs;
- personal details reaching the model or the run log when `redact` covers them;
- a way to send data out of the app through a reply.

A model that says something wrong, without changing or leaking anything, is a bug, not a security problem. Please open
an ordinary issue for it.

## Supported versions

Until 1.0, only the latest release gets security fixes.
