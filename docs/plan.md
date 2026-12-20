# Plan

Shows anyone who signs in with GitHub the progress on their own projects. See the
[design](superpowers/specs/2026-12-18-project-tracker-design.md) and [build plan](superpowers/plans/2026-12-19-project-tracker.md).

## T1: The app

- [x] T1-01: Plan parser
- [x] T1-02: Progress rules (needs T1-01)
- [x] T1-03: Store (needs T1-02)
- [x] T1-04: GitHub sign-in (needs T1-03)
- [x] T1-05: GitHub reader (needs T1-02)
- [x] T1-06: Loading (needs T1-04, T1-05)
- [x] T1-07: Page and server (needs T1-06)
- [ ] T1-08: Check with real accounts (needs T1-07)

## T2: Go public

- [ ] T2-01: Choose hosting and deploy (needs T1-08)

## T3: Existing repos

- [x] T3-01: agent-bisect plan checklist (needs T1-01)
- [ ] T3-02: flow-lens generated plan (needs T1-01)

## T4: Agent factory

- [x] T4-01: Show factory runs that are waiting on you (needs T1-07)
