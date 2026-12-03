# Repository Guidance

This repository publishes the `kaleb-marketplace` catalog for several agent
clients. Keep changes focused on marketplace maintenance.

## Source of truth

- Edit `.agents/plugins/marketplace.json` for catalog changes.
- Do not edit `.github/plugin/marketplace.json` or
  `.claude-plugin/marketplace.json` by hand. Run `npm run generate` and commit
  both generated catalogs with the canonical catalog.
- Keep generator and validator behavior aligned with
  `schemas/marketplace.schema.json` and `scripts/catalog.mjs`.

## Distribution invariants

- Choose one supported path: a local stored plugin, a maintained external
  plugin reference, or the source project's native installer. See
  `docs/usage.md` and `docs/contributing.md`.
- Local plugins live under `plugins/<name>/` and must include the manifest,
  skills, license, and notices described in `docs/contributing.md`.
- External plugins track their upstream branch so installed clients can
  receive new releases when they refresh the marketplace.
- `kaleb-skills` and the filtered `mattpocock-skills` package track this
  repository's `main` branch. Review their separate sync PRs before merging.
  For Matt's native layout and the `handoff` exclusion, see
  `docs/contributing.md`.
- When adding an external entry, add its required package markers to
  `scripts/validate-marketplace.mjs`.

## Validation and review

Run the complete repository check before review:

```bash
npm ci
npm run check
```

Use Node.js 22 or later, Git, and Python 3.10 or later. The same commands run
on Windows, macOS, and Linux. Preserve LF line endings as set by
`.gitattributes`; do not normalize exact generated-output comparisons.

The default check is offline and must not install plugins or change client
settings. Check upstream branches and package markers separately with
`npm run check:live`. Use the explicit client flags only when client checks
are requested. See `docs/maintenance.md`.
