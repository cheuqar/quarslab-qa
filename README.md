# quarslab QA Personal Edition

Use QA Hub in your browser to turn business rules into test cases, review the cases and run them against a site you are authorized to test. Each run keeps the source versions, expected results, observed evidence and review together so you can check the result later.

**Public source preview** · Project owner **Eurybia Technology Limited** · [MPL-2.0](LICENSE)

[Choosing a QA tool](docs/choosing-a-qa-tool.md) compares Personal Edition with enterprise platforms, self-hosted projects and coding-agent QA skills.

## Start from source

Install a supported [Node.js](https://nodejs.org/) LTS release (22.13 or newer) with npm. Download and extract the source ZIP from GitHub, or clone the repository with Git. Open Terminal on macOS or Windows PowerShell in the source folder and run

```sh
node personal/start-source.mjs
```

The first launch downloads pinned browser tools and Chromium, opens QA Hub in your browser and starts the local practice site. Stop it with Ctrl+C in the terminal or run `node personal/start-source.mjs stop` from the same source folder. See the [source guide](docs/source-quickstart.md) for Windows setup, data folders and manual startup. You can also [build the personal package on a Mac](personal/README.md#build-a-private-preview). Operators can use the [Linux Compose recipe](deploy/README.md).

Mac and Windows are the personal edition's target platforms. The native launcher has been exercised on Apple silicon. The Windows x64 source launcher has been tested on Windows Server 2025 with a standard user account and automated Chromium. Windows 11 desktop launch and the Intel Mac installer still need native testing. This release publishes source, with browser and runtime dependencies obtained from their upstream distributions.

## Try the meal expense exercise

1. With the practice site running, open **Try the meal expense exercise** in QA Hub, review the allowed actions and choose **Create practice project**. Open the [expense draft policy](examples/expenses/knowledge/expense-policy.md) and find the rule for a Meal expense at HK$300.00 and HK$300.01. If you used an earlier preview, create a fresh practice project to pick up the current site permissions and policy.
2. Open **Start new research** and choose **Use the practice question**. Connect a model in **Model settings**, review the destination and approve sending the synthetic question and sources. Open the citations to verify the rule. If QA Hub asks for missing details, answer in the run. It checks the answer against the original sources and keeps earlier findings that still apply.
3. Confirm a scope that covers one boundary, such as saving a Meal expense at HK$299.99 with a blank business explanation. Select the applicable sources and choose **Confirm and generate cases**. Review the steps, expected results and independent design review. If case design needs your answer, save it to generate a linked version under the same scope.
4. When the case is **Ready to run**, review the site, data and actions in **Authorize and run**. Approve saving one new synthetic draft. After a successful save, the browser agent leaves the confirmation page and uses **Find a draft**, the issued **Draft ID** and **Find draft** to verify the same record and its saved fields. If the site differs from the rule, review the observed mismatch. If the save outcome is unknown, check the site before starting another run.
5. Open the run results and check the expectation, observations and original evidence. Save the run link. Stop and restart QA Hub with the same data directory and URL, sign in, then reopen the run from your project or saved link.

<details>
<summary>Check your practice results</summary>

- **HK$299.99.** The policy permits a blank explanation. The practice site can save the draft and reopen it by its issued ID. Check identity and saved values in the evidence before accepting the result.
- **HK$300.00.** The policy also permits a blank explanation at the boundary. The practice site rejects this submission, which is the exercise's intentional discrepancy. Finding the mismatch completes that QA check. A rejection message shows what the site displayed. A saved-record claim needs separate evidence.
- **HK$300.01.** The policy requires an explanation. A visible rejection on a blank explanation matches the expected form behavior.

</details>

For a second exercise, [test a Harbor Fern decision letter](docs/harbor-fern-claims-lab.md). The walkthrough starts with a fresh fictional claim and follows a cited policy rule through independent review and browser evidence. After practice, [set up a separate project](personal/README.md#try-your-first-case-and-switch-to-your-own-site) with your own approved test site and source documents. When a rule changes, [rerun selected cases, compare results and preview a report](personal/README.md#rerun-cases-and-share-a-report).

See the [QA Hub 0.1.1 decision-letter retest](docs/harbor-fern-qa-hub-011-retest.md) for results and evidence from both fixture profiles.

## Models and source documents

You can prepare a project, import documents and reopen saved evidence before connecting a model. Research, design, independent review and browser-agent runs require a working connection and consent for the data sent. Live OpenCode Go use has been exercised through a previously signed-in OpenCode CLI. Live dispatch from an ordinary Personal API key entered in QA Hub is pending. Ollama and vLLM connections are experimental. See [model setup and retries](personal/README.md#model-settings).

QA Hub can read UTF-8 text, CSV, Word and Excel. PDF reading needs additional tools. For larger collections, you can connect an existing WeKnora service. See the [source reading guide](docs/knowledge/native-source-reading.md) and [WeKnora setup](personal/README.md#optional-weknora-connection).

## Documentation

[Test site setup and tester guide](personal/README.md) · [Contributor and release guide](CONTRIBUTING.md) · [QA terminology](CONTEXT.md) · [Architecture decisions](docs/adr/README.md) · [Third-party notices](NOTICE.md)
