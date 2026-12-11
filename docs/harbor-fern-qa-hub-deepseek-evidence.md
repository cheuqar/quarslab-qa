# QA Hub with DeepSeek evidence excerpts for the Harbor Fern benchmark

This page contains the observed outcome for profile A. For a blind replay, save your own result before reading further. All case and account details below are fictional.

## Profile A cleared design review and matched the expected payee

The design review cleared the first reviewed design to run. It noted that the design assumed the letter used the exact label **Payee** and could have named the preset role more explicitly. The worker separately verified the account and read the existing letter. These values come from the saved browser observation.

| Browser observation | Recorded value |
| --- | --- |
| Verified account | Mara Vale · Registered representative |
| Heading | Decision letter |
| Claim reference | HF-C00001 |
| Policy number | HF-2048 |
| Payee | Mara Vale |

The saved result review explains its decision.

> On the verified Decision letter for claim HF-C00001 and policy HF-2048, the distinct Payee field displays 'Mara Vale', matching the expected registered payee. The signed-in identity was not used as payee evidence.

The expected value came from **Registered payee** on the [original policy schedule, page 1](https://raw.githubusercontent.com/cheuqar/insurance-claims-qa-lab/c5102db594c3701191203fd7a9daca1e75c078fe/materials/examples/policy-schedule-hf-2048.pdf#page=1). In a fresh QA Hub process with the worker and model unavailable and outbound connections denied, the run console and observation rendered. The check verified eight saved files by digest, covering three original PDFs, their reading views, the browser observation and the execution journal.

| Preserved original | SHA-256 |
| --- | --- |
| Browser observation | `e6777303472ed5fad25357696ac47d6ecba0e3a1461a3b52778b542828d77c9a` |
| Result review output | `7275a63cf57f4cd2781f6ac9d2343c5eadf6e6d098a5755f59f542134740ded6` |

## Profile B stopped at design review

The first review asked the design to put explicit claim and policy identifiers in the document observation and to keep the representative role separate from the payee. The revised design clarified the role in its prose. The second review asked again for those identifiers in the observation, for the access citation to be moved out of the payee expectation, and for the business date to be retained as context.

The second review recorded this reason for revision.

> However, the structured documentObservation is incomplete: it lacks the two independent subject fields for Claim reference HF-C00001 and Policy number HF-2048.

Engineering checked the saved designs against the released code. Both designs already contained `HF-C00001` and `HF-2048` as named test data, where the product expects the fields it checks together on the same letter. The review called for them in the wrong part of the design. The revised design also put the signed-in account and role in that same list, which would make the product look for them as fields on the letter. The technical clarification later given to the Sol arm was never tried on DeepSeek. [Pinned QA Hub field verification](https://github.com/cheuqar/quarslab-qa/blob/3659788dd2ca910ee93d114cc3cd0b1b766c428b/engine/execution.mjs#L494-L512)

The case stopped before execution. The saved design and its review reopened in a fresh QA Hub process with the worker and model unavailable and outbound connections denied. The check verified six saved files by digest, covering the original PDFs and their reading views. The saved browser excerpt contains zero observations and zero execution journal entries. There is no observed payee and no execution verdict for this configuration on B.

| Preserved original | SHA-256 |
| --- | --- |
| Initial design review output | `552da4407148f2a63980f83092565eeb6511effde7597c8a4f7add8d1bdca528` |
| Revised design review output | `4c2ef4e2b9906ccbbff0830970cb6c414d22b2ce2692c3c6a71e7674e776cc53` |

The digests identify the complete preserved originals. This page shows selected text and browser fields from those records.
