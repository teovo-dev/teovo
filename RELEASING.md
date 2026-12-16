# Releasing to npm

The five packages (`@teovo/server`, `@teovo/react`, `@teovo/db`, `@teovo/cloud`, `teovo`) always share one version
number. They are published from GitHub Actions (`.github/workflows/publish.yml`) through npm **trusted publishing**: npm trusts that
workflow directly, so there is no npm token anywhere. Pushing a version tag publishes it: there is no second approval
on npmjs.com, so only people trusted to release may push `v*` tags.

## Once

1. The npm organization **teovo** (exists; owner: the project's npm account, with 2FA on).
2. **The first version, by hand** (npm sets up trusted publishing on a package that already exists). From the
   repository root, signed in with `npm login`:

   ```bash
   npm run build && npm publish -w packages/server -w packages/db -w packages/react -w packages/cli --otp=<code from your authenticator>
   ```

   `@teovo/cloud` came later and was first published the same way on its own: `npm publish -w packages/cloud --otp=<code>`.
3. **Trusted publishing, for each of the five packages** on npmjs.com → the package → Settings → Trusted publishing →
   GitHub Actions: organization `teovo-dev`, repository `teovo`, workflow `publish.yml`, no environment, allowed
   actions: tick "Allow npm publish" (stage publish is always allowed). Then Settings → Publishing access → "Require two-factor authentication and disallow tokens".
   A new trusted publisher must be used for a publish within 2 days, or it expires and has to be made again.
   That happened to `@teovo/cloud`: 0.2.12 to 0.2.14 failed at it with E404, and the CLI after it was never reached.
   Each publish run now skips versions already on npm and carries on past a failed package, so after fixing the
   publisher, run the workflow again (Actions → Publish to npm → Run workflow) from `main`.

## Each release

1. On a branch: set the new version in all five `packages/*/package.json`, and the `@teovo/…` dependencies between
   them (`^0.2.0`), then `npm install` so the lock file follows. Open a pull request; merge it when CI passes.
2. Check what will be published (nothing is sent):

   ```bash
   npm run build && npm pack --dry-run -w packages/server -w packages/db -w packages/react -w packages/cloud -w packages/cli
   ```

3. Tag the merged commit on `main` and push the tag:

   ```bash
   git tag v0.2.0 && git push origin v0.2.0
   ```

   The workflow checks the tag matches every package's version, runs the type-check and all tests, and publishes the
   packages in order (server, db, react, cloud, cli), with provenance. They are public as soon as the workflow finishes.

## What each package ships

`dist/` (the built code), `src/` without tests (so source maps and "go to definition" work), its README, and the
repository's LICENSE (copied in by `scripts/prepack.mjs`).
