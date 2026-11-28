# Contributing

Use the pinned Node/pnpm requirements in the README. Install with the frozen lockfile and run `pnpm check` and `pnpm build:web` before submitting changes. Keep protocol and hub contracts consistent, use synthetic test identities, and cover success, failure and retry paths.

For browser regression, use the optional Playwright/axe procedure in the README. Test both theme families and appearances, keyboard navigation, reduced motion, network dragging and fullscreen, and schedule creation/cancellation against a disposable hub. Never use production databases or real agent credentials in fixtures.

Private implementation notes belong in the ignored `docs-local/` directory. Review tracked files and Git history for secrets and local identifiers before public sharing.
