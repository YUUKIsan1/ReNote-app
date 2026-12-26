# Issue #48 verification

Checked on 2026-12-27 with Node.js 22.23.5, pnpm 10.28.1, and Next.js 16.4.6. Base: integration/prod-phase2 (154df55). Dependencies installed from the unchanged workspace lockfile with scripts disabled. A separate checkout and disposable local PostgreSQL 16 were used.

## bin/check
Passed: 33 harness tests and design/token contracts.

## bin/check frontend
Passed: harness, frontend lint, and production build. Final layout edits also passed strict lint and a fresh production build below.

## pnpm -C frontend test:project
Passed: 312 tests, zero failures/skips. Existing Project list, Task, and deadline assertions remain. Fixed the existing test fixture cache eviction to resolve canonical temporary paths; the six original failures reproduced on the unchanged base before this one-line fix.

## bin/check-workers
Passed: 904 tests and TypeScript checks. 355 DB-dependent tests skip in the default command; real DB checks were run separately below.

## pnpm -C frontend lint --max-warnings=0
Passed with zero warnings.

## pnpm -C frontend build
Passed: production compilation, type checks, prerendering, and route generation.

## Real PostgreSQL authorization
Passed: 357 tests, zero failures/skips, using the dedicated disposable PostgreSQL 16 and UTC runtime matching Workers/CI. The new timeline authorization test also passed separately with Asia/Tokyo, proving UTC timestamp reads do not shift in local development. Includes owner/member/outsider access, standalone Task exclusion, exact response keys, body exclusion, and permitted/forbidden shared deadline updates. No schema, RLS, or GRANT changes.

## Browser checks
Used the actual Project components and production CSS with fictional data, mocked browser API/session boundaries, and Chromium. No real Supabase login or deployed service was used. This verifies UI behavior; real SQL authorization and router authentication are covered separately by the tests above.

- 1280px: desktop grid, today line, Project spans, separate pins, completion counts, expand/collapse, and range navigation. Three-month track width 4,184px scrolls inside a 1,214px region; document width stays 1,280px.
- 375px and 320px: mobile week list, overdue first, Project badges, concentration counts, no document horizontal overflow, and visible action targets at least 44px.
- Date editing: existing PATCH payload, preserved local clock time, +1 day, +7 days, first deadline assignment, clearing, success feedback, simulated HTTP 503 rollback, and safe error copy. Offline and duplicate submission behavior also have UI tests.
- Dialog: keyboard focus trap and Escape close verified; 320px dialog has no horizontal overflow.
- Screenshots contain fictional content and no textual/EXIF metadata.

![Desktop 1280px](screenshots/desktop-1280.png)

![Mobile 375px](screenshots/mobile-375.png)

## Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| Timeline query and existing views | Happy-dom navigation tests; existing list/board/create tests unchanged |
| Bottom tabs/sidebar unchanged | No changes to navigation components |
| Desktop ranges, today, spans, pins, progress, expansion | Pure date tests and 1280px browser check |
| Mobile Monday weeks, overdue first, Project badges | Pure grouping tests and 375px/320px browser checks |
| At least three incomplete deadlines on a day | Cross-Project concentration tests and accessible indicator |
| Unscheduled grouped disclosure | UI tests and browser assign/clear checks |
| Date save, shortcuts, immediate update, rollback | UI/PATCH tests and browser success/503 check |
| Active Project and hidden completed Task defaults | UI filter/toggle tests |
| Shared Project access and deadline permissions | Real PostgreSQL authorization test |
| No memo/body response or rendering | Exact response-key tests; plain-text/XSS marker UI test |
| Explicit truncation | 2,001-row response test and UI warning test |
| No horizontal overflow; 44px targets | Browser geometry at 375px and 320px |
| No SQL schema changes | Git diff: no SQL files changed |

## Security scope
New route requires authentication and independently applies owner/member predicates to both reads. Project and Task responses use explicit field allowlists; titles are rendered as React text. API routing allowlist and authorization inventory include the new GET route. No public route, external dependency, OAuth, CSRF/CORS, credential, logging, or DB privilege changes. No deployment or merge performed.

## Changed files

- `.github/workflows/harness-check.yml`
- `.steering/20261227-project-timeline/design.md`
- `.steering/20261227-project-timeline/screenshots/desktop-1280.png`
- `.steering/20261227-project-timeline/screenshots/mobile-375.png`
- `.steering/20261227-project-timeline/verification.md`
- `frontend/src/components/projects/ProjectHomeClient.tsx`
- `frontend/src/components/projects/ProjectListClient.tsx`
- `frontend/src/components/projects/ProjectListHeader.tsx`
- `frontend/src/components/projects/ProjectTimelineClient.tsx`
- `frontend/src/components/projects/TimelineDeadlinePanel.tsx`
- `frontend/src/lib/api/api-routing.ts`
- `frontend/src/lib/api/projects.ts`
- `frontend/src/lib/projects/project-deletion-sync.test.ts`
- `frontend/src/lib/projects/timeline-ui.test.ts`
- `frontend/src/lib/projects/timeline.test.ts`
- `frontend/src/lib/projects/timeline.ts`
- `frontend/src/types/project.ts`
- `workers-api/src/index.ts`
- `workers-api/src/projects.ts`
- `workers-api/test/authz-contract.test.mjs`
- `workers-api/test/authz-routes.test.mjs`
- `workers-api/test/projects.test.mjs`
- `workers-api/test/worker.test.mjs`
