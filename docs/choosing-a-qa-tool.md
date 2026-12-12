# Choosing a QA tool

A medical claim is partly approved. The decision letter opens, shows the right claim number and names the policyholder. **Can the service desk send it?** In the fictional [Harbor Fern walkthrough](harbor-fern-claims-lab.md), the policy names someone else as the registered payee.

Choose a tool for the decision you need to make. A release engineer may want a repeatable check that the right letter opens after every change. A claims specialist doing **user acceptance testing (UAT)** needs to verify who can act, who should receive the letter and which source governs an exception. A QA lead may need both kinds of evidence and a record of who accepted the remaining risk.

This guide reflects public documentation reviewed in December 2026. Use it to shortlist tools and try one of your own test cases before choosing.

## When quarslab QA fits

Try [quarslab QA Personal Edition](personal-edition.md) to evaluate one web application at a time. Start with a business document and prepare a check another tester can verify without writing a test script. In the local browser-based QA Hub, you check the source behind an expected result, review the case and authorize the browser run. Separate design and result reviews help you check the evidence. You can reopen the saved sources, observations and verdict after restarting QA Hub.

In an [earlier Personal Edition check](harbor-fern-claims-lab.md#6-reopen-and-verify-the-evidence), a tester filed the synthetic claim, recorded the decision manually and confirmed the registered payee on the original schedule. QA Hub read the existing letter as the representative and captured the claim reference, policy number and payee. A reviewer could reopen the evidence after restart. This result covers one read-only check.

The source preview needs Node.js and a first-run Chromium download. The Windows x64 source launcher was exercised on Windows Server 2025, and Windows 11 desktop launch still needs testing. Live OpenCode Go use was exercised through a signed-in OpenCode CLI. Live use of a Personal API key entered in QA Hub still needs verification. With an external model, approved inputs go to that service. [Start from source](../README.md#start-from-source) · [Model setup](../personal/README.md#model-settings)

For a team testing across applications, [evaluate quarslab QA Enterprise](enterprise.md#try-it-with-one-policy-change). Ask the team to follow a correction from intake to the assessor’s queue, then check the decision letter and remittance advice against the same claim. Try a moved link and a wrong payee separately. The proposed trial tests whether a permitted navigation repair still exposes the business error.

## Enterprise platforms

| Product | Start here if you need… | Check in a trial |
| --- | --- | --- |
| **Tricentis Tosca** | Model-based automation across enterprise applications, with formal approval before case execution. | Ask which Tosca edition covers your applications, approvals and agentic browser authoring. [Pre-execution approval](https://docs.tricentis.com/tosca-2026.1/en-us/content/tosca_commander/pre_execution_approval.htm) · [Agentic test generation](https://docs.tricentis.com/tosca-2026.1/en-us/content/agentic_ai/generate_testcase.htm) |
| **BrowserStack Test Management + Low Code Automation** | A shared library of cases generated from requirements, human review and low-code cross-browser execution. | Test both products together. Check what comes back to the case record after a run. [Generate cases](https://www.browserstack.com/docs/test-management/browserstack-ai/ai-generated-test-cases/from-different-inputs) · [Case review](https://www.browserstack.com/docs/test-management/test-cases/review-and-approve-test-cases) · [Connect automation](https://www.browserstack.com/docs/low-code-automation/advanced-use-cases/test-management-integration/tcm) |
| **mabl** | Browser regression tests that testers can draft from a prompt and requirements files, refine and schedule. | Try a real requirement PDF and see how easily you can revise the assertions when the rule changes. [Agentic authoring](https://docs.mabl.com/create-tests/browser-tests/agentic-test-authoring-for-web-apps/) · [Test execution](https://docs.mabl.com/run-tests/test-execution/test-execution-overview/) |
| **Huawei Cloud CodeArts TestPlan** | Test plans, cases, execution history and reporting in a team that already uses CodeArts. Its CodeArts agent integration can create and update test assets. | Confirm your edition and region, plus which execution environment your suite requires. [Service overview](https://support.huaweicloud.com/intl/en-us/productdesc-testman/devcloud_pdtd_50001.html) · [Agent integration (Chinese)](https://support.huaweicloud.com/usermanual-testman/cloudtest_hlp_4004.html) |
| **Tencent TAPD Enterprise** | Requirements, cases, recorded execution, defects and test reports in an existing TAPD workflow. | If you want AI-generated cases or browser automation, ask to see the full workflow for your edition. [Test plans (Chinese)](https://cloud.tencent.com/document/product/624/44299) · [AI test management (Chinese)](https://www.tapd.cn/official/article_detail/1139987004001001142) |

## Open-source and self-hosted projects

| Project | Where it fits | What your team supplies |
| --- | --- | --- |
| **Microsoft Playwright Test with Test Agents** | Version-controlled browser assertions, repeatable CI runs and traces. The agents help plan, generate and repair tests. | Maintain the test suite and decide how each assertion links to its business rule. [Test Agents](https://playwright.dev/docs/test-agents) · [Trace Viewer](https://playwright.dev/docs/trace-viewer) |
| **MeterSphere Community Edition** | A self-hosted case library, case review and API regression for a team. | Plan a separate browser runner if needed. Check the v3 release and license terms for your intended deployment. [Project](https://github.com/metersphere/metersphere) · [v3.6.10 LTS license](https://github.com/metersphere/metersphere/blob/v3.6.10-lts/LICENSE) |
| **ByteDance Web Infra’s Midscene.js** | Visual browser or device automation with natural-language actions and assertions and an interactive HTML report. | Supply the model and the expected behavior, and decide how reviewers will check the results against the original rule. [Project and reporting examples](https://github.com/web-infra-dev/midscene/blob/v1.19.2/README.md) |

## QA skills for Claude Code and Codex

These installable skills suit teams that already work through a coding agent. Specify the approved test role, expected behavior and limits on site actions. Agree on what evidence the skill should leave for the next tester.

| Skill | Where it fits |
| --- | --- |
| **gstack `qa-only`** | Exploratory browser QA that reports problems and evidence while leaving application fixes to the team. gstack documents installation for Claude Code and Codex CLI. [Skill](https://github.com/garrytan/gstack/blob/b3ef8e5a9875e603442ef995551128d99863f520/qa-only/SKILL.md) · [Supported hosts](https://github.com/garrytan/gstack/blob/b3ef8e5a9875e603442ef995551128d99863f520/docs/hosts.md) |
| **Anthropic `webapp-testing`** | Testing a local web app in Claude Code with Python Playwright scripts, screenshots and browser logs. [Skill](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/webapp-testing/SKILL.md) |
| **OpenAI `playwright` and Microsoft `playwright-cli`** | Driving a browser and capturing screenshots and traces. The OpenAI skill gives Codex a workflow around Microsoft's CLI. Microsoft also ships a skill for Claude Code and an `.agents/skills` install path. [OpenAI skill](https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.curated/playwright/SKILL.md) · [Microsoft skill installation](https://github.com/microsoft/playwright-cli#installing-skills) |
| **wshobson/agents `e2e-testing-patterns`** | Authoring maintainable Playwright or Cypress tests from a coding agent. The project supplies plugins for Claude Code and Codex. [Skill](https://github.com/wshobson/agents/blob/31c8c6b062bfdd68486c5af0792d050ea0157213/plugins/developer-essentials/skills/e2e-testing-patterns/SKILL.md) · [Plugin setup](https://github.com/wshobson/agents/blob/31c8c6b062bfdd68486c5af0792d050ea0157213/README.md#quick-start) |

## Try one case before choosing

Pick a rule with a clear expected result and test it on a site you are authorized to use. Record the rule version, role, record and expected result before the run. Ask a colleague to reopen the result and identify the source, the correct record, what the browser observed and whether that evidence supports the verdict. Also check who can maintain the workflow once the rule changes and where documents and screenshots go when you use AI.

The [Harbor Fern decision-letter benchmark](harbor-fern-qa-only-benchmark.md) gives you a case to replay. It includes a comparison of QA Hub and gstack `qa-only`, plus the test setup and evidence behind each result.
