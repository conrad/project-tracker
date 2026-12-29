# Project tracker

A site where people sign in with GitHub and see progress on their own repos, read from each repo's `docs/plan.md`.

| Command      | What it does                                                            |
| ------------ | ----------------------------------------------------------------------- |
| `pnpm check` | Types, lint, format and unit tests. Run before every commit             |
| `pnpm e2e`   | Browser test with a fake GitHub. Screenshots go in `test-results/shots` |
| `pnpm start` | The real app. Needs `.env` from `pnpm register-app`                     |

## Where things are

- `src/plan.ts` reads the plan format. `src/project.ts` holds the progress rules, and `src/select.ts` which repos show.
- `src/github.ts` reads repos, `src/auth.ts` handles sign-in and tokens, and `src/store.ts` is the database.
- `src/tracker.ts` loads and caches each person's data. `src/page.ts` is the HTML, and `src/server.ts` the routes.
- `test/fake-github.ts` answers GitHub's requests for made-up accounts.

## Rules

- People must never see each other's data. Look it up by the session's user ID, never by anything in the request.
- Only read from GitHub. Never put tokens, codes or session IDs in logs, pages or error messages.
- Never save repo data. It stays in memory for five minutes.
- No browser JavaScript: the content security policy blocks it.
- Tests use made-up repos and never contact GitHub.
- The plan format is shared with the global Claude instructions in `machine-setup`. Change both together.
