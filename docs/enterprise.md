# quarslab QA Enterprise

**One policy changes. Which applications still apply the old rule?**

Eurybia Technology Limited offers quarslab QA Enterprise for teams testing across an organization’s portfolio of applications. QA leads can see which systems were checked, where results differ and what remains unresolved. Testers can trace each finding back to the rule, the record and the evidence.

## Which edition fits?

| What you need | [Personal Edition](personal-edition.md) | Enterprise |
| --- | --- | --- |
| Test scope | One tester works on one application at a time and can switch between separate projects. | Teams coordinate a business workflow across several systems under test. |
| Instructions | Ask a focused question, clarify the scope and review a case or three threshold cases. | Describe a multi-step goal in your team’s own terminology and languages. |
| Recovery | Guide a fresh read by pairing a business field with a label on the page. | Governed self-healing can repair a changed route within agreed limits. |
| Models and data | Choose a model connection and keep projects and evidence on your computer. | Set approved model routes, hosting, evidence access and retention across teams. |

## Try it with one policy change

Try this request in the languages your team uses.

> Compare the new meal policy with the previous version. Test the employee portal and the finance app just below, at and above HK$300. Reopen saved drafts and show where the two apps disagree.

**Your QA team defines acceptance.** Suppose the new rule requires an explanation only for amounts *over* HK$300. Agree on the examples, evidence and permitted actions before running the tests.

| Check | What counts as evidence |
| --- | --- |
| HK$299.99 and HK$300.00 with no explanation | Each app accepts the draft. Reopen it by its issued ID and verify the amount and blank explanation. |
| HK$300.01 with no explanation | Each app shows the required validation. Proving that nothing was saved needs a separate check of stored records. |
| One app rejects exactly HK$300.00 | Report the discrepancy with the policy version, build, role, inputs and observation. A reviewer can follow the evidence to the verdict. |

Set the environment, accounts and records in scope for each system. Approve reads separately from writes. For this trial, allow new synthetic drafts only and exclude submission and payment. If a save times out, reconcile the original attempt before allowing another write.

Name the QA lead who can clear a high-risk check after reviewing fresh evidence. If a check remains unresolved, record who can accept the release risk and why. Keep the test result open even if the release proceeds.

## See what self-healing changes

Move a button in one test build and introduce a genuine rule violation in the other. Governed self-healing can repair the navigation and rerun the affected check within its approved scope. Inspect the original failure, the repair and fresh evidence side by side.

The expected outcome stays fixed. An ambiguous field, a new permission or a changed business rule needs review. The trial should recover from the moved button and still flag the rule violation.

## Fit the workflow to your organization

- **Feature customization and integration.** Adapt review steps, approval rules and reports. Connect requirements, test management and issue tracking. Try tracing a defect back to its approved case.
- **Model choice and infrastructure.** Choose where to host QA Hub, browser workers and evidence. Verify application sign-in and model connectivity. Simulate an unavailable model endpoint in an isolated trial and check that work pauses without sending data to an unapproved service.
- **Data governance.** Specify what can reach the model, who can reopen or export evidence and how long each type of record is retained. Check those decisions with synthetic data.

For example, a team might keep sensitive claims on an approved internal language model and send only synthetic cases to an approved managed service. To assess each model, use a synthetic claim with a known calculation error and another with two possible payees. Check that it cites the rule and flags the error in the first case, then asks for clarification before choosing a payee in the second.

[Request an Enterprise trial from Eurybia Technology Limited](https://github.com/cheuqar/quarslab-qa/issues/new?title=Enterprise%20trial%20inquiry). **GitHub issues are public.** Ask only for a private follow-up. Leave out contact details, organization names, internal URLs, documents, screenshots, credentials and test data.

For an individual evaluation, [start with the open-source Personal Edition](../README.md#start-from-source).
