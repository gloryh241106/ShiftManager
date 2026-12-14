# PA4 AI Usage Log

**Project:** ShiftManager · 404NotFound (Team 6)
**Compiled by:** Nguyễn Huy Hoàng
**Source:** PA4 Test Plan and Test Cases, Section 6 ([`pa/PA4/T06-PA4.pdf`](../../pa/PA4/T06-PA4.pdf))

This log reproduces the disclosures recorded in the source. Lê Hoàng Phúc and Nguyễn Cao Trí had no PA4 task, so they have no entry.

| # | Member | Tool | Task / purpose | How the output was verified and changed |
| --- | --- | --- | --- | --- |
| 1 | Võ Quang Minh | Claude | Read the SRS, design and template; matched the team work plan to pick Minh's sections. | Checked against the work plan and the SRS. |
|  |  |  | Drafted §2.6 entry and exit criteria, smoke test checklist, suspension and resume criteria. | Thresholds (90% pass, NFR-01 P95 ≤ 30 s, 4-hour suspension) to be confirmed with the team. |
|  |  |  | Drafted decision tables (a), (b2) and (d), and the role permission table; added rules a-09, a-10, b-22 to b-24. | Each rule to be checked against AC-23 to AC-49. |
|  |  |  | Drafted test case lists TC-25 to TC-39, TC-40 to TC-69, TC-70 to TC-99 and nine specifications (§4.1, §4.2). | Each test case to be reviewed against the SRS; test cases are designed, not yet run. |
|  |  |  | Looked up Labour Code 2019, Articles 105 and 107, for overtime limits. | Source: hethongphapluat.com; Articles 110 and 111 not verified. |
|  |  |  | Generated §2.4 test case numbers and §5 traceability from the test case list and SRS acceptance criteria; fixed duplicate titles and test data. | Coverage checked by script: every FR-01 to FR-22 and NFR-01 to NFR-05 has at least one test case; mapping to be reviewed. |
| 2 | Nguyễn Huy Hoàng | Claude | Planned the PA4 task split between Hoàng and Minh and the plan for Hoàng's sections, from the SRS, PA3, the V&V lecture slides and the rubric. | Hoàng checked the plan; a second model (Perplexity decision model via OpenRouter) scored balance and conflicts as a second opinion; the task table is marked as reviewed by Minh. |
|  |  |  | Drafted Section 2.3 test values (Labour Code 45/2019 Articles 105, 107; Decree 145/2020 Article 60), Section 3.1 and Section 2.5. | Checked against SRS BR-02, BR-03, BR-07, UC-04 and NFR-01; a separate AI review found missing boundaries (4 h overtime, 48 h week, holiday work), which were added; 2.3 and 3.1 are marked as reviewed by Minh in the task table. |
|  |  |  | Drafted test cases TC-01 to TC-24 and TC-100 to TC-113 and 10 specifications in 4.2. | Independent AI review against the SRS acceptance criteria and Sections 2.3, 2.5 and 3.2; 12 fixes applied to the specifications (for example the TC-49 setup and TC-10 token expiry); test cases are designed, not yet run. |
|  |  |  | Inserted the reviewed text and tables into the PA4 Google Doc. | Each edit compared with the reviewed draft by exporting the doc text; one accidental edit was undone and checked. |
|  |  |  | Final review of PA4 against the rubric: guidance text, IDs, numbering and table of contents. | Findings fixed in the doc; each change compared by exporting the doc text; Hoàng checks the result before submission. |
