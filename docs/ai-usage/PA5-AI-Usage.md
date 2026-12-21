# PA5 AI Usage Log

**Project:** ShiftManager · 404NotFound (Team 6)
**Compiled by:** Nguyễn Huy Hoàng
**Source:** PA5 Implementation, Testing and Deployment, Section 7 (`pa/PA5/T06-PA5.pdf`)

This log reproduces the disclosures recorded in the source. Lê Hoàng Phúc and Nguyễn Cao Trí had no PA5 task, so they have no entry.

| # | Member | Tool | Task / purpose | How the output was verified and changed |
| --- | --- | --- | --- | --- |
| 1 | Nguyễn Huy Hoàng | Claude | Drafted the PA5 task table (Phân công tab) and pre-filled the known parts of the PA5 document from PA2, PA4 and the repository. | Names and IDs were copied by script from the PA2 and PA4 exports, not retyped. |
|  |  |  | Wrote the project skeleton, CI workflow, database migration and F01 login. | Lint, unit tests and CI passed. Minh approved PR #20. |
|  |  |  | Wrote the database scripts and the FX-BASE test data. | Run on the development and test databases. Minh approved PR #21. |
|  |  |  | Wrote the F02 scheduling engine, its API and S-04. | Unit and Playwright tests passed. A stale-week error was found and fixed (D-09). Minh approved PR #23. |
|  |  |  | Checked F03 and F04 from PR #22 and wrote the F04 fixes. | Integration tests on the test database, rolled back after each run. Minh approved PR #24. |
|  |  |  | Wrote S-09, S-10, S-11, overtime and the Vercel configuration. | Integration tests found D-10, which was fixed. Minh approved PR #25. Hoàng deployed the site. |
|  |  |  | Wrote the Jest, Supertest and Playwright tests, ran the remaining PA4 test cases and fixed D-12 to D-24. Hoàng fixed D-16 in the Supabase settings. | 174 unit and integration tests passed. TC-19 passed after Hoàng changed the Supabase setting. Minh approved PR #26. Hoàng ran the 24 Playwright tests on the deployed site: all passed, TC-101 after a correction of the test script. Hoàng also ran the acceptance walkthrough there: 42 of 42 criteria passed. |
|  |  |  | Drafted Sections 1 to 5 of the PA5 document and matched test results to PA4 test cases. | Results come from test output, the repository and the deployed site. All 113 test cases were run. |
| 2 | Võ Quang Minh | GitHub Copilot in VS Code | Primary implementation of F03 backend/frontend. | Reviewed routes, SQL, role checks, UI, and response shapes; changed or rejected AI output that did not match the requirements. |
|  |  |  | Primary implementation of F04 backend/frontend. | Reviewed eligibility, statuses, transactions, UI flows and database effects; requested fixes where needed. |
|  |  |  | Debug and fix F03/F04 compile, runtime and integration issues. | Reproduced issues, reviewed logs/diffs and reran lint, tests and build after fixes. |
|  |  |  | Ran available lint, tests, build and API/UI checks. | Recorded actual pass/fail results and reran checks after fixes; no pass was claimed for flows not actually run. |
