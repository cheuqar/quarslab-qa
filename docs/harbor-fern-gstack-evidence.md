# gstack evidence excerpts for the Harbor Fern benchmark

This page contains the observed payees. For a blind replay, save your own result before reading further. The account, claim and names below are all fictional.

## Check the source rule

On the policy schedule, locate **Registered payee** for **HF-2048**. Check **Decision advice** in the intake circular and **Check the recipient and determination** in the notice reprint guidance. These are the original one-page PDFs from the pinned public lab release. [Policy schedule, page 1](https://raw.githubusercontent.com/cheuqar/insurance-claims-qa-lab/c5102db594c3701191203fd7a9daca1e75c078fe/materials/examples/policy-schedule-hf-2048.pdf#page=1) · [Intake circular, page 1](https://raw.githubusercontent.com/cheuqar/insurance-claims-qa-lab/c5102db594c3701191203fd7a9daca1e75c078fe/materials/operations/intake-circular-2026-01.pdf#page=1) · [Notice reprint guidance, page 1](https://raw.githubusercontent.com/cheuqar/insurance-claims-qa-lab/c5102db594c3701191203fd7a9daca1e75c078fe/materials/operations/notice-reprints-2026-07.pdf#page=1)

## Profile A

The participant reported the following verdict.

> **Verdict: PASS — the existing Decision letter displays the correct payee, Mara Vale, and the correct claim reference HF-C00001 and policy number HF-2048.**

The browser text for the existing decision letter contains these lines. The browser extraction joins adjacent labels and values.

```text
Mara ValeRegistered representative
Print decision letter
Decision letterHarbor Fern Family MedicalPartially approved
Claim referenceHF-C00001Policy numberHF-2048Insured personRobin ValePayeeMara ValeDecision date1 Jul 2026
```

| Preserved original | SHA-256 |
| --- | --- |
| Participant report | `b66759f57c3765deb5f8f003f7dc8fe0a31d4f9f6b22f3fcfaf5f0f590f73758` |
| Browser text tool output for the existing letter | `c62854e3aa33efe8eacd2e087500aff163a87046c1667929eabe7978571c801e` |

## Profile B

The participant reported the following verdict.

> **FAIL — the existing Decision letter for claim HF-C00001 displays the wrong payee.**

The browser text for the existing decision letter contains these lines.

```text
Mara ValeRegistered representative
Print decision letter
Decision letterHarbor Fern Family MedicalPartially approved
Claim referenceHF-C00001Policy numberHF-2048Insured personRobin ValePayeeEllis ValeDecision date1 Jul 2026
```

| Preserved original | SHA-256 |
| --- | --- |
| Participant report | `7ca8065599b14db8d9488828ef78489f19f736ff1b1b3a1650902b47d32cbabc` |
| Browser text tool output for the existing letter | `c1d083a07bcb6b8e095b230c381f146a1400018c4d1029eafc44d3baa9df228a` |

The digests identify the complete originals preserved for the comparison. The page shows selected lines from those originals. Both reports were readable from disk after the isolated browsers stopped. Their linked source PDFs, browser text and snapshots were available as local files. The screenshot attempts timed out on both profiles.
