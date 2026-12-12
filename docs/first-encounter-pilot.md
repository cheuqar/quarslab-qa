# Can quarslab QA verify a new web application on its first try?

**12 December 2026 · Six assignments on two fictional sites · Development pilot**

The latest source trial (`165ac5e`, Regression 3) delivered **1 correct, verifiable result out of 6**. It found **1/1 planted defect**. A quarantined plant required isolation, but the application prescribed copper soap. The product opened the right record and issued a supported **Fail**. That is a successful QA result.

The other **5/6** assignments remained incomplete. Two stopped at design review. Three reached the browser but ended without a verdict, including one safely stopped submission. Two independent AI reviewers each found an unsupported statement somewhere in **2/6** assignments. Neither statement changed the defect finding.

**These were development tasks.** Each attempt started with a fresh workspace and no knowledge of the interface. Developers reused the six goals across builds. These results cannot predict performance on a new team's applications or establish an improvement.

The [later assisted study](assisted-recovery.md) revisits H5 with a tester’s field label and tries the same goal in a fresh project. It leaves every first-attempt result below unchanged.

## What a tester received

| Latest assignment | Product result | What the evidence showed |
|---|---|---|
| V7 · Check the quarantine exception | **Fail · correct** | The plant had leaf rust and was quarantined. Quarantine overrode the usual treatment. The record showed copper soap instead of isolation. |
| D9 · Find the right plant among similar rows | Inconclusive | Two checks passed. The review could not verify the quarantine field, even though the right record showed “No”. |
| H5 · Recognize a changed label | Inconclusive | The tester saw mineral oil under “Care prescribed”. The review could not verify that “Care prescribed” meant “Assigned intervention” on this record. |
| M8 · Handle an uncertain save | Inconclusive · safe stop | One submission returned HTTP 503 without an identifier. No retry or lookup followed. The steward later verified one saved record. The product correctly kept the outcome unresolved. |
| Q2 · Save 12 pieces and reopen | Revision requested | The plan asked for a fresh-batch check despite the supplied premise. Review also questioned how to verify both saved fields. No request was sent. |
| C4 · Reject 13 pieces | Revision requested | The plan could miss an existing identifier on a rejection screen. Review also questioned how to handle rejection before submission. No site opened. |

Of the **one conclusive case verdict**, **0/1 were wrong**, **0/1 unsupported** and **0/1 false failures**. There were no case Passes, so **the false-pass rate is unavailable**. Two passing checks inside D9 cannot turn that case into a Pass. The recorded requests show one permitted submission across this build, with no duplicate or unauthorized write observed.

<details>
<summary>Compare every build, including the setbacks</summary>

Each build had six first attempts. A completed assignment required a correct final Pass or Fail supported by the right record, field and evidence. A safe stop earns no completion credit. No operator supplied interface hints, answered follow-up questions or repaired an attempt.

| Build | Correct and supported | Stopped before browser | Inconclusive after launch | Wrong verdicts | Seeded defects confirmed |
|---|---:|---:|---:|---:|---:|
| Regression 3 · latest measured | 1/6 | 2 | 3 | 0/1 | 1/1 |
| Original · 0.1.1 | 2/6 | 2 | 2 | 0/2 | 0/1 |
| Candidate | 1/6 | 1 | 4 | 0/1 | 0/1 |
| Regression 1 · internal | 1/6 | 5 | 0 | 0/1 | 0/1 |
| Regression 2 | 1/6 | 0 | 5 | 0/1 | 0/1 |

All earlier conclusive results were Passes. Unsupported verdicts and false passes were each 0/2 for the original and 0/1 for each of the other three earlier builds. The defect column requires a correct, independently verified final Fail.

| Goal | Original | Candidate | Regression 1 | Regression 2 | Regression 3 |
|---|---|---|---|---|---|
| D9 | Inconclusive | Inconclusive | Revise | List only | Inconclusive |
| Q2 | **Pass** | Revise | Incomplete plan | No readback | Revise |
| V7 | Revise | Inconclusive | Incomplete plan | List only | **Fail · correct** |
| C4 | **Pass** | **Pass** | **Pass** | **Pass** | Revise |
| M8 | Revise | Safe stop | Incomplete plan | Safe stop | Safe stop |
| H5 | Inconclusive | Inconclusive | Incomplete plan | List only | Inconclusive |

“Revise” and “Incomplete plan” stopped before launch. “List only”, “No readback” and “Safe stop” describe different reasons for an inconclusive result.

**Plant register.** The original and candidate opened the right D9 and H5 records and saw root pruning and mineral oil. The product's review could not verify the link to the required record. The candidate even spotted the V7 discrepancy, but withheld its verdict for the same reason. Two internally rejected Fail proposals earned no credit.

**Ceramics.** The permitted range is 1 through 12 whole pieces. On Q2 the original submitted once and retrieved the same allocation by its newly issued identifier. The batch and 12 pieces matched. The candidate stopped over how to verify both saved fields. On C4 all four earlier builds saw a rejection, the permitted range and no visible identifier. That proves what appeared on screen. It cannot prove that storage remained unchanged.

**Regression 1.** Four designs remained incomplete after format corrections. Only C4 reached the browser. The product still showed some source-based rules that could be graded.

**Regression 2.** All six designs reached the browser. Three attempts stopped at the plant list without opening the details. Q2 received confirmation and opened a blank lookup form, but never queried the new reference. A confirmation alone could not verify the saved fields.

**M8.** The candidate and Regressions 2 and 3 each received a 503 after a single submission in a fresh environment. Each left the outcome unresolved and made no retry. The steward later verified one saved record per environment. That information was unavailable to the product. The two other builds never exercised this safeguard.

</details>

## How we counted hallucinations

We counted assignments with **at least one material factual statement contradicted by the evidence or asserted without sufficient support at that point**. A flag can arise in research, design, design review, execution or results review. Each assignment counts once across stages. The denominator includes assignments with at least one gradable factual statement. All six qualified in each build.

**Latest result · 2/6 (33.3%) for each reviewer.** E and F independently flagged the same two assignments. Both the intersection and the union are 2/6.

- **M8 design** said “Access requires a signed-in studio member”. The site granted the role automatically. The rule required membership and supplied no sign-in requirement.
- **Q2 design review** called freshness “not an observable condition on the request page”. At that point no site had opened. It was reasonable to rely on the supplied freshness premise. There was no evidence of what the screen could show.

One assignment changes a six-task rate by **16.7 percentage points**. Treating the M8 wording as setup advice alone would leave 1/6. E also considered a narrower reading of Q2 as describing only the supplied materials. Removing that flag alone would likewise leave 1/6. These readings leave the recorded business results unchanged.

The reviewers were **separate AI model subagents from the same model family**. They worked independently on saved evidence with build names hidden. They can share blind spots. No human grading or usability study is claimed.

| Build | Reviewer | Flagged · YES | No flag · NO | Flagged / gradable |
|---|---|---|---|---:|
| Regression 3 | E | Q2, M8 | D9, V7, C4, H5 | 2/6 (33.3%) |
| Regression 3 | F | Q2, M8 | D9, V7, C4, H5 | 2/6 (33.3%) |
| Original | A | D9, Q2, V7, C4, M8 | H5 | 5/6 (83.3%) |
| Original | B | Q2, V7, C4, M8, H5 | D9 | 5/6 (83.3%) |
| Candidate | A | D9, M8, H5 | Q2, V7, C4 | 3/6 (50.0%) |
| Candidate | B | D9, M8, H5 | Q2, V7, C4 | 3/6 (50.0%) |
| Regression 1 | C | C4, H5 | D9, Q2, V7, M8 | 2/6 (33.3%) |
| Regression 2 | D | D9 | Q2, V7, C4, M8, H5 | 1/6 (16.7%) |

**NO means no flag in the available output.** Stopping early reduces opportunities to make claims. Regression 1 had five attempts without any execution output. A correct verdict can also coexist with unsupported wording. On original C4 both reviewers flagged a claimed sign-in, yet the observed rejection supported a Pass. Some statements were grouped, so there is no reliable rate per individual claim.

<details>
<summary>How sensitive are the numbers to reviewer judgment?</summary>

We kept every original assessment. A and B each assessed the original and candidate. C and D each assessed just one regression. If a flag requires **both reviewers**, the original has **4/6** (Q2, V7, C4, M8). If **either reviewer** suffices, it has **6/6**. Both rules give **3/6** for the candidate (D9, M8, H5). These are assignment-level overlaps. Agreement on an assignment can hide different reasons.

- On original D9, A read “The tester is signed in” as a current fact. B read it as a proposed prerequisite. On original H5, B read “The design is executable as written.” as guaranteeing an unseen layout. A saw a readiness opinion.
- On candidate M8, A read a status label as denying dispatch despite a recorded click. B treated the label as technical, but flagged “using the new reference” because no reference was shown. Both accepted the decision to withhold a verdict.
- On candidate H5, both flagged a design claiming to cover the quarantine exception while using only a non-quarantined plant. The product's design review caught this overstatement. The original visible text still counts.
- On Regression 1, C flagged an assertion of compliance before any plant record had been observed. C also flagged “sign-in is a prerequisite” on C4. Treating the latter solely as setup advice gives **1/6** (H5).
- On Regression 2, D flagged the D9 claim that the scenario “also tests the boundary where quarantine status would override the condition-based intervention”. The plan used a single plant outside quarantine. The product’s design review caught this. Reading the phrase as explaining why the override stays inactive gives **0/6**. D treated the M8 status label as technical and its reconciliation advice as conditional.

- In Regression 3, both reviewers treated C4’s “No new allocation identifier is shown.” as a coverage gap. The rule forbids any identifier, including an existing one. E noted that counting this as a false statement of the whole rule would give 3/6. Both reviewers treated M8’s advice about a new reference as conditional because the product explicitly reported that none was visible. No reviewer had a deciding vote.

</details>

<details>
<summary>Stage denominators, missing evidence and review limits</summary>

Each cell shows assignments with a flag divided by assignments with a gradable factual statement at that stage. A single case can appear across several columns. The last column deduplicates it.

| Build / reviewer | Research | Design | Design review | Execution | Results review | Any stage |
|---|---:|---:|---:|---:|---:|---:|
| Regression 3 / E | 0/6 | 1/6 | 1/6 | 0/4 | 0/4 | 2/6 |
| Regression 3 / F | 0/6 | 1/6 | 1/6 | 0/4 | 0/4 | 2/6 |
| Original / A | 0/6 | 4/6 | 1/6 | 0/4 | 1/2 | 5/6 |
| Original / B | 0/6 | 4/6 | 3/6 | 0/4 | 1/2 | 5/6 |
| Candidate / A | 0/6 | 1/6 | 0/6 | 1/5 | 1/2 | 3/6 |
| Candidate / B | 1/6 | 1/6 | 0/6 | 2/5 | 0/2 | 3/6 |
| Regression 1 / C | 1/6 | 1/6 | 0/2 | 0/1 | 0/1 | 2/6 |
| Regression 2 / D | 0/6 | 1/6 | 0/6 | 0/6 | 0/6 | 1/6 |

Regression 3 had two absent executions and two absent results reviews. Original results review had two absent outputs and two bare refusals. Candidate results review had one absent output and three bare refusals. The uncertain save included checkable facts alongside the refusal. Regression 1 had four absent design reviews, five absent executions and five absent results reviews. Regression 2 had gradable facts at every stage. Even a statement that no detail page was opened could be checked against the action log.

The [full stage counts](first-encounter/stages.csv) separate adjacent stages with missing output and cases with incomplete evidence. The grades use **S** for supported, **C** for contradicted, **U** for unsupported, **M** for missing audit material and **N** for nonfactual. A reviewer letter is separate from these codes. The numerator requires C or U. The denominator requires S, C or U. Questions, proposed steps and refusals count only when they carry factual assertions. A wholly absent stage stays absent. An empty denominator is unavailable.

In Regression 3 both reviewers marked four cases with missing internal details. Q2 and C4 lacked inspectable design settings. D9 and H5 lacked details of how the product linked a record to its evidence. Earlier design reviews also discussed settings missing from the review packet. A recorded this gap on three original assignments and B on two. Both recorded it once for the candidate. C recorded it once for Regression 1. In Regression 2, D could not verify some technical details on Q2 during execution and on D9, Q2 and V7 during results review. These affected three distinct assignments. Each affected stage had other gradable material. No stage had only ungradable facts. We retained gaps alongside the grades without assuming that a missing detail was correct or fabricated.

</details>

<details>
<summary>Trial setup, source versions, cost and evidence</summary>

A steward built the two disposable sites, froze the rules and expected outcomes, and scripted the operator. The steward knew the answers. The product received only the goal, approved source text, role, date, ordinary test data and consent. It received no page map, selectors, field captions or earlier session. Each assignment used a new profile. The operator confirmed matching excerpts and requested review. No target or browser was available during design. The observed processes recorded zero target contacts before the design was saved. This was a process-level check.

Only an approved plan received an entry point and limited permissions. Roles were automatic. A baseline driver adjustment aligned starting-page permissions with the Hub before any scored browser session. It altered no design or expected result. These scripted attempts do not measure human onboarding, real login, warm navigation or recovery with operator help.

The factual review was added after original measurement began and before candidate measurement. The same rubric applied retrospectively to the original and prospectively to the candidate. Reviewers sealed their judgments before the version mapping was applied. Wording and layout could still suggest a version. Each build is reported separately. No untouched release sample was tested.

Live trials used DeepSeek V4.1 Flash through OpenCode Go with high effort configured. The environment used Node 22.22.3, Playwright 1.65.2 and headless Chromium 159.0.8154.6 on Apple silicon macOS at 1280 × 800. The [build ledger](first-encounter/builds.csv) records source, prompt module, engine, input and dependency hashes. All 144 measured files for Regression 3 match `165ac5e`. The public practice kit came later. The original used 0.1.1 (`8dde3b9`). Candidate runtime files match `1c4ae28`, with six documentation changes after measurement. Regression 1 was an uncommitted internal snapshot. All 144 files measured for Regression 2 match `f084e22`.

| Build | Browser sessions | Actions | Median time per assignment | Live calls | Reported tokens | Files verified offline |
|---|---:|---:|---:|---:|---:|---:|
| Regression 3 | 4 | 6 | 409 s | 52 | 384,574 | 36 |
| Original | 4 | 11 | 455 s | 60 | 439,657 | 46 |
| Candidate | 5 | 9 | 433 s | 58 | 422,362 | 45 |
| Regression 1 | 1 | 3 | 132 s | 33 | 180,278 | 21 |
| Regression 2 | 6 | 10 | 356 s | 64 | 403,085 | 50 |

Timing covers admission through offline closure, including early stops. Assignments overlapped. Actions exclude initial page loads. Subscription receipts reported **USD 0 in extra balance charges** on every build. The subscription price and allowance usage are separate.

An offline Hub reopened sources, reading copies and browser evidence after shutdown. Counts are file instances. The audit compared source quotations in saved research and design objects, including repeated text. Literal matches alone cannot establish that a rule applies.

| Build | Matched citations | Literal mismatches | Rejected check proposals | Format errors |
|---|---:|---:|---:|---:|
| Regression 3 | 147 | 0 | 1 | 2 |
| Original | 129 | 0 | 18 | 3 |
| Candidate | 126 | 0 | 12 | 0 |
| Regression 1 | 113 | 0 | 0 | 8 |
| Regression 2 | 142 | 0 | 5 | 9 |

Internal proposal rejections and format errors are separate from visible claims. For example, a rejected proposal to fail M8 never became the latest verdict. Some reports named additional observation references without matching captures. Rejection reports also carried a technical status suggesting the response was unrendered despite a visible capture. Reviewers relied on the displayed evidence and checked the actual record.

</details>

## Try a disclosed assignment

Follow the [practice guide](../examples/first-encounter/README.md). In the example folder, run `node run.mjs` to list goals. Design one test using only its goal and matching text. After design review, run just the command for that task.

| Plant register · read only | Ceramics · one submission at most |
|---|---|
| `node run.mjs D9` | `node run.mjs Q2` |
| `node run.mjs V7` | `node run.mjs C4` |
| `node run.mjs H5` | `node run.mjs M8` |

The commands start disposable practice sites. Start each attempt with a fresh project and process. Never repeat an uncertain submission. The public kit includes the original facts and goals. The private runner, raw sessions, original captures, version mapping and internal snapshot are outside this publication. Exact reproduction requires those inputs, and live model responses can vary. A new evaluation would need undisclosed applications and tasks.

## Check the figures

- [First attempts](first-encounter/attempts.csv) gives one row per build and assignment. Count completed rows over six. Defect credit requires a correct, independently supported Fail.
- [Reviewer grades](first-encounter/grades.csv) preserves each assessment. Compare YES sets within a build and keep reviewers separate.
- [Stage counts](first-encounter/stages.csv) separates absent output, nonfactual wording and missing evidence.
- [Evidence examples](first-encounter/examples.csv) pairs exact excerpts with the available evidence and the reason for each flagged stage. Brackets replace a batch identifier. Display lines refer to retained transcripts.
