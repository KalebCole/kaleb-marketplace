# Kaleb Marketplace Context

Kaleb Marketplace is a personal, public marketplace for selected agent
plugins. It is not a universal package manager and does not promise automatic
cross-client compatibility.

## Language

**Local Stored Plugin**:
An independently installable package stored under `plugins/<name>/`.
Agent Plugins 1.0 packages use a root `plugin.json` and standard component
locations. The filtered Matt Pocock package preserves its native layout.
_Avoid_: bundle, copied external repository

**Maintained External Plugin Reference**:
A catalog entry that keeps plugin content in the author's repository. These
entries follow their upstream `main` branches so client marketplace refreshes
can receive packaged plugin updates.
_Avoid_: vendored plugin, automatic compatibility

**Native External Installer**:
The installation path published and supported by an external project. The
marketplace documents this path instead of creating a wrapper.
_Avoid_: catalog workaround, generated adapter

**Canonical Catalog**:
The hand-edited `.agents/plugins/marketplace.json` file. It records local
paths and external Git sources in native marketplace forms.
_Avoid_: entry file, private catalog model

**Generated Client Catalog**:
Either `.github/plugin/marketplace.json` or
`.claude-plugin/marketplace.json`. It is a deterministic projection of the
Canonical Catalog and must not be edited by hand.
_Avoid_: second source of truth

**Frozen Skill Copy**:
An intentionally stored skill whose source text, license, source repository,
path, and copied commit are recorded in `THIRD_PARTY_NOTICES.md`. A scheduled
job proposes source updates for review.
_Avoid_: maintained external reference

## Current scope

- `kaleb-skills` and `mattpocock-skills` are Local Stored Plugins that track
  this repository's `main` branch. Upstream updates reach clients after their
  respective sync pull requests are reviewed and merged.
- Humanizer, Visual Explainer, and show-me are Maintained External Plugin
  References.
- The filtered Matt Pocock package contains 26 published skills. Every sync
  omits Matt's `handoff` because `kaleb-skills` provides Mitchell Hashimoto's
  prompt. Matt's `skills/in-progress` and `skills/misc` trees are unpublished.
- Impeccable is documented through its Native External Installer.
- Client catalogs preserve each upstream plugin's native package layout.
