# quarslab QA Personal Edition

**The claim was partly approved. Can the service desk send the decision letter?**

In Harbor Fern, a fictional insurance portal, Mara Vale files a medical claim for her child, Robin. The assessor records a decision. The letter shows the right claim number but names the policyholder, Ellis Vale, as payee. The policy schedule names **Mara**. The service desk must refer the discrepancy to Claims Operations before sending a copy.

A browser test can confirm that the letter opens. In **user acceptance testing (UAT)**, a claims specialist also checks whether it names the right recipient and explains the award.

[Try the claims walkthrough](docs/harbor-fern-claims-lab.md) · [Start from source](#start-from-source) · [Test your own app](docs/testing-your-own-app.md) · [Evaluate Enterprise](docs/enterprise.md#try-it-with-one-policy-change)

![QA Hub shows the expected payee Mara Vale, the observed payee Ellis Vale and an independent finding of Difference found for claim HF-C00001.](docs/assets/harbor-fern/run-result.png)

*In this [earlier Dune run](docs/harbor-fern-claims-lab.md#6-reopen-and-verify-the-evidence), a tester filed and decided the claim manually. QA Hub read the existing letter as the registered representative. The review found the wrong payee. The check covered the letter’s recipient only.*

[Personal Edition](docs/personal-edition.md) is an open-source tool for one tester working on one web application at a time. In QA Hub, turn business documents into a test, review it before the site is ready, authorize a browser check and reopen the evidence. Switch between separate projects under **Projects**.

For teams, [quarslab QA Enterprise](docs/enterprise.md) offers multi-step requests across applications, governed self-healing and customization. In a trial, follow one claim from intake to both notices and ask the business owner to decide what evidence would justify release.

**Source preview** · [MPL-2.0](LICENSE) · Project owner **Eurybia Technology Limited** · [Lab sources and credits](docs/harbor-fern-claims-lab.md#credits)

## Start from source

On macOS or Windows x64, install a supported [Node.js](https://nodejs.org/) LTS version (22.13 or newer) with npm. Download and extract this repository’s source ZIP or clone it. Open Terminal or PowerShell in the folder containing `personal` and run

```sh
node personal/start-source.mjs
```

The first launch needs internet access to download browser tools and Chromium. It starts a local practice site, a browser worker and QA Hub. If the browser stays closed, open the Hub address printed in the terminal. To stop, press Ctrl+C or run `node personal/start-source.mjs stop`. Use the same command, profile and ports to reopen your projects. See [setup, sign-in and backup](docs/source-quickstart.md).

Source launch has been exercised on Apple silicon and Windows Server 2025 x64. [Check the platform limits](docs/personal-edition.md#platforms) for clean Macs and Windows 11. Linux uses [Docker Compose](deploy/README.md).

**Without a model**, create a project, inspect source documents or reopen saved evidence. **For research, design, review and execution**, [connect a model](personal/README.md#model-settings) and check the destination and data before you approve a request. A local Hub can send excerpts, selected tester notes, test data and browser observations to an external model. Provider charges may apply.

## Follow one claim from policy to evidence

The [Harbor Fern walkthrough](docs/harbor-fern-claims-lab.md) uses a separate local application with synthetic accounts and documents. It needs Python 3.10 or newer and Poppler for the PDF checks. In QA Hub choose **Create a project**. The bundled practice site is a different application.

1. **Establish the rule.** Read the claims circular and the instructions for reprinting notices. Confirm the **Registered payee** row on the original HF-2048 policy schedule. The representative, insured person and policyholder have different responsibilities.
2. **Review the case.** Decide how to identify the claim, the policy and the exact field on the letter. Check the proposed steps and separate design review. A name elsewhere on the page cannot settle the question.
3. **Authorize one read.** After manual setup, verify the representative’s account and approve the exact letter. Compare the observed **Payee** with the saved expectation. Leave the result open if you cannot verify the record or field.
4. **Hand over the finding.** Restart QA Hub and reopen the source, observation and verdict. A colleague should be able to explain what needs correction and what remains untested.

There is more to accepting the workflow. The benefit guide excludes companion charges. The service desk still needs to see each zero award and its reason on both the decision letter and the remittance advice. That’s a [separate acceptance test](docs/enterprise.md#try-it-with-one-policy-change).

## Choose where to start

| Your task | First step | What to check |
| --- | --- | --- |
| Check a claim | [Prepare a fictional claim](docs/harbor-fern-claims-lab.md#2-prepare-one-decided-claim-in-harbor-fern) | Trace the payee from the original schedule to the decision letter and reopen the finding. |
| Write tests before a site exists | [Import requirements and ask a question](docs/testing-your-own-app.md#design-a-test-without-a-site) | Check citations, exceptions and the separate design review. Download the design as printable HTML or JSON. |
| Review a policy change | [Select documents from GitHub.com or GitLab.com](docs/knowledge/git-requirements.md) | Check the pinned commit and paths. Refresh manually to see changes and cases to revisit. |
| Test an existing record | [Connect an approved test site](docs/testing-your-own-app.md#connect-a-site-and-start-read-only) | Look for the right record and field in the browser evidence, including when several rows have an **Open** button. |
| Help with an unfamiliar field | [Show QA Hub the label on the page](docs/project-memory.md) | Keep the original result. Review a linked read-only case and see whether the browser used your label on the right record. |
| Practice on a new site | [Try the nursery or ceramics studio](examples/first-encounter/README.md) | Design a check from one rule file, then start a disposable site. Inspect a record or request an allocation once. |

<a name="try-the-meal-expense-exercise"></a>

For the local site that starts with QA Hub, see the [bundled practice site reference](personal/README.md#bundled-practice-site-reference).

## Practice before opening a site

From the source folder, list the [first-encounter exercises](examples/first-encounter/README.md) without starting a server.

```sh
node examples/first-encounter/run.mjs
```

Choose one goal. Use only its matching rule file and the goal to design the test. Then follow the guide to launch a fictional nursery or ceramics studio on your computer. Use synthetic data only. Each site keeps its records in memory until you stop it. You can practice manually with Node.js alone. QA Hub uses its own model and browser setup.

For a different workflow, try the [workshop lending site](examples/loans/README.md).

## When the page uses a different name

The policy says **Registered payee**. The letter says **Payee**. In an [earlier decision-letter retest](docs/harbor-fern-qa-hub-011-retest.md), the tester clarified the caption before a fresh read. In the current preview, if you know the two labels mean the same thing on this letter, open **Help QA Hub** and pair them. Leave out the answer you expect.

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
