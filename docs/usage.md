# Using Kaleb Marketplace

## Choose the distribution path

Use a **local stored plugin** when this repository intentionally stores and
licenses the plugin content. Use a **maintained external plugin reference**
when the source repository already provides a package layout that a target
client can install safely. Use a **native external installer** when the source
project publishes its own installer.

## Marketplace registration

```bash
copilot plugin marketplace add KalebCole/kaleb-marketplace
claude plugin marketplace add KalebCole/kaleb-marketplace
codex plugin marketplace add KalebCole/kaleb-marketplace
```

The marketplace name in the canonical and generated client catalogs is
`kaleb-marketplace`. Registration makes its entries available; it does not
install them.
Browse the current contents in the
[canonical catalog](../.agents/plugins/marketplace.json).

Install one item at a time:

```bash
copilot plugin install <plugin-name>@kaleb-marketplace
claude plugin install <plugin-name>@kaleb-marketplace
codex plugin add <plugin-name>@kaleb-marketplace
```

### Codex installation and permissions

These commands are supported by Codex CLI 0.156.1. Use `codex plugin add --help`
to check your installed version. You can also use `/plugins` in an interactive
Codex session to select the marketplace and install an entry.

After installation, use `codex plugin list --marketplace kaleb-marketplace --json`
to inspect installed plugins. Use `--available` to include entries that are not
installed. Start a new session to load installed skills and tools.

Review plugin content before use. Project `.codex/config.toml` settings load
only for trusted projects. Installation does not trust plugin hooks: review and
approve each current hook definition before it runs. Do not bypass hook trust,
sandbox restrictions, or approval prompts. MCP servers can require separate
authentication and tool permissions.

See the [OpenAI plugin guide](https://developers.openai.com/plugins/build/plugins)
for marketplace registration, project trust, and hook requirements.

The stored `kaleb-skills` package follows Agent Plugins 1.0 and tracks this
repository's `main` branch. Other catalog entries track their upstream `main`
branches. Installed clients can receive new package revisions when they refresh
the marketplace. The copied third-party skills inside `kaleb-skills` change
when a proposed source-copy update is merged into this repository.
Successful validation for one client is not proof of support for another
client.

### ADHD output skill

`i-have-adhd` is included in `kaleb-skills` 2.6.0 and later. Invoke it explicitly
with `$i-have-adhd` in Codex. It stays active for that session until you say
"stop adhd mode" or "normal mode". The bundle contains no startup hooks.

If you installed the former separate `i-have-adhd` plugin, uninstall it in your
client and update `kaleb-skills`. Removing a marketplace listing does not
uninstall existing copies. Remove any personal copy of the skill after the
updated bundle is installed to avoid duplicate entries.

### Handoff prompt skill

`goated-handoff` is included in `kaleb-skills` 2.7.0 and later. Invoke it
explicitly with `$goated-handoff` in Codex. It writes a Markdown prompt that
you can copy and paste to another trusted agent. It links to existing files,
plans, and other artifacts instead of repeating their contents.

This addition does not change Matt Pocock's plugin or its `handoff` skill.

### Designer plugin

The `designer` plugin installs a design agent and the skills it uses. It works from
plain HTML artboards, Playwright screenshots and ffmpeg, so it needs no design app.
GitHub Copilot (CLI and app) and Claude Code load the custom agent from the plugin.
Codex does not load plugin agents, so it gets the same workflow as the
`designer-workflow` skill. See [the plugin README](../plugins/designer/README.md)
for prerequisites and usage.

### Matt Pocock's skills

The `mattpocock-skills` entry uses Matt's upstream plugin and its published
skill list. It currently includes 27 skills. Skills under `skills/in-progress`
and `skills/misc` are currently excluded from Matt's manifest and are not
installed through this entry.

For automatic updates to tracked plugins, enable marketplace auto-update in
Claude Code's
Marketplaces tab. In Copilot CLI, set `autoUpdate: true` for
`kaleb-marketplace` in your user-level `extraKnownMarketplaces` settings;
repository settings cannot enable it. Matt's upstream guide says Codex refreshes
his plugin at startup. If your Codex install does not, run
`codex plugin marketplace upgrade kaleb-marketplace` and start a new session.
Each client loads a new revision on its own schedule, so their versions can
briefly differ.

See [Matt's installation guide](https://github.com/mattpocock/skills#installation-30-second-setup),
[Claude Code update settings](https://code.claude.com/docs/en/discover-plugins#keep-plugins-updated),
and [Copilot CLI update settings](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference).

## Native installation

Impeccable is not a marketplace entry. Use its native external installer:

```bash
npx impeccable install
npx impeccable update
```

Follow the current upstream guide at
<https://github.com/pbakaus/impeccable>.

## Update installed marketplace plugins

Refresh the catalog, then update the selected client plugins:

```bash
copilot plugin marketplace update kaleb-marketplace
copilot plugin update --all
```

A marketplace refresh can pick up a new revision of any tracked branch,
including this repository's `kaleb-skills` package. Its copied third-party
skills change only through a separate, explicit source-copy review. The
scheduled job proposes updates to those copies in pull requests.
