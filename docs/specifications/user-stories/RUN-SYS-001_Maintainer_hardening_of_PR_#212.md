# RUN-SYS-001: Maintainer hardening of PR #212

> **User Story ID**: RUN-SYS-001
> **Persona**: SYS
> **Epic**: 40 — Runtime Instances & Tasks — Advanced Filters, Instance Tabs, Migrate, API Key (Community PR #212)
> **Milestone**: 1.1.0
> **Source**: `_bmad-output/planning-artifacts/epics.md` (story 40.6)
> **State**: backlog
> **Labels**: type:user-story, state:backlog, area:run, release:1.1.0


As a maintainer, I want the review findings fixed before merge, so that the contribution ships without known regressions.

**Acceptance Criteria:**

**Given** the maintainer review of 2026-12-23
**Then** the sticky-sort error screens, migrate downgrade default / truncated-executions / failed-activities cases, Tasks-tab 200-row undercount and the global-provider API-key race in `pingForConn` are fixed with regression tests (commit `b23c53c`); manual-test findings are fixed in commit `32a86c7`; pre-merge verification then also fixed a blank `/tasks` page on direct load (the `assignee` search default aborted the first load; `5ccbe9e`), aligned the aria/per-screen e2e mocks and baselines with `POST /query/*` (`f4fe97b`) and restored the NFR-21 size budget and per-file coverage floors via `src/api-advanced.ts` + `src/styles/filters.css` (`ef989ad`). PR #212 merged 2026-12-24 as `284eec6`; GitHub issues #215–#228 — the bundled stack's CORS config allows the API-key header, Copy as curl re-injects the real key, the default status (Running / Open) is shown in the filter bar, and the From/To date inputs no longer overlap; and all 21 PR e2e tests pass against `flowable-rest:7.2.0`
