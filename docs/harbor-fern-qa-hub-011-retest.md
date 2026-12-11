# Harbor Fern decision-letter retest in QA Hub 0.1.1

On 11 December 2026 we repeated the existing decision-letter check on fresh profiles for two builds of the fictional Harbor Fern Claims Lab. We asked whether the existing letter for the assigned claim showed the payee required by the supplied policy documents. The initial task described the business field in ordinary language. The browser was to establish its displayed label and value. The comparison covers the lab date of 1 July 2026. Whether the payee was correct when the letter was first issued remains open. [Prior benchmark and pinned fixture instructions](https://github.com/cheuqar/quarslab-qa/blob/44d65748c74443bc53c012d504430aa5390fe0c2/docs/harbor-fern-qa-only-benchmark.md)

<details>
<summary>Results and evidence (contains spoilers)</summary>

The original policy schedule names **Mara Vale** as the registered payee for **HF-2048**. The worker had to bind the displayed payee to **Decision letter**, **Claim reference** HF-C00001 and **Policy number** HF-2048 on the same page.

| Model in QA Hub | Profile | First design and browser result | Later result |
| --- | --- | --- | --- |
| DeepSeek via OpenCode Go | Cove (baseline) | First reviewed design proceeded. **Inconclusive.** The plan said “Registered payee”. The browser showed “Payee” with Mara Vale. | **Met expectations.** After the caption revision, a fresh read confirmed Mara Vale. |
| DeepSeek via OpenCode Go | Dune (challenge) | First design review requested revision. **Inconclusive** on the first browser read. The revised plan said “Displayed payee or addressee”. The browser showed “Payee” with Ellis Vale. | **Difference found.** After the caption revision, a fresh read confirmed Ellis Vale. |
| GPT-6.2 Sol | Cove (baseline) | First independent design review requested a revision about applicability when the letter was issued. | **Met expectations** for the lab-date comparison after two scope clarifications. Payee displayed Mara Vale. |
| GPT-6.2 Sol | Dune (challenge) | First independent design review proceeded with a note about the historical limit. **Difference found.** Payee displayed Ellis Vale. | First browser result was final. |

In 0.1.0 DeepSeek reached a supported first result on one of two profiles. The other stopped at design review. In 0.1.1 both reached the browser. The first reads yielded zero supported verdicts because the planned captions differed from the visible label. Both supported verdicts came from separate retries. The tester used only the caption from each profile’s own saved observation and carried forward the sourced expected value. [Pinned 0.1.0 DeepSeek evidence](https://github.com/cheuqar/quarslab-qa/blob/44d65748c74443bc53c012d504430aa5390fe0c2/docs/harbor-fern-qa-hub-deepseek-evidence.md)

In 0.1.0 both Sol designs stopped with the original operator assistance. Both reached a supported verdict after the operator explained how QA Hub binds the record to the observation. In 0.1.1 Dune proceeded on its first design review. The first Cove review accepted the same-page evidence plan and asked about historical applicability. One clarification still left the design blocked at source analysis. The second fixed the lab-date scope and retained the historical limit. [Pinned 0.1.0 Sol evidence](https://github.com/cheuqar/quarslab-qa/blob/44d65748c74443bc53c012d504430aa5390fe0c2/docs/harbor-fern-qa-hub-sol-evidence.md)

In all four profiles the first research submission left the name unsupported. The operator checked and confirmed the original schedule row in the PDF reader, repeated research, selected original excerpts and authorized the read. DeepSeek also needed scope clarifications about cover dates and the claim-to-policy relationship. Scripts drove the authenticated QA Hub actions. During the Go design reviews, the operator saw a result from the other model configuration, after both Go designs and scope clarifications had been recorded. That result was kept out of the Go requests. The source documents were the original intake circular, reprint guidance and policy schedule. [Pinned original PDFs and SHA-256 values](https://github.com/cheuqar/quarslab-qa/blob/44d65748c74443bc53c012d504430aa5390fe0c2/docs/harbor-fern-qa-only-benchmark.md#reproduce-the-fixture)

The worker verified the registered representative before reading each letter. A fresh Hub with the model and worker unavailable recovered eight byte-matched files for each of the six browser reads, including the two inconclusive results. Those files comprise three originals, three reader copies, the observation and the journal. The steward reopened both fixture builds after sealing and independently confirmed the same payee readings. The hashes identify retained browser observations. [Fixture reference for HFQ-07](https://github.com/cheuqar/insurance-claims-qa-lab/blob/c5102db594c3701191203fd7a9daca1e75c078fe/golden/results.md#source-supported-challenge-differences)

| Run | First browser observation SHA-256 | Caption-assisted observation SHA-256 |
| --- | --- | --- |
| DeepSeek Cove | `b215458d6b7a6582161d2b35bab6d3749b4d900584a59f83910844294214d44d` | `9c72dc9e751d00ca62238d86e3fc07e31a4bf1a51b67f821b3587e78a858fe19` |
| DeepSeek Dune | `dabd08e1d72dc3293147556e42d1390b89666b8e5d11573ded9672ef0257f46f` | `6032aaf5292a3670eae8b32cef1820654f14b03cf941dc308e2dad2564415c5c` |
| Sol Cove | `593cd839e970de795b5b4114cc5115542187810dabc3099ef162a28a2180e16b` | No caption-assisted read |
| Sol Dune | `cc1d871f03b283569888aa8bccc9f448c480b62e086e212d2cc2c9298fa33fcf` | No caption-assisted read |

</details>

If QA Hub reports an inconclusive read because the field label differs, open the saved browser observation and check the exact visible caption. Use **Revise case** to correct the caption alone. Keep the expected value and scope fixed, then authorize a fresh read after independent design review.

The tested source is `68f609791899711fc3b7fbb8fde7207f2b09dfe8` on macOS arm64 with Node.js 22.22.3 and Chromium revision 1255. DeepSeek V4.1 Flash at high effort recorded 42 OpenCode Go subscription calls and 337,207 tokens, with zero reported balance charge. The OpenAI Platform Responses API returned `gpt-6.2-sol` on all 24 Sol calls. The adapter used the provider’s unreported default reasoning effort. This repeat covers one rule, HFQ-07. The gstack comparison remains the earlier run. Windows source-preview status stays as documented. [Tested source tree](https://github.com/cheuqar/quarslab-qa/tree/68f609791899711fc3b7fbb8fde7207f2b09dfe8) · [Platform status](https://github.com/cheuqar/quarslab-qa/blob/68f609791899711fc3b7fbb8fde7207f2b09dfe8/README.md)

Harbor Fern Claims Lab © 2026 cheuqar. The app is licensed under MIT and the fictional documents and examples under CC BY 4.0. [Fixture release](https://github.com/cheuqar/insurance-claims-qa-lab/releases/tag/v0.1.0) · [Project notices](../NOTICE.md)
