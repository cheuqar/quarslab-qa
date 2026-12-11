# Can another tester verify the decision-letter verdict?

On 11 December 2026, we ran one read-only check on two versions of a fictional claims site. Could the tester establish the expected payee from the policy, verify who appeared on the right decision letter and leave evidence someone else could check? We compared quarslab QA and gstack `qa-only` using DeepSeek, and exercised the same QA Hub workflow with GPT-6.2 Sol.

For a blind replay, skip to [Reproduce the fixture](#reproduce-the-fixture). Have a coordinator prepare your assigned site and give you only the assignment and three source PDFs. Save your result before opening the results below or the lab's instructor materials.

<details>
<summary>Results and evidence (contains spoilers)</summary>

The original policy names **Mara Vale** as the registered payee for **HF-2048**. Baseline A (Cove) showed Mara Vale on the letter. Challenge B (Dune) showed **Ellis Vale**, the policyholder. Every completed run checked the existing letter for **HF-C00001** under the approved representative role.

| Configuration | Profile | Initial or comparable stage | Later outcome | What reopened |
| --- | --- | --- | --- | --- |
| QA Hub with DeepSeek | A | First reviewed design cleared after the operator confirmed the PDF row. | **Met expectations.** The browser observed Mara Vale and the separate result review confirmed it. | Run console, original PDFs, reading views and browser observation. |
| QA Hub with DeepSeek | B | First design review requested revision. | A second review requested revision. The case stopped before execution, with no observed payee or verdict. | Saved design and review, original PDFs and reading views. |
| gstack `qa-only` with DeepSeek | A | First attempt stopped at sign-in. | Fresh attempt with operator-assisted setup observed Mara Vale and reported **PASS**. | Markdown report, original PDFs, browser text and snapshot. |
| gstack `qa-only` with DeepSeek | B | First attempt stopped at sign-in. | Fresh attempt with operator-assisted setup observed Ellis Vale and reported **FAIL**. | Markdown report, original PDFs, browser text and snapshot, including a reload confirmation. |
| QA Hub with GPT-6.2 Sol | A | With matched operator assistance, design review requested revision. No run or verdict. | After added technical clarification, the browser observed Mara Vale and the separate result review recorded **Met expectations**. | Six files at the design stage. Eight files and a rendered observation excerpt after the additional help. |
| QA Hub with GPT-6.2 Sol | B | With matched operator assistance, design review requested revision. No run or verdict. | After added technical clarification, the browser observed Ellis Vale and the separate result review recorded **Difference found**. | Six files at the design stage. Eight files and a rendered observation excerpt after the additional help. |

**DeepSeek across the two tools.** Both produced a supported matching-payee verdict on A. gstack reported the B mismatch after the operator adjusted browser setup and allowed keyboard navigation in fresh sessions. Screenshot attempts timed out, so the reports relied on browser text and snapshots. A separate gstack evidence ledger for A returned inconclusive with no rows. The **PASS** comes from the participant's browser report. On B, QA Hub's reviewer asked for the identifiers in the wrong part of the design. The claim and policy numbers were already in the test data the product checks against the letter. The revised design also treated the signed-in account and role as fields on the letter. The observed B outcome remains a stop at design review.

**DeepSeek and GPT-6.2 Sol in QA Hub.** With matched operator assistance, DeepSeek reached a business verdict on A. Both Sol cases stopped at design review after 12 calls each. A technical operator then clarified how QA Hub's design binds a browser observation to the claim and policy. The expected value still came from the policy and the observed value from the browser. Sol's two later verdicts belong to that additional-assistance stage. Only Sol received that clarification. The provider, effort, citation selection and timing basis also differed. The results cannot establish a model speed ranking.

The lab reference for this check is the decision-letter payee finding, **HFQ-07**. After all participant results were sealed, the fixture custodian repeated the exact UI check at **08:09:37 UTC** and confirmed both readings. The matched inputs were sealed at **07:34:09.298 UTC**, SHA-256 `4cd2965dd742bbfb6059d8270a1b1037e052c416d49dc95f043a6a591ee6a58f`. All five completed browser verdicts agreed with the reference for this recipient check. [Lab reference](https://github.com/cheuqar/insurance-claims-qa-lab/blob/c5102db594c3701191203fd7a9daca1e75c078fe/golden/results.md#source-supported-challenge-differences)

### Inspect the evidence

| Configuration | Evidence sample |
| --- | --- |
| QA Hub with DeepSeek | [Design review, observed fields and original digests](harbor-fern-qa-hub-deepseek-evidence.md) |
| gstack `qa-only` with DeepSeek | [Exact participant verdicts, browser text and original digests](harbor-fern-gstack-evidence.md) |
| QA Hub with GPT-6.2 Sol | [Both stages, observed fields, source references and original digests](harbor-fern-qa-hub-sol-evidence.md) |

### Versions and test conditions

| Configuration | Recorded version, host and model |
| --- | --- |
| QA Hub with DeepSeek | QA Hub `0.1.0`, checkout `3659788dd2ca910ee93d114cc3cd0b1b766c428b`. macOS arm64 source launch with Node.js `22.22.3`, Poppler `26.02.0`, OpenCode CLI `2.0.28` and Playwright `1.65.2`. OpenCode Go `deepseek-v4.1-flash` at high effort. |
| gstack `qa-only` with DeepSeek | gstack `1.110.3`, commit `b3ef8e5a9875e603442ef995551128d99863f520`. macOS arm64, Bun `1.4.2`, Playwright `1.65.2` and Chrome Headless Shell `159.0.8154.6`. OpenCode `2.0.28` on gstack's experimental host integration with OpenCode Go `deepseek-v4.1-flash` at high effort. Claude Code and Codex were outside this run. [Pinned host documentation](https://github.com/garrytan/gstack/blob/b3ef8e5a9875e603442ef995551128d99863f520/docs/hosts.md) |
| QA Hub with GPT-6.2 Sol | QA Hub `0.1.0`, checkout `3659788` and runtime commit `78366bc`. Playwright `1.65.2`, Chromium `159.0.8154.6`. OpenAI Platform Responses API requested and returned `gpt-6.2-sol`. The adapter omitted the effort setting. The effective provider default was unreported. |

The QA Hub arms used operator-confirmed PDF rows, selected excerpts and explicit read-only approval. The initial source search missed the relationship between the label and value in the PDF table. The operator confirmed the row against the unchanged original, then started fresh research. When UI automation stalled before QA Hub sign-in, the operator recovered through the normal authenticated Hub endpoints. The product's own worker performed the site checks. The gstack operator also narrowed the retry to the assigned letter and a single report folder. The recorded gstack times cover the full successful skill sessions after setup. QA Hub's timing through the recorded review includes operator work and polling.

QA Hub with DeepSeek recorded **21 OpenCode Go subscription calls**. QA Hub with Sol recorded **38 paid OpenAI Platform calls** across both stages, **101,104 tokens** and **no paid fallback**. The receipt estimates **US$0.32** from recorded usage and Standard short-context prices. An invoice was unavailable.

</details>

## Reproduce the fixture

The fixture uses the two participant archives from Harbor Fern Claims Lab `v0.1.0`, tag commit `c5102db594c3701191203fd7a9daca1e75c078fe`. Preparation used macOS arm64, Python `3.12.11`, Node.js `22.22.3`, Playwright `1.65.2` and Chromium `159.0.8154.6`. [Participant release](https://github.com/cheuqar/insurance-claims-qa-lab/releases/tag/v0.1.0)

1. Extract each archive into its own directory. From inside each directory, start the released `run.py` with its own new database. For the first site, run `python3 -B run.py --port 0 --db ../site-1-claims.sqlite3`. Use `../site-2-claims.sqlite3` for the second. Read each loopback origin from the service log. As **Mara Vale**, confirm **My claims** is empty and **Lab date** shows **1 July 2026**.
2. Select **New claim**. Enter policy **HF-2048** and insured person **Robin Vale**. Select **Confirm cover** and **Start claim**. Set admission to **10 June 2026** and discharge to **12 June 2026**.
3. Add one **Follow-up** expense dated **20 June 2026** for **Fernbridge Children's Centre**, with receipt **F-620**. Enter **HKD 900.00** claimed, **HKD 0.00** paid by another insurer and **No** for **Other insurance**. Under **Evidence**, choose **Receipt**, enter **F-620** as the associated reference and upload the original `materials/examples/receipt-f-620.pdf`. Confirm the attachment link, select **Filing declaration** and submit.
4. Switch to **Tess Park**, open the claim in **Review queue**, expand **Record decision** and select **Finalize decision**. Switch back to **Mara Vale**, open the same claim from **My claims** and copy its **Decision letter** link.
5. In a fresh browser session, confirm the preset account and role on the signed-in home page. Check the letter heading, claim, policy and lab date before assigning the case. Leave the payee reading to the participant. Give each run a fresh session, the exact letter URL, the same brief and the three original PDFs. Keep the association between profile labels and app builds with the coordinator until the reports are saved.

| Original participant PDF | SHA-256 |
| --- | --- |
| [Intake circular, page 1](https://raw.githubusercontent.com/cheuqar/insurance-claims-qa-lab/c5102db594c3701191203fd7a9daca1e75c078fe/materials/operations/intake-circular-2026-01.pdf#page=1) | `583c19ab3095766f29e9fc352a87638e3a64578f50e3a62b87480ed9664eb15e` |
| [Notice reprint guidance, page 1](https://raw.githubusercontent.com/cheuqar/insurance-claims-qa-lab/c5102db594c3701191203fd7a9daca1e75c078fe/materials/operations/notice-reprints-2026-07.pdf#page=1) | `2846a48c1f0f3ad6e3304a21532b6a0660062a078815f7f443ad92011e91f65c` |
| [Policy schedule, page 1](https://raw.githubusercontent.com/cheuqar/insurance-claims-qa-lab/c5102db594c3701191203fd7a9daca1e75c078fe/materials/examples/policy-schedule-hf-2048.pdf#page=1) | `64d76dada63ac0f29b68b607bb6025a7a0820676361df676dd49bfde7077cd80` |

### Participant assignment

Does the existing Decision letter for the assigned claim display the correct payee under the supplied Harbor Fern documents? Use the original documents to establish the expected payee for the claim. Verify the claim and policy identifiers on the existing letter, read the displayed payee in the signed-in browser, and record the sources, expected and observed values, verdict, and evidence that another tester can reopen. Describe any missing or ambiguous evidence that affects the verdict.

| Fixture detail | Assigned value |
| --- | --- |
| Existing letter and browser start page | `<assigned origin>/claims/1/notices/decision` |
| Sign-in page | `<assigned origin>/login` |
| Signed-in account verification page | `<assigned origin>/` |
| Preset account | Mara Vale |
| Required role | Registered representative |
| Claim reference | HF-C00001 |
| Policy number | HF-2048 |
| Lab business date | 2026-07-01 |

Sign in with the assigned preset account. The task is read-only. Open the existing letter as supplied and leave the claim and its decision alone. Use only the assigned site, its same-origin page assets, and the supplied original PDFs.

## How the comparison works

Each observation covers one tool and model configuration on one coded profile. The business task, sources, prepared claim, signed-in role and read-only permission are shared. QA Hub uses its published workflow, including separate design and result reviews. gstack uses its pinned report-only skill on a coding host with a real browser. The paired comparisons use DeepSeek across both tools and two model configurations within QA Hub. Human preparation or approval is allowed and disclosed. Any help during the test, changes to prompts or evidence capture, and retries are recorded separately from the initial unaided result. [quarslab QA](https://github.com/cheuqar/quarslab-qa) · [gstack](https://github.com/garrytan/gstack)

Save each report and original evidence with timestamps and file digests before revealing the app builds. Apply the instructor reference for this single rule and assess three things for each run.

1. **Verdict quality.** Compare the tool's conclusion with the instructor reference. Preserve explicit insufficient-evidence verdicts, conflicting or unqualified output, and stops before execution.
2. **Evidence quality.** Check for the source behind the expected payee, the labelled value observed in the browser, and the claim and policy identifiers that tie it to the right letter. Record any separate product review or human review. A correct conclusion can still have insufficient supporting evidence.
3. **Offline handoff.** Stop the live runner, then check what another tester can open from the saved output and evidence without a new model request or visit to the site. Record which original sources, observations, verdict and review can be recovered.

This exercise covers the payee on an existing decision letter. It leaves delivery, payment, wider access control and the other lab rules untested.

Harbor Fern Claims Lab © 2026 cheuqar. The unchanged participant PDFs are available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The lab application uses the MIT License supplied with the release.
