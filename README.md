# Project tracker

Sign in with GitHub and see how all your projects are going: what was done last, what's next, how far along
the plan is, and which PRs are open. Progress comes from a `docs/plan.md` file in each repo.

Access is read-only, and people choose which repos to share. It shows repos they own, not organization repos or forks.

## Run it

```sh
pnpm install
pnpm register-app   # once: registers your own GitHub App in the browser and writes .env
pnpm start          # http://localhost:4400
```

## Plan format

```markdown
## M1: First version

- [x] M1-01: Set up the project
- [ ] M1-02: Sign-in page ([details](specs/sign-in.md))
- [ ] M1-03: Dashboard (needs M1-02)
- [ ] M1-04: Choose hosting (blocked: waiting on pricing)
```

The [design](docs/superpowers/specs/2026-12-18-project-tracker-design.md) has the full rules.

## Settings

| Setting                    | Meaning                                                      | Default                 |
| -------------------------- | ------------------------------------------------------------ | ----------------------- |
| `GITHUB_APP_CLIENT_ID`     | From the GitHub App                                          | required                |
| `GITHUB_APP_CLIENT_SECRET` | From the GitHub App                                          | required                |
| `GITHUB_APP_SLUG`          | The app's name in its GitHub address                         | required                |
| `TOKEN_KEY`                | 32 random bytes as base64. Changing it signs everyone out    | required                |
| `BASE_URL`                 | The site's public address. Must be https unless it's local   | `http://localhost:4400` |
| `PORT`                     | Port to listen on                                            | from `BASE_URL`         |
| `DATABASE_PATH`            | SQLite file with people, pins and sessions. Needs to be kept | `data/tracker.db`       |

Run one copy of the server at a time. Renewing GitHub tokens relies on it.
