## What

<!-- Brief description of changes -->

## Why

<!-- Motivation and context -->

## Checklist

- [ ] Tests pass (`pytest`)
- [ ] Lint clean (`ruff check .`)
- [ ] No hardcoded secrets
- [ ] VERSION_UPDATE.md updated
- [ ] Conventional commit message
- [ ] Follows [docs/開發安全規範.md](https://github.com/Ya-wenWu/telegram-voice-bot/blob/main/docs/開發安全規範.md): new routes are non-public by default, literal subprocess argv, no dynamic imports, no secret-like names
- [ ] Any `nosec` / `eslint-disable` / `noqa` is justified inline and traced to a non-user-input source
- [ ] Refactors prove "no behavior change" (recorded before/after) and add regression tests
