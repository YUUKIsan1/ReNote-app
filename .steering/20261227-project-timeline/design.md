# Project timeline

## Goal and scope
Add a third Project list view for comparing and rescheduling deadlines across accessible Projects. Keep list, board, creation, and navigation behavior. No SQL changes, new dependencies, drag operations, or deployment.

## Data and authorization
Add authenticated GET /api/v1/projects/timeline before the numeric Project router. Return only six Project summary fields and seven Task fields, with owner/member authorization on both queries. Exclude standalone Tasks and all memo/body fields. Read at most 2,001 Tasks, return 2,000 with an explicit truncated flag, while Project aggregates count all Tasks. Keep account binding in the API client.

## UI and dates
Use shared three-link view navigation. Timeline loads independently so create/list/board keep their current request behavior. Default Project filter is active; completed Tasks are initially hidden. Keep unclassified Projects reachable by name. Desktop uses an internally scrolling date grid with a fixed Project column, spans, pins, expandable Task rows, today line, and daily concentration counts. Mobile uses Monday-based week groups, overdue first, and later deadlines last. Unscheduled Tasks use a grouped disclosure on both layouts. Two weeks means 14 days from Monday; month and quarter mean calendar months from the first of the month. Navigation advances one displayed period. Compare local calendar dates, preserving local time when changing dates.

## Editing and failure behavior
Use the existing Task detail dialog for focus management. Show only the Task title, Project name, status, and deadline. Apply an optimistic deadline change through updateTask; restore the previous value on failure. Block duplicate submissions and offline writes. Keep the selected Task available when it moves into another group. Ignore stale timeline reads after writes. Show loading, retryable errors, empty Projects, no dated Tasks, unavailable aggregates, truncation, and save feedback.

## Verification
Write failing date and happy-dom interaction tests before implementation. Add endpoint contract, route authentication, and real local PostgreSQL authorization tests. Run harness, frontend checks, Project tests, Workers checks, strict lint, and build. Inspect 1280px, 375px, and 320px layouts with fictional data and attach screenshots to one PR targeting integration/prod-phase2.

## Security review
Authorization: owner/member/outsider and unauthenticated tests. Payload: explicit field allowlists; text-only titles. SQL/schema/RLS grants are unchanged. No new public route, dependency, OAuth/session/CORS behavior, credentials, or logging. Use fictional fixtures only.
