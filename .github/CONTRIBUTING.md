# Contributing

1. Fork the repository
2. Create a feature branch
3. Make changes
4. Run `pytest` + `ruff check .` — must pass
5. Commit with conventional commit message
6. Open a Pull Request

## Standards

- **Read and follow [docs/開發安全規範.md](../docs/開發安全規範.md)** (secrets, exposed routes, subprocess/path/import rules, suppression policy, pre-PR checks). It is mandatory for every change, including AI-assisted ones.
- All PRs require 1 approval
- CI checks must pass
- No hardcoded secrets
- Follow existing code style (ruff)
