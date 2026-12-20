# AGENTS.md

## Rules

- Follow TDD method
- Run `npm test` after any code change; it is the same suite CI runs. Every test suite in the repo must be reachable from `npm test`
- Playwright tests use the development host's installed Google Chrome. For browser setup, nonstandard paths, or a missing browser, follow [the test instructions](skills/publish-to-wxmp/engine/tests/README.md#运行).

## Skill conventions

- 确定性规则用代码实现，模糊性判断用 AI 决策。
- When adding or changing a skill's user settings, follow the [configuration convention](README.md#配置约定).
- Every skill under `skills/*/` sets `disable-model-invocation: true` in its `SKILL.md` frontmatter (verified by `tests/test_layout.py`).
- Skill scripts run through `node` on macOS, Linux and Windows alike: no POSIX-only constructs (symlinks, shell scripts, POSIX signals, `HOME` as the home directory, host-separator URL paths). CI's `skills-on-windows` job guards the user-facing path.

## Publishing skills (`publish-to-*`)

Before adding or updating any `publish-to-*` skill, extract rules applicable to every `publish-to-*` skill into [the shared publish-to rules](docs/publish-to-rules.md) first, reference them from each `publish-to-*` skill's `SKILL.md`, and sync `docs/publish-to-rules.md` to every `skills/publish-to-*/PUBLISH-RULES.md` so standalone installs stay self-contained.
