# 0009. Model-written HTML in the chat, in a frame that can only draw

Status: accepted, 10 Dec 2026.

## Question

The built-in views (chart, table, tiles, record, choices) cover most answers, but not everything a person asks
for. A timeline, a week calendar of deliveries, a floor plan, a heat map of sales by weekday and hour, or a diagram
of how an order moves are all out of reach, and the model says it can't draw them. Can the model write the markup
itself without giving a prompt injection, or a careless reply, a way into the app?

## Decision

A view named `html`, turned on per app with `html: true` (or `html: { maxChars, perReply }`). The model calls
`show_html` with `{ title, summary, html, height?, actions? }`. Each layer below holds on its own; together they are
the guarantee.

1. **No scripts at all.** The frame is an `<iframe sandbox="">` with every sandbox flag off: no scripts, no forms,
   no popups, no top navigation, no same-origin access, no downloads. Its document is an opaque origin, so it cannot
   read the page, its cookies, its storage or the login token, and the page does not read it either. Without
   scripts the frame cannot `postMessage`, build a URL or move itself. What can move is CSS (`:hover`,
   `<details>`), SVG and layout. That is enough to draw anything the views can't.
2. **No network.** The document starts with a Content-Security-Policy that Teovo writes:
   `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'`.
   A second policy written by the model can only narrow it (browsers enforce every policy). Nothing is fetched:
   no images, fonts, stylesheets or beacons from anywhere. `referrerpolicy="no-referrer"`.
3. **Checked on the server, and again in the panel.** The markup is refused (the model is told why and can try
   again) when it has `<script>`, `<iframe>`, `<frame>`, `<object>`, `<embed>`, `<form>`, `<input>`, `<button>`,
   `<textarea>`, `<select>`, `<base>`, `<meta>`, `<link>`, `<portal>` or `<applet>`; any `on…=` attribute; any
   `href`, `src`, `srcset`, `action`, `formaction`, `poster`, `background`, `ping` or `xlink:href` that is not a
   `#fragment` or a `data:image/` (not SVG) value; `url(`, `@import` or `expression(` in CSS other than
   `url(#…)` and `url(data:image/…)`; or a `javascript:`/`vbscript:` scheme anywhere. The only thing that could
   still reach out of a script-less sandbox is a link the person clicks (the frame navigates itself), and this check
   leaves no link but `#…`. The panel runs the same check and draws nothing when it fails, so a stored reply written
   before a rule changed, or a server that skipped the check, still can't run.
4. **It shows only what the reply has.** The model writes the markup from its tools' answers, like any view. It
   has no tool or URL to load more.
5. **Changes still go through cards.** The frame can't ask the app for anything. `actions` (up to 4) are drawn by
   the panel, outside the frame, as the follow-up chips are: each puts a sentence in the message box for the person
   to send. A change they ask for is then a card they confirm, as always.
6. **Limits.** At most `maxChars` (default 30 000) characters and `perReply` (default 2) drawings per reply,
   `height` between 120 and 800 px (default 360) with scrolling inside. Refused with a sentence, never cut.
7. **Seen as the model's.** The frame has a border and a line under it, "Drawn by the assistant", so it can't pass
   for the app's own screen. When the reply read outside text the line says "Drawn after reading outside text",
   as cards are labelled.
8. **Kept like the other views.** The call is a step in the run log with its markup (clipped like other inputs).
   Share as a picture and Save as PDF include the title and the `summary` (a sentence or two the model must
   write, also read by screen readers as the frame's title); the drawing itself is not copied into them, because
   that would mean running it outside the sandbox.

## Off by default

Teovo's rule is that what the chat needs is on with a way to turn it off. This one stays opt-in:

- It puts markup the model wrote, possibly after reading a customer's note, into the person's browser. The layers
  above leave it nothing to run and nowhere to send data, but which browsers an app supports, and whether its own
  Content-Security-Policy allows `srcdoc` frames, is the app's call.
- A free drawing can look like part of the app: a fake "Paid" stamp, a fake button. The border and the label make
  that visible, not impossible. An app whose users act on what the chat shows should decide that knowingly.
- The views already on by default answer most requests; the cost of turning this on is one line.

`teovo audit` lists `html` as a check (not a risk) so it is seen.

## What was rejected

- **Scripts in the frame (`allow-scripts`).** Interactive drawings, canvas charts, sliders. But a script in a
  sandbox can still navigate its own frame to any URL with the reply's data in it, and no CSP stops that
  (`navigate-to` was dropped from the standard). One injected sentence in a customer note would send the numbers
  out without a click. Not without a way to stop navigation.
- **Sanitising the markup in place (dropping what's not allowed).** The model would never learn, and what it
  meant would change silently. Refusing gives it the reason.
- **A Markdown or SVG-only format.** SVG alone covers drawings but not layout (a calendar, a list of cards).
  HTML with the same check costs no more.
- **Drawing it in the page with a shadow root.** Same origin as the app: one missed check reads the token.

## What it costs

- A drawing has no live data and no interactivity beyond CSS. The fixed views keep those.
- Share and PDF show the summary, not the drawing.
- The check is a list of patterns, kept in two places (server and panel) and tested in both.
