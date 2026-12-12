# quarslab QA Personal Edition

**Turn a business rule into a browser test you can check later.**

A meal policy says “over HK$300.” The form rejects exactly HK$300. Is the form wrong? QA Hub keeps the rule, the test you approved, what the browser saw and the review in one place. You can design the check before the site is ready.

[Personal Edition](docs/personal-edition.md) is an open-source tool for **one tester evaluating one web application at a time**. Try it with a sample policy, then use it for your own regression checks. Use **Projects** to switch between your practice work and your applications.

**Testing across a portfolio of applications?** Eurybia Technology Limited offers [quarslab QA Enterprise](docs/enterprise.md) with multi-step requests, governed self-healing and feature customization. [See how to evaluate it in a trial](docs/enterprise.md#try-it-with-one-policy-change).

**Source preview** · [First-encounter pilot](docs/first-encounter-pilot.md) · [Test your own app](docs/testing-your-own-app.md) · [Import from GitHub or GitLab](docs/knowledge/git-requirements.md) · [MPL-2.0](LICENSE) · Project owner **Eurybia Technology Limited**

## Start from source

On macOS or Windows x64, install a supported [Node.js](https://nodejs.org/) LTS version (22.13 or newer) with npm. Download and extract this repository’s source ZIP or clone it. Open Terminal or PowerShell in the folder containing `personal` and run

```sh
node personal/start-source.mjs
```

The first launch needs internet access to download browser tools and Chromium. It starts a local practice site, a browser worker and QA Hub. If the browser stays closed, open the Hub address printed in the terminal. To stop, press Ctrl+C or run `node personal/start-source.mjs stop`. Use the same command, profile and ports to reopen your projects. See [setup, sign-in and backup](docs/source-quickstart.md).

Source launch has been exercised on Apple silicon and Windows Server 2025 x64. [Check the platform limits](docs/personal-edition.md#platforms) for clean Macs and Windows 11. Linux uses [Docker Compose](deploy/README.md).

**Without a model**, create a project, inspect source documents or reopen saved evidence. **For research, design, review and execution**, [connect a model](personal/README.md#model-settings) and check the destination and data before you approve a request. A local Hub can send excerpts, selected tester notes, test data and browser observations to an external model. Provider charges may apply.

<details>
<summary>See an actual QA Hub result</summary>

In this earlier Personal Edition example from 11 December 2026, the fictional Harbor Fern policy named Mara Vale as the payee. The decision letter named Ellis Vale. [Follow the evidence from the policy to the letter](docs/harbor-fern-claims-lab.md#6-reopen-and-verify-the-evidence).

![QA Hub shows Mara Vale as the expected payee, Ellis Vale in the letter and an independent verdict of Difference found.](docs/assets/harbor-fern/run-result.png)

</details>

## Choose where to start

| Your task | First step | What to check |
| --- | --- | --- |
| Try a complete example | [Create a practice project](#try-the-meal-expense-exercise) | Compare three amounts, then reopen a saved draft by its issued ID. |
| Write tests before a site exists | [Import requirements and ask a question](docs/testing-your-own-app.md#design-a-test-without-a-site) | Check citations, exceptions and the separate design review. Download the design as printable HTML or JSON. |
| Review a policy change | [Select documents from GitHub.com or GitLab.com](docs/knowledge/git-requirements.md) | Check the pinned commit and paths. Refresh manually to see changes and cases to revisit. |
| Test an existing record | [Connect an approved test site](docs/testing-your-own-app.md#connect-a-site-and-start-read-only) | Look for the right record and field in the browser evidence, including when several rows have an **Open** button. |
| Help with an unfamiliar field | [Show QA Hub the label on the page](docs/project-memory.md) | Keep the original result. Review a linked read-only case and see whether the browser used your label on the right record. |
| Practice on a new site | [Try the nursery or ceramics studio](examples/first-encounter/README.md) | Design a check from one rule file, then start a disposable site. Inspect a record or request an allocation once. |

## Try the meal expense exercise

1. In **Try the meal expense exercise**, review the allowed actions and choose **Create practice project**. Open the [expense draft policy](examples/expenses/knowledge/expense-policy.md). Use a new practice project to pick up the current policy and site permissions.
2. In **Start new research**, choose **Use the practice question**. Check the model destination, approve sending the synthetic question and sources, and open the cited rule. If QA Hub asks for details, answer in the run.
3. For a first save, use **One case** for a Meal expense of HK$299.99 with a blank explanation. In **Scope to verify**, give **Expense reference** a short description with spaces, such as “Team meal near the office”. Select the applicable excerpts and choose **Confirm and generate cases**. Review the proposed data, steps, expected results and independent design review. To explore the boundary, start another research run and choose **Three threshold cases (below, at and above)**.
4. When the case is **Ready to run**, check the start page, permitted actions and data. For the save exercise, allow one new synthetic draft and the same-record lookup. Choose **Authorize and run**. Check that the browser leaves the confirmation, uses **Find a draft** with the issued **Draft ID**, then reopens that draft. A reference that looks like another ID can stop the automatic lookup. If the draft does not reopen, keep any issued **Draft ID** and check **Saved drafts** before considering another save.
5. Open the observations for each check. Compare them with the original expectation. Save the run link, stop and restart QA Hub, then reopen the run through the project or saved link.

<details>
<summary>Check your practice results</summary>

| Meal with a blank explanation | What the policy says | What to look for |
| --- | --- | --- |
| HK$299.99 | A blank explanation is allowed. | Check the same draft ID and saved fields after reopening. |
| HK$300.00 | A blank explanation is still allowed. | The practice site deliberately rejects it. Finding this difference is a useful QA result. |
| HK$300.01 | An explanation is required. | A visible rejection matches the rule. A message alone cannot establish whether the server stored a record. |

</details>

## Practice before opening a site

From the source folder, list the [first-encounter exercises](examples/first-encounter/README.md) without starting a server.

```sh
node examples/first-encounter/run.mjs
```

Choose one goal. Use only its matching rule file and the goal to design the test. Then follow the guide to launch a fictional nursery or ceramics studio on your computer. Use synthetic data only. Each site keeps its records in memory until you stop it. You can practice manually with Node.js alone. QA Hub uses its own model and browser setup.

For a different workflow, try the [workshop lending site](examples/loans/README.md) or [read a fictional decision letter](docs/harbor-fern-claims-lab.md). The [earlier decision-letter retest](docs/harbor-fern-qa-hub-011-retest.md) documents the behavior of version 0.1.1.

## When the page uses a different name

The policy says **Registered payee**. The letter says **Payment recipient**. If you know the two mean the same thing on this letter, open **Help QA Hub** and pair the field names. Leave out the answer you expect.

Choose **Use once** or **Remember for this project**. Saving a note keeps it local. Select it for a linked review, then authorize a fresh read. Under **What shaped this result?**, check which field the browser actually read. A note sent to a model may go unused.

You can [reuse, correct or withdraw a note](docs/project-memory.md#use-a-note-again). Earlier results keep their evidence. A new case needs its own selection and permission.

[See where a saved label helped and where it didn’t](docs/assisted-recovery.md). An earlier case reached a verdict in round two. A fresh project stayed inconclusive after three rounds. A separate check after a restart caught the wrong treatment on another record.

## What the preview covers

- **Sources.** Use UTF-8 text, Markdown, CSV, DOCX and XLSX. Text PDFs need [additional tools](docs/knowledge/native-source-reading.md). You can also connect an [existing WeKnora service](personal/README.md#optional-weknora-connection). Public imports from both hosted Git services have been exercised. Private grants have been tested with simulated services.
- **Browser.** Give the worker approved pages and actions. It can use visible headings, labeled fields, rows and supported controls. A missing record ID or competing field labels can leave a check unresolved. Signed-in pages run with JavaScript disabled. See [site requirements and limits](docs/testing-your-own-app.md#where-the-browser-can-help).
- **Models.** OpenCode Go has been exercised with a [signed-in CLI](docs/source-quickstart.md#use-an-existing-opencode-go-cli-session). Live dispatch with a Personal API key entered in the Hub still needs verification. Ollama and vLLM connections are experimental.

In our [first-encounter pilot on two fictional sites](docs/first-encounter-pilot.md), the last build tested without assistance produced a correct, verifiable verdict on **1/6 tasks**. It caught the planted defect. Two independent AI reviewers flagged unsupported statements in the same **2/6 tasks**. The pilot predates project memory. Its six development tasks cannot predict performance on your site.

## Documentation

[Site setup](personal/README.md#test-your-own-site) · [Reruns and reports](personal/README.md#rerun-cases-and-share-a-report) · [Choosing a QA tool](docs/choosing-a-qa-tool.md) · [Terminology](CONTEXT.md) · [Archive builds](personal/README.md#build-a-private-preview) · [Architecture decisions](docs/adr/README.md) · [Engineering lessons](docs/lessons.md) · [Contributing](CONTRIBUTING.md) · [Notices](NOTICE.md)
