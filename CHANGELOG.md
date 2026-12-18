# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

Changes to the command, the skills and the model preset are listed separately, because they affect you in different ways. A new preset never changes a project that is already set up.

## [Unreleased]

### Documentation

- Added a [Grok Bot quick start](docs/grok-bot.md) and a [seven-bot team pack](templates/grok-bot/) with a setup prompt.
- Documented the [T3 Code command line and MCP server](docs/t3-code.md).

## [1.0.0] - 2026-12-17

The first release.

### Command

- `sfactory init`, `install`, `doctor`, `run`, `status`, `budget`, `demo` and `retro`.
- A line with saved state: plan, build, independent review, visual check, approval, merge.
- Reviews only from another model family, bound to one exact commit.
- Autonomy levels 0 to 4. The default is 1: you approve every merge.
- Limits for plan usage, reviews and agent calls.
- Work from local specs, GitHub Issues, Linear and Jira Cloud.
- Agents through T3 Code, through their own command lines, or by hand in skill-only mode. DeepSeek Harness and Cursor are experimental.

### Skills

- `software-factory`, `ship`, `gauntlet-mini`, `dessa`, `dessa-software`, `visual-review`, `demo-video` and `factory-retro`.

### Model preset

- `2026-12`, verified on 2026-12-17, with the tiers Bootstrap, Pro and Full.

### Known limits

- The agent and tracker adapters were tested with simulated services, not yet with live ones.

[1.0.0]: https://github.com/cyog941/software-factory-kit/releases/tag/v1.0.0
