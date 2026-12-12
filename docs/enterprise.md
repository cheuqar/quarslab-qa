# quarslab QA Enterprise

**A family asks why part of a claim was declined. Can your service desk explain every charge?**

In the fictional [Harbor Fern Claims Lab](harbor-fern-claims-lab.md), a child’s representative files a medical claim. A second insurer has already paid part of the cost. The claims assessor needs to know which charges that payment covered. The family needs to understand why one charge received no award. A service desk colleague needs to know who may receive the notices.

That is the work a claims team would bring to **user acceptance testing (UAT)**. A functional test can confirm that an upload succeeds. For acceptance, follow the document to the assessor’s record, reconcile the decision with the policy and check what the family can read.

Eurybia Technology Limited offers quarslab QA Enterprise for teams coordinating UAT across applications. Harbor Fern is a single application. Use its representative and assessor accounts for the exercise, with a service desk colleague reviewing the notices. For an Enterprise trial, agree which systems, integrations, languages and permitted actions to demonstrate in your environment.

## Try it with one policy change

From 1 July 2026, Harbor Fern requires a separate medical document from the provider at intake for a new claim with an inpatient charge. Even if the stay was in June, the date the claim was received matters. Bring the [claims circulars, benefit guide, policy schedule, field workbook and sample evidence](https://github.com/cheuqar/insurance-claims-qa-lab/blob/v0.1.0/materials/README.md) to the trial. Ask in the language your team uses.

> Follow the same claim from the applicant portal to the assessor’s queue. Check what happens when the hospital statement is missing and when the representative supplies it. Reconcile the award with the latest itemised insurer statement. Can the service desk release both notices? Show the evidence for each answer.

| Who needs to do what | What the business team should verify |
| --- | --- |
| **Registered representative** files for a child | Confirm the representative’s authority on the schedule. Try to file a new inpatient claim on 1 July with the receipt alone. Check that intake identifies the missing document. Add a matching provider statement and verify the filing. |
| **Representative and assessor** resolve a request | Have the assessor request an itemised settlement statement. Follow the representative’s reply and attachment back to the original claim. Check the filing and resubmission dates in both views. |
| **Claims assessor** determines the award | A summary can support filing. Before a decision, reconcile each charge with the latest confirmed itemised statement. The two sample statements have the same total and different allocations. Compare the award for each charge. |
| **Service desk** checks the decision letter and remittance advice | Match both notices to the same claim and registered payee. Check every award and reason. A companion charge is excluded from reimbursement and must still appear with a zero award. Refer discrepancies to Claims Operations before supplying a copy. |

**Which date governs a correction?** A claim was first filed on 30 June and corrected on 4 July. Does the new document rule apply? The [July circular](https://github.com/cheuqar/insurance-claims-qa-lab/blob/v0.1.0/materials/operations/intake-circular-2026-07.pdf) leaves that question open. Record what the system did and ask the policy owner to decide. Keep the earlier evidence when testing the clarified rule.

## What the existing evidence shows

![Harbor Fern’s decision letter for claim HF-C00001 on policy HF-2048 names Ellis Vale as the payee.](assets/harbor-fern/decision-letter.png)

*Harbor Fern’s Dune build shows the policyholder as payee. The schedule names Mara Vale. This image comes from the fictional claims site.*

In the [Personal Edition walkthrough](harbor-fern-claims-lab.md#6-reopen-and-verify-the-evidence), a tester prepared a simpler claim and recorded the decision manually. QA Hub verified the representative’s role and read that claim’s letter. A separate review found the payee discrepancy. The source documents and observation reopened after restart. That evidence covers the letter’s recipient only. The wider workflow above is a proposed Enterprise trial.

## See what self-healing changes

Move the link to the decision letter in a test build. Keep a second example in which the letter names the wrong payee. Ask your team to evaluate governed self-healing against both changes.

1. **Approve the limits.** Specify the test build, account, role, record and allowed pages. Agree which navigation changes may be repaired within that scope. Authorize any synthetic writes separately. Exclude real payments and outbound notices.
2. **Inspect the repair.** For the moved link, compare the original failure, proposed route and fresh observation. Check the same account, claim reference, policy and type of notice. Pause for review if two fields could qualify or if the route requires more access. Reconcile an uncertain write before anyone retries it.
3. **Keep the business test intact.** The wrong payee must still produce a discrepancy. A navigation repair cannot change the expected recipient. A policy change requires a new decision and a separately reviewed test.

At sign-off, ask a second reviewer to reopen the source versions, approved case, target build, role and observations for each application. Record which checks passed, differed, were blocked or lacked evidence, and which needed help. Name who can clear a critical check and who may accept a remaining release risk. An accepted risk leaves the original finding intact.

## Which edition fits?

| What you need | [Personal Edition](personal-edition.md) | Enterprise trial |
| --- | --- | --- |
| Test scope | One tester works on one web application at a time and can switch between projects. | Trace one claim across your applications, roles and environments. |
| Instructions | Ask a focused question, confirm the evidence and review the case. | Try a multi-step request with your team’s terminology and languages. |
| Recovery | Guide a fresh read by pairing a business field with a label on the page. | Demonstrate governed self-healing under agreed permissions and approvals. |
| Models and data | Choose a model connection and keep projects and evidence on your computer. | Verify approved model routes, hosting, evidence access and retention across teams. |

## Fit the workflow to your organization

- **Feature customization and integration.** Select review steps, approval rules and reports. Demonstrate the proposed connections to requirements, test management and issue tracking by tracing a discrepancy back to an approved case.
- **Model choice and infrastructure.** Specify where to host QA Hub, browser workers and evidence. Verify sign-in and model connectivity. Simulate an unavailable endpoint and check that work pauses without sending data to an unapproved service.
- **Data governance.** Use synthetic records to check what a model receives, who can reopen or export evidence and how long the team retains each type of record.

[Request an Enterprise trial from Eurybia Technology Limited](https://github.com/cheuqar/quarslab-qa/issues/new?title=Enterprise%20trial%20inquiry). **GitHub issues are public.** Ask only for a private follow-up. Leave out contact details, organization names, internal URLs, documents, screenshots, credentials and test data.

[Start with Personal Edition](../README.md#start-from-source) · [Harbor Fern sources and credits](harbor-fern-claims-lab.md#credits)
