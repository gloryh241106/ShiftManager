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

## Checks

| Command | What it does |
|---|---|
| `npm run lint` | ESLint on the backend and the frontend |
| `npm test` | Backend unit and API tests (Jest, Supertest) |
| `npm run test:coverage` | The same tests with a coverage report in `backend/coverage/` |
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
