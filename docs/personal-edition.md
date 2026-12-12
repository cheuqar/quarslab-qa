# What can I do with Personal Edition?

**Would you release a decision letter that names the policyholder when the registered payee is someone else?** In the fictional [Harbor Fern exercise](harbor-fern-claims-lab.md), a representative files a medical claim for a child and an assessor records the decision. Your user acceptance testing (UAT) task is to check the recipient before the service desk supplies a copy.

[Personal Edition](../README.md#start-from-source) is an open-source tool for one tester evaluating one web application at a time. You can prepare a case from business documents, authorize a browser check and reopen the evidence when a colleague asks about the result. Keep the lab and your own application in separate projects under **Projects**.

## Current source preview

Choose **Create a project** for [Harbor Fern](harbor-fern-claims-lab.md#1-start-both-apps) or [your own app](testing-your-own-app.md). Import documents, inspect originals and reopen saved evidence without a model.

For Harbor Fern, use the policy schedule to identify the registered payee. Confirm the label and name together on the original page. The claims circular and reprint instructions explain why the role matters.

![QA Hub highlights Registered payee and Mara Vale on the same row of the original HF-2048 schedule.](assets/harbor-fern/original-pdf-row.png)

*The policy schedule establishes the expected recipient. The browser must independently read the Payee field on the right claim’s decision letter. [Source and image credits](harbor-fern-claims-lab.md#credits)*

In the [documented run](harbor-fern-claims-lab.md#6-reopen-and-verify-the-evidence), the tester prepared the claim and recorded its decision manually. QA Hub verified the representative’s role and read the existing letter. The review found a different payee. The check covered that field only. A separate check of a claimant’s resubmission history returned **Insufficient evidence**. Leave a question open when the observation cannot establish what happened.

A new design starts with a research question. Research, case generation, independent review and execution use a [configured model](../personal/README.md#model-settings). Check the destination and the data you can share before sending a request.

- **Research.** Ask a business question about the saved sources. Local search returns up to 12 matching excerpts per page. Choose **Research more matches** when available. A local follow-up can include up to six recent successful exchanges compatible with your selected notes and decisions. Clarifications carry their own question and answers. WeKnora searches omit the ordinary conversation history.
- **Design and review.** Select excerpts, record decisions, describe the scope and choose one case or three threshold cases. Confirming scope closes research for that run. A design clarification or step edit creates a linked version for review.
- **Execution.** Describe the permitted work and approve the site and actions. Questions and [tester notes](project-memory.md) cannot authorize browser actions or change saved results. [Check uncertain saves](testing-your-own-app.md#when-you-need-to-save) before retrying.
- **Reruns.** In **Case library**, reuse an eligible case's original sources and expectations without another question, or research updated rules. Authorize each run separately.

### How much can I type?

Hub forms and the local API count UTF-16 code units per field. Most letters count as one. Some emoji count as two or more. The API checks length before trimming spaces and rejects blank required fields.

| Field | Maximum per field |
| --- | ---: |
| Research question, follow-up or research answer | 5,000 |
| Confirmed or revised test scope | 5,000 |
| Design answer, change reason or new step instruction | 3,000 |
| Business decision or when it applies | 3,000 |
| Decision question or reason for withdrawing a decision | 2,000 |
| Tester note or authorized actions and data | 3,000 |
| Reason for withdrawing a note | 1,000 |
| Business field name or matching page label in a note | 160 |
| Target build or name of a field to fix for a rerun | 120 |

**Copy confirmed scope** appears only on eligible guided read-only revisions when the scope fits the 3,000-unit authorization field.

## Platforms

The [source launcher](source-quickstart.md) requires Node.js 22.13 or newer with npm and an internet connection for the first launch.

| Environment | What has been checked |
| --- | --- |
| macOS | On an existing Apple silicon Mac, a fresh profile downloaded the browser tools and started QA Hub. Headless Chromium saved and reopened a practice draft. QA Hub reopened the evidence after restart. Clean Mac installation and Intel Mac setup remain unverified. |
| Windows x64 | On Windows Server 2025, a standard user started QA Hub, checked the worker and reopened the original policy after restart. A separate headless browser test saved and retrieved a practice draft. Windows 11 desktop launch and interactive trust prompts remain unverified. Execution of model-generated scripts is disabled on Windows. |
| Linux | Use the [Docker Compose deployment](../deploy/README.md). On Ubuntu 24.04.5 ARM64, the Compose setup saved and reopened a practice draft. QA Hub reopened the evidence after restart. The Personal Edition source launcher does not run on Linux. |

The Mac and Linux exercises used scripted model replies and real browsers. The Windows check ran without a model. These platform checks used the [bundled practice site](../personal/README.md#bundled-practice-site-reference). They measure setup and browser behavior. Model quality depends on the task and provider.

## Evaluate a workflow

Choose a rule with a known exception. A companion charge, for example, is excluded from reimbursement in Harbor Fern. Both notices must still list the zero award and its reason. Decide which observations would prove that before running a case. [Compare two runs](testing-your-own-app.md#read-the-result-and-test-a-change) and see whether another tester can trace the result to the right rule and record. Our [six-task pilot](first-encounter-pilot.md) shows where unfamiliar pages and labels left checks unresolved.

For shared acceptance criteria across applications, [see quarslab QA Enterprise and try a policy change](enterprise.md#try-it-with-one-policy-change).
