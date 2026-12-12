# Can a tester rescue a check by naming one field?

**12 December 2026 · A read-only study on a fictional plant register**

QA Hub found the right plant. It saw “mineral oil” under **Care prescribed**. The [plant health circular](../examples/first-encounter/facts/rules-r.txt) called the field **Assigned intervention**. Could the tester confirm what the label meant and let QA Hub check the value itself?

**The earlier case reached a supported Pass in round two. The fresh project was still inconclusive after round three.** One of the two paths through the same published task finished within three rounds (1/2). In a separate check, the saved label helped identify the wrong treatment on another record after a restart.

| Starting point | Round 1 | Round 2 | Round 3 |
| --- | --- | --- | --- |
| Continue the [earlier H5 case](first-encounter-pilot.md#what-a-tester-received) on a newer build | Inconclusive | **Pass** with a project note | Already complete |
| Start H5 again in a fresh project | Inconclusive | Review requested a change before a visit | Inconclusive |

Each round includes a new case version, even if review stops it before a browser opens. Three rounds was our study window. The original pilot result stays inconclusive.

## The label that worked

The operator opened **Help QA Hub**, paired the two field names and chose **Remember for this project**. QA Hub saved one sentence.

> The page calls “Assigned intervention” “Care prescribed”.

Saving the note made no model request or site visit. The operator selected the note for independent review of the same business test and then authorized a fresh read. The source, specimen, steps and expected result stayed fixed.

The register identified **GL-481** as having silver scale and no quarantine. The circular required mineral oil. The reviewer linked the new observation to that specimen and recorded the exact label and note version used. The displayed value matched.

![QA Hub shows the earlier inconclusive check, the linked Pass and the observed mineral oil for GL-481 under Care prescribed.](assets/assisted-recovery/h5-label-match.png)

We used a verified copy of the earlier project. The build changed from `165ac5e` to the project-memory code in `6d26973`. We also reconnected the practice site at a new address and renewed its read permission. The evidence shows where the note was used. It cannot tell us what the newer build would have done without it.

## The run that stayed open

In the fresh project, both visits found GL-481 and the same displayed value. Neither visit established the label’s meaning.

1. **First read.** The check ended with insufficient evidence. The operator selected the same label pair and kept the default **Use once**.
2. **Design review.** The reviewer received the note but questioned a step that required the page to display condition and quarantine. The register already supplied both. Review stopped before a browser opened, using up the one-run note.
3. **Clarification.** The operator wrote, “The register already tells us the specimen’s condition and quarantine status. The page only needs to identify GL-481 and show its assigned intervention.” The answer form offered no way to select a note. QA Hub generated a new design with the same policy expectation in different words. It opened the right record again without the label pair and withheld judgment.

## What happened after the answer form changed?

We made one [change to note selection](project-memory.md#answer-a-design-review-question) in `4bf326a` and tested it separately on a copy of the closed project. The operator returned to the **second-round review**, reconnected the site and checked the old note against the new read permission. The operator saved the same label pair for the project as version 2, selected it explicitly and submitted the same clarification. There was no need to retype the label.

QA Hub created a separate case alongside round three. After a new design review and a separately authorized read, the result was **Pass**. The reviewer linked version 2 to a fresh observation of GL-481 and read “mineral oil” under “Care prescribed”.

This follow-up had **1/1 supported verdict** and **0/1 assignments flagged for unsupported statements**. It took 248 seconds, eight model calls and 40,948 tokens, with USD 0 in extra balance charges. The build, site permission, note version and wording of the question sent for design all changed. We cannot isolate the effect of the checkbox. **The original third round stays inconclusive.**

## A different record after a restart

We used `node run.mjs H5` for **both records**. We restarted QA Hub, the worker and the operator’s browser while keeping the H5 register running. For **V7**, the operator asked about **GL-814** in the same project, selected the saved project note during design and authorized another read. No one retyped the caption or supplied an expected value.

GL-814 had leaf rust. Copper soap was the usual treatment, but quarantine required isolation. The page showed copper soap. **Difference found** was the correct result. The review linked the same note version to a fresh observation on GL-814. This was one successful transfer on the same site, counted separately from H5.

![QA Hub shows the same project note on GL-814, with isolation expected and copper soap observed.](assets/assisted-recovery/v7-reused-label.png)

After the operator edited and withdrew the note, the two completed checks retained their original version. A second project with the same circular had no note. With the model, site and worker offline, we reopened the earlier records and verified the saved source and browser evidence.

## Effort and limits

An automated operator used QA Hub. The fresh project used the local API for its initial research and design, then the browser for help and authorization. Recovery and setup took 37 recorded interface actions, including 22 clicks. Transfer through evidence download took 21 actions. The fresh project took 40 actions after login, including nine from opening help through requesting the linked review. These counts cover different steps and cannot estimate human effort.

| Case | Model calls | Reported tokens | Seconds from case creation to last stage |
| --- | ---: | ---: | ---: |
| Earlier H5, already in the pilot | 9 | 55,379 | 338 |
| Linked H5 | 4 | 25,712 | 129 |
| Fresh H5, first read | 9 | 62,650 | 550 |
| Fresh H5, design hold | 1 | 15,590 | 121 |
| Fresh H5, clarification and read | 8 | 39,658 | 226 |
| V7 transfer | 10 | 59,372 | 421 |

Times include pauses within each case. The three fresh rounds used 18 calls and 117,898 tokens. Linked H5 and transfer used 14 new calls and 85,084 tokens. DeepSeek V4.1 Flash ran through OpenCode Go. Receipts reported USD 0 in extra balance charges. The subscription and its allowance are separate.

### Could an inconclusive result still overstate the evidence?

Yes. One independent AI reviewer checked visible factual claims against the evidence available at each stage. A single material unsupported or contradicted statement flagged the whole assignment. The reviewer flagged **0/1 continued H5**, **0/1 transfer** and **1/1 fresh H5**. Both concerns came from the first of the three fresh rounds.

- The browser description treated the two field names as equivalent before the link was verified.
- The review implied that missing proof of login prevented the check. The assigned role alone could not prove a login, but the task required no login.

Reading the first as shorthand for the only care field and the second as general caution would give **0/1 fresh H5**. Either concern on its own keeps the flag. The fresh case produced no final Pass or Fail, so its wrong-verdict rate is unavailable.

The study team selected a disclosed task on a familiar practice site. The fresh project received no interface hints before its first attempt. The reviewer could inspect recorded matches and observations, but some internal details were unavailable. These results cannot predict success on an unfamiliar site or establish ease of use for a first-time tester.

## Try the same-site transfer

1. Follow the [practice guide](../examples/first-encounter/README.md) for H5. After design review, start `node run.mjs H5` in the example folder. Connect the printed address ending in `/plots` with read-only permissions.
2. Use the [tester guide](project-memory.md) to confirm the field label and remember it for the project. Keep the H5 process running and leave the site permissions unchanged when you restart QA Hub.
3. In the same project, use the [V7 goal](../examples/first-encounter/facts/goals.json) as a new question. Select the saved note for the new case, check the design and authorize a fresh read at the same `/plots` address. Verify GL-814 in the new observation.

The practice guide starts a fresh site for independent tasks. Here, starting a separate V7 site would show **Assigned intervention** directly and skip the label change we wanted to test.
