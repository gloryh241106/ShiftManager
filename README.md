# ShiftManager

An application for scheduling the shifts of one production team.

Course project for *Introduction to Software Engineering* (HCMUS), team 404NotFound (T06).
The MVP covers four Must-have features from the PA2 SRS: F01 login and role-based access,
F02 automatic weekly scheduling, F03 published schedule and acknowledgement, and F04 absence
reporting and shift coverage.

## Stack

React (Vite) single-page app, one modular Node.js/Express API, Supabase Auth and Supabase
PostgreSQL, deployed on Vercel (PA3 Section 3, ADR-001).

## Repository structure

```
api/index.js            Vercel entry point: runs the Express API as one function
backend/                Express API (CommonJS)
  src/app.js            Builds the app: health check, authentication, module routes
  src/middleware/       Token check, role check, error handler
  src/modules/          One folder per PA3 component (Figure 3.3):
    identity/           Login profile, token verification, Employee accounts (F01)
    scheduling/         Availability, staffing, overtime, drafts and publication (F02)
    roster/             Published schedules and acknowledgement (F03)
    coverage/           Absence, offers and replacement (F04)
  tests/                Jest and Supertest tests
frontend/               React app (Vite); pages follow the PA3 screen list S-01 to S-11
supabase/migrations/    SQL schema from PA3 Section 5, plus the audit_logs table
.github/workflows/      CI: lint, unit tests with coverage and build on every pull request
docs/                   Design, management and AI usage documents
pa/                     Phase submissions (T06-PA0 to T06-PA5, .docx and .pdf)
```

## Run locally

Requirements: Node.js 20 or later, and a Supabase project.

1. Install the dependencies from the repository root:
   ```
   npm install
   ```
2. Configure the environment:
   - copy `backend/.env.example` to `backend/.env` and set `SUPABASE_URL`, `DATABASE_URL` and
     `SUPABASE_SECRET_KEY` (and `SUPABASE_JWT_SECRET` if the project still uses the legacy JWT secret);
   - copy `frontend/.env.example` to `frontend/.env` and set `VITE_SUPABASE_URL` and
     `VITE_SUPABASE_ANON_KEY`.
3. Create or update the database. Run this again after pulling a new file in `supabase/migrations/`:
   ```
   npm run db:migrate
   ```
4. Start the API and the web app in two terminals:
   ```
   npm run dev:api
   npm run dev:web
   ```
   The web app runs on http://localhost:5173 and forwards `/api` to the API on port 3000.

There is no self-registration (FR-19). A Manager creates Employee accounts on S-09 and sends each
Employee a single-use link to set a password. Manager and Boss accounts come from the seed.

## Deploy on Vercel

One Vercel project serves the React build and runs the API under `/api` (PA3 Figure 3.4). The settings
are in `vercel.json`. The function runs in Seoul (`icn1`) because the database is in `ap-northeast-2`;
change `regions` if you use a database in another region.

1. The demo account emails are public in this repository, so use a long random `SEED_PASSWORD`. Change it
   in `backend/.env`, then run `npm run db:passwords`; no other data changes.
2. In Vercel choose **Add New > Project** and import this repository. Keep the root directory `./`.
3. Add these environment variables for **Production** only, then deploy:

   | Name | Value |
   |---|---|
   | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | same as `frontend/.env` |
   | `SUPABASE_URL` | same as `backend/.env` |
   | `DATABASE_URL` | transaction pooler, port 6543; mark it as secret |
   | `SUPABASE_SECRET_KEY` | mark it as secret; never give it a `VITE_` name |

   `VITE_` values are built into the page, so redeploy after changing them. Do not add `SEED_PASSWORD`.
   Leave `TEST_CLOCK` out unless the build is a test build with a fixed time.
4. Every merge into `main` deploys again. Run `npm run db:migrate` first when a merge adds a migration.
5. Check the deployment with the smoke test of PA4 Section 2.6. Part of it is automated:
   ```
   $env:E2E_BASE_URL="https://<your-app>.vercel.app"; npm run test:e2e
   ```
   These tests publish new versions for the week of 04/01/2027.

## Implementation notes: S-09, S-10 and S-11

- S-09 `/accounts` (UC-02): the API creates the Supabase Auth user and returns a one-time token.
  No email is sent and the password never reaches the API. If the profile cannot be saved, the Auth
  user is removed again. The email cannot be changed after creation.
- S-10 `/availability` (UC-03): a week is open until Thursday 23:59 before it, or until the first
  draft is generated. Saving or resetting replaces the declaration of that week.
- S-11 `/staffing` (UC-04): a week uses its own headcounts, or else the template. A published week is
  read-only, and changing the template does not change it.
- Overtime (FR-22): an offer lasts at most 4 hours, because BR-07 allows 4 overtime hours a day. The
  longer limit for public holidays is not implemented. Consent is tied to a hash of the terms, so
  changed terms need a new sign-up and approval.
- Overtime also needs complete hour records: `history_verified_through` must reach the end of the last
  finished week. FX-BASE is verified through 13/12/2026, so without newer records every overtime
  assignment is blocked from 21/12/2026. Set `TEST_CLOCK` to a time before that for a demo.
- `audit_logs` records the Manager, action, target and time of every account, staffing and overtime change.

## Implementation notes: F03 and F04

### F03 published roster

- `backend/src/modules/roster/routes.js` reads the `is_current` version of the selected
  week (`?weekStart=YYYY-MM-DD`). Without a week it uses the current or next published week.
  Every response lists the published weeks for the week picker. S-02 also opens earlier versions of
  the week (`?version=n`).
- S-02 (`/roster/my`) filters `shift_assignments` by the logged-in Employee and the current
  version, then joins `staffing_slots` for shift details.
- S-03 (`/roster/updates`) compares the latest version that affects the Employee with the last
  version they acknowledged (BR-09). Slots only in the newer version are `NEW`, slots only in the
  older one are `CANCELLED`, and slots with a different interval or position are `CHANGED`. The
  acknowledgement endpoint only changes a `PENDING` row of the authenticated Employee.
- S-05 (`/roster/team`) is available to Manager and Boss and combines employees,
  assignments and acknowledgement statuses. Boss team selection is read-only.
- S-08 (`/roster/boss-overview`) summarizes each team's current version, slot/assignment
  coverage, uncovered positions, number of absences, pending acknowledgements and workload. It never
  shows who was absent or why.
- Frontend routes for these screens are `/schedule/my`, `/schedule/updates`,
  `/schedule/team` and `/schedule/overview`. The route guard only checks authentication;
  API `requireRole(...)` is the server-side authorization boundary.

### F04 absence and coverage

- `backend/src/modules/coverage/routes.js` separates Employee and Manager operations.
- S-06 uses `/coverage/my-assignments` for the logged-in Employee's current assignments,
  `/coverage/absence` to create an absence report and its coverage request in one transaction (a
  repeated report returns the open request), `/coverage/my-absences` for past reports, and
  `/coverage/offers/me` plus `/coverage/offers/:offerId/respond` for replacement offers.
- S-07 uses `/coverage/no-show`, `/coverage/requests`, candidate and offer routes for Manager
  actions. Candidate eligibility uses the F02 engine (`checkEligibility`): qualification,
  availability, overlap, 12-hour rest and working-hour limits (BR-03, BR-07). It is checked for the
  candidate list, when the offer is sent and again at confirmation.
- An Employee offer response can only update a `PENDING` offer for that Employee. Manager
  confirmation requires the offer to be `ACCEPTED`. A Manager can cancel an active offer.
- Offers become `EXPIRED` and unresolved requests `UNRESOLVED_AT_SHIFT_END` after the shift ends. The
  API does this when coverage data is next read or changed; there is no background job.
- Replacement confirmation uses `withTeamLock(...)` and a team-row lock. Inside the transaction,
  it re-reads the offer/current version, creates the next immutable published version with the
  same function as F02 publication (so only affected Employees must acknowledge), writes
  replacement assignments (including partial intervals for mid-shift coverage), resolves the
  coverage request and updates the offer. The idempotency key prevents a repeated confirmation
  from creating another version; the transaction should roll back if any write fails.
- Frontend routes are `/coverage/report` for S-06 and `/coverage/manage` for S-07.

### Data for F03 and F04

The seed does not publish a schedule. Log in as `mgr.a@shiftmanager.test`, open **S-04 Weekly
Scheduling**, generate a draft for a week and publish it. To try a no-show or a mid-shift absence,
start the API with `TEST_CLOCK` set to a time inside a shift of that week.

## Checks

| Command | What it does |
|---|---|
| `npm run lint` | ESLint on the backend and the frontend |
| `npm test` | Backend unit and API tests (Jest, Supertest) |
| `npm run test:coverage` | The same tests with a coverage report in `backend/coverage/` |
| `npm run test:integration` | API flows of F01 to F04 on the Supabase test project (`backend/.env.test`); changes are rolled back, except the concurrency tests, which use their own team and delete it |
| `npm run build` | Production build of the frontend |

GitHub Actions runs lint, the tests with coverage and the build on every pull request
(`.github/workflows/ci.yml`).

`npm run test:e2e` runs the Playwright tests (UC-01, UC-05, NFR-03) on the local servers and the
project in `backend/.env`. With `E2E_BASE_URL` it also measures the response times of NFR-01.

The integration tests take a long time because the database is remote. Run one file with, for
example, `npm run test:integration -- roster`. Run `datasets` (NFR-01, draft generation) alone.

Turn off "Allow new users to sign up" in the Supabase Authentication settings. Only a Manager creates
accounts, and TC-19 checks this setting.

## Older design files in `docs/design/`

| File | Phase |
|---|---|
| `C4SystemContextdiagram.png` | PA1 (replaced in PA3 by `figures/F3.1-c4-system-context`) |
| `T06-UseCaseDiagram.png` | PA2 |
| `ShiftManager Prototype.html` | PA2 prototype |

`docs/design/figures/README.md` explains how to edit and re-export the diagrams.
