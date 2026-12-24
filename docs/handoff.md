# Handoff

Updated 2026-12-24. One state; earlier ones are in Git (`git log -- docs/handoff.md`; the last long one is `b460b15`). The plan is [roadmap.md](roadmap.md).

## Position

- **Current item:** the first step of `public-release` ([roadmap.md](roadmap.md)): the texts are prepared and an independent look at them and at the history was made.
- **State of the product.** The last commit that changes code is `6f573e7` (decision 26, 2026-11-21). Decisions 24 and 26 were reviewed on 2026-11-21 (agent-config, `records/archive/review-log-2026.md`); what the reviews left are the low findings of `open-findings`.
- **Checks.** On 2026-12-23, on `b460b15`: `format:check` and `typecheck` passed, `npm test` 342 passed, 0 failed.
- **Next step.** Make the repository public and switch issues and projects off. Then `open-findings`: fix or close each. For `native-acceptance` the lead first settles its order with the user.

## State

- **Working tree:** clean, `main` equal to `origin/main` (check with `git status -sb`).
- **Built add-on:** `.scaffold/build/zotero-mcp-server_11212226.xpi`, exported on 2026-11-21 at 22:26. It holds the decision 26 changes (commit `53b6511` records that it matches `6f573e7`).
- **Dictionary page:** `.artifacts/ai-notebook-dictionary.html`, generated on 2026-11-25.
- **Test profile:** its data folder `Zotero-Test` in the user's folder did not exist on 2026-12-23. Whether the profile itself still exists is not known. See `native-acceptance`.
- **Open findings:** the low ones in `open-findings`; no blocking one is recorded.
- **Families (2026-12-23 17:30, from the handoff of agent-config):** Claude usable; Codex not usable (7d 100 %, reset 2026-12-29 12:48). The next lead reads both anew.
