# designer

A design partner for coding agents. It critiques, mocks and specs UI, and it does not write production code unless you ask.

The plugin ships:

- a custom **designer** agent for GitHub Copilot (CLI and app) and Claude Code;
- the same workflow as the **designer-workflow** skill, for clients that cannot load a plugin agent (Codex today) or when you would rather invoke it as a skill;
- nine design skills the agent uses: `apple-design`, `break-ui`, `design-demo-video`, `emil-design-eng`, `extract-taste`, `gestures`, `learn-taste`, `prototype` and `review-animations`.

No design app, account or MCP server is needed. Mockups are plain HTML files, checked with Playwright screenshots. Demo videos are made with ffmpeg.

## Install

Register the marketplace once, then install:

```bash
# GitHub Copilot CLI
copilot plugin marketplace add KalebCole/kaleb-marketplace
copilot plugin install designer@kaleb-marketplace

# Claude Code
claude plugin marketplace add KalebCole/kaleb-marketplace
claude plugin install designer@kaleb-marketplace

# Codex
codex plugin marketplace add KalebCole/kaleb-marketplace
codex plugin add designer@kaleb-marketplace
```

In the GitHub Copilot app, open Customize, add the `KalebCole/kaleb-marketplace` repository as a marketplace, then find **designer** and click Install. Start a new session after installing.

## Use it

| Client | How to start |
| --- | --- |
| Copilot CLI | `/agent` and pick `designer:designer`, or `copilot --agent designer:designer` |
| Copilot app | Pick `designer:designer` in the agent picker, or type `/agent` |
| Claude Code | Pick `designer:designer` in `/agents`, or ask Claude to use the `designer:designer` agent |
| Codex | Ask it to use the `designer-workflow` skill (`$designer-workflow`) |

Then give it a design ask, for example: "Mock the empty, loading and error states of our settings screen at 390x844 and show me." It reads your repo and UI first, asks one question at a time, shows artboards and screenshots, and stops until you say build.

## What it produces

For each piece of work it creates a new folder such as `design/<feature>/v1/`:

```text
states.md            mermaid state machine with triggers
01-empty.html ...    one self-contained HTML artboard per state, at the real size
screenshots/         Playwright screenshots and report.json from the check
demo.mp4             optional, when the flow moves
spec.md              purpose, states, interactions, copy, edge cases, accessibility
tokens.json          tokens for tools
tokens.css           the same tokens as custom properties
```

Earlier versions stay as history. New work goes in a new folder.

## Prerequisites

- Node.js 22 or later.
- Playwright and a Chromium build: `npm install --no-save playwright` then `npx playwright install chromium`. Run these in the project you design in, or install Playwright globally.
- ffmpeg on your PATH, for demo videos.
- Python 3.10 or later with Pillow (`pip install pillow`), for the demo video helper.
- Optional: the Inter font, for captions in demo videos (the helper falls back to DejaVu Sans).

## Checking artboards

The agent runs this for you. To run it yourself:

```bash
node <plugin>/skills/designer-workflow/scripts/check-artboards.mjs design/settings/v1
```

It screenshots each artboard at its declared size, again with reduced motion on, and reports overflow, clipped text, text contrast, small touch targets, console errors and long animations that still run under reduced motion. Failures exit with code 1.

## Third-party skills

Seven skills are copies of Emil Kowalski's MIT-licensed skills and one is Julien Thibeaut's MIT-licensed `extract-taste`. Sources, commits, modifications and license texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). If you also install Emil's upstream plugin, the skills with the same names will be duplicated: disable one copy.

## Client notes

- GitHub Copilot reads agents from `com.github.copilot/agents/` in an Agent Plugins 1.0 plugin. Claude Code reads `agents/`. Codex does not load custom agents from plugins, so it gets the skill. The two agent files and the skill carry the same text, and a test keeps them in sync.
- The plugin has no hooks, MCP servers or commands.
