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
backend/                Express API (CommonJS)
  src/app.js            Builds the app: health check, authentication, module routes
  src/middleware/       Token check, role check, error handler
  src/modules/          One folder per PA3 component (Figure 3.3):
    identity/           Identity and Accounts (F01): token verification, accounts
                        scheduling/, roster/ and coverage/ are added with F02 to F04
  tests/                Jest and Supertest tests
frontend/               React app (Vite); pages follow the PA3 screen list S-01 to S-11
supabase/migrations/    SQL schema from PA3 Section 5 (17 tables, constraints, indexes)
.github/workflows/      CI: lint, unit tests with coverage and build on every pull request
docs/                   Design, management and AI usage documents
pa/                     Phase submissions (T06-PA0 to T06-PA4, .docx and .pdf)
```

## Run locally

Requirements: Node.js 20 or later, and a Supabase project.

1. Install the dependencies from the repository root:
   ```
   npm install
   ```
2. Create the database: in the Supabase dashboard open **SQL Editor** and run
   `supabase/migrations/20261216000000_initial_schema.sql`.
3. Configure the environment:
   - copy `backend/.env.example` to `backend/.env` and set `SUPABASE_URL` and `DATABASE_URL`
     (and `SUPABASE_JWT_SECRET` if the project still uses the legacy JWT secret);
   - copy `frontend/.env.example` to `frontend/.env` and set `VITE_SUPABASE_URL` and
     `VITE_SUPABASE_ANON_KEY`.
4. Start the API and the web app in two terminals:
   ```
   npm run dev:api
   npm run dev:web
   ```
   The web app runs on http://localhost:5173 and forwards `/api` to the API on port 3000.

Accounts are created by the team (there is no self-registration, FR-19): create the user in
Supabase **Authentication**, then add a row with the same id to `users` (and to
`employee_profiles` for an Employee).

## Implementation notes: F03 and F04

### F03 published roster

- `backend/src/modules/roster/routes.js` reads the `is_current` version of the selected
  week (`?weekStart=YYYY-MM-DD`). Without a week it uses the current or next published week.
  Every response lists the published weeks for the week picker.
- S-02 (`/roster/my`) filters `shift_assignments` by the logged-in Employee and the current
  version, then joins `staffing_slots` for shift details.
- S-03 (`/roster/updates`) compares the latest version that affects the Employee with the last
  version they acknowledged (BR-09). Slots only in the newer version are `NEW`, slots only in the
  older one are `CANCELLED`, and slots with a different interval or position are `CHANGED`. The
  acknowledgement endpoint only changes a `PENDING` row of the authenticated Employee.
- S-05 (`/roster/team`) is available to Manager and Boss and combines employees,
  assignments and acknowledgement statuses. Boss team selection is read-only.
- S-08 (`/roster/boss-overview`) summarizes each team's current version, slot/assignment
  coverage and pending acknowledgements.
- Frontend routes for these screens are `/schedule/my`, `/schedule/updates`,
  `/schedule/team` and `/schedule/overview`. The route guard only checks authentication;
  API `requireRole(...)` is the server-side authorization boundary.

### F04 absence and coverage

- `backend/src/modules/coverage/routes.js` separates Employee and Manager operations.
- S-06 uses `/coverage/my-assignments` for the logged-in Employee's current assignments,
  `/coverage/absence` to create an absence report and unresolved coverage request, and
  `/coverage/offers/me` plus `/coverage/offers/:offerId/respond` for replacement offers.
- S-07 uses `/coverage/no-show`, `/coverage/requests`, candidate and offer routes for Manager
  actions. Candidate eligibility uses the F02 engine (`checkEligibility`): qualification,
  availability, overlap, 12-hour rest and working-hour limits (BR-03, BR-07). It is checked for the
  candidate list, when the offer is sent and again at confirmation.
- An Employee offer response can only update a `PENDING` offer for that Employee. Manager
  confirmation requires the offer to be `ACCEPTED`.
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
| `npm run test:integration` | F03/F04 API flow on the Supabase test project (`backend/.env.test`); every change is rolled back |
| `npm run build` | Production build of the frontend |

GitHub Actions runs lint, the tests with coverage and the build on every pull request
(`.github/workflows/ci.yml`).

## Older design files in `docs/design/`

| File | Phase |
|---|---|
| `C4SystemContextdiagram.png` | PA1 (replaced in PA3 by `figures/F3.1-c4-system-context`) |
| `T06-UseCaseDiagram.png` | PA2 |
| `ShiftManager Prototype.html` | PA2 prototype |

`docs/design/figures/README.md` explains how to edit and re-export the diagrams.
