# Artifact Share

Read `docs/reference/development-constraints.md` before you change product code.

- Install dependencies with `pnpm install --frozen-lockfile`. Before you call a change done, run `pnpm lint`, `pnpm typecheck`, and the tests that cover the change. `pnpm validate` runs the local suite. The TLA+ model checks and `pnpm check:dev-setup` run only in CI, and the merge queue runs the full validation.
- This repository is public. Keep credentials, customer context, private documents, and private URLs out of files, branches, commits, and pull requests.
- Production writes run only through the protected GitHub `production` Environment and its deploy workflow, never from a local shell.
- For UI work, read `apps/web/PRODUCT.md` and `apps/web/DESIGN.md` first, and use the existing components and tokens. Product UI changes keep React Doctor at zero warnings and errors.
- Every product UI change runs the Impeccable skill (`.claude/skills/impeccable`) in Operate mode: `critique` the changed surface before and after, fix each finding in scope or say in the PR why not, and run `detect` on the changed files. Put the before and after scores and the findings in the PR description.

## Principles

Do the hard, right thing. Reject workarounds, embrace the pain, and fix root causes. Caching, timeouts, limits, caps are a crutch until the code is fast.

Push to the limits of physics. On hot paths and scale, never accept the first working result. Compute hardware limits in bandwidth, cycles, cores, or frame time, iterate hard until near them, and keep only measured gains. Leave cold bugfixes simple.
