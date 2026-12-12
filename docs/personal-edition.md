# What can I do with Personal Edition?

Personal Edition is designed for **one tester and one system under test (SUT)**. Start with your app's requirements before the site is ready. As the app changes, test new builds, update the rules and [compare reruns](testing-your-own-app.md#read-the-result-and-test-a-change).

## Current source preview

Under **Projects**, choose **Create a project** for [your app](testing-your-own-app.md) or **Create practice project** for the [meal exercise](../README.md#try-the-meal-expense-exercise). Import documents, inspect originals and reopen evidence without a model.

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

## Planned changes

In the [next version](adr/043-personal-workspace.md), choose your app at setup and return to one workspace. There will be no project management, project switcher or way to onboard a second SUT.

We plan a **fully form-driven workflow** from defining a test to reviewing results without chat. Today, a new design still starts with a research question. Research, case generation, independent review and execution use a [configured model](../personal/README.md#model-settings). Forms may still call a model.

## Platforms

Verification for the next source tag prioritizes the existing Apple silicon Mac, Linux and Windows Server.

- The current Personal Edition command `node personal/start-source.mjs` does not support Linux. Linux has a [separate Docker Compose deployment](../deploy/README.md).
- Earlier Windows Server 2025 x64 checks covered source launch, a headless browser and reopening saved evidence. Execution of model-generated scripts is disabled on Windows.

Clean Mac installation, Intel Mac setup and the Windows 11 desktop experience, including interactive trust prompts, still need verification.

## Advanced features for teams

[Contact Eurybia Technology Limited to discuss an Enterprise trial](https://github.com/cheuqar/quarslab-qa/issues/new?title=Enterprise%20trial%20inquiry). **GitHub issues are public.** Request a private follow-up without posting personal details, internal or customer data, credentials or other secrets.
