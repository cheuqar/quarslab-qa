# Test a claims decision letter with QA Hub

A service desk colleague has been asked for a copy of a child’s medical claim decision. **Does the Decision letter name the registered payee for this claim?** This user acceptance testing (UAT) exercise uses Harbor Fern, a fictional insurance application with synthetic records.

You will file the claim as the registered representative and record a decision as the claims assessor. These are manual setup steps. Then use QA Hub to confirm the policy sources, review a case, authorize a single read as the representative and reopen the evidence. The check covers the recipient on an existing letter. Calculating benefits and verifying the remittance advice require separate tests.

The participant ZIP includes a [user guide](https://github.com/cheuqar/insurance-claims-qa-lab/blob/v0.1.0/tools/participant-readme.md) for operating the lab and a [business materials index](https://github.com/cheuqar/insurance-claims-qa-lab/blob/v0.1.0/materials/README.md). Use the field workbook to locate information and the current policy and circulars to determine the rules. The full repository contains answers. For a blind exercise, open `README.md` and `materials/README.md` inside the assigned ZIP and keep the answer key closed until you have saved your result.

## 1. Start both apps

Install [Node.js](https://nodejs.org/) LTS 22.13 or newer with npm for QA Hub, and [Python](https://www.python.org/downloads/) 3.10 or newer for Harbor Fern.

For PDF research and row confirmation, install Poppler. If you use Homebrew on macOS, run `brew install poppler`. On Windows, download and extract the Poppler ZIP. Version 26.09.0-0 was used for the Windows PDF preview check. Before extracting, compare the ZIP’s `Get-FileHash -Algorithm SHA256` result with the digest under **Assets** on the release page. Its `Library/bin` folder contains `pdftotext.exe`, `pdfinfo.exe`, `pdfimages.exe`, `pdftoppm.exe` and `pdffonts.exe`. You can prepare the claim and open the original PDFs without Poppler. [Homebrew formula](https://formulae.brew.sh/formula/poppler) · [Windows Poppler 26.09.0-0](https://github.com/oschwartz10612/poppler-windows/releases/tag/v26.09.0-0) · [QA Hub PDF setup](knowledge/native-source-reading.md#optional-pdf-readers)

Download and extract the [quarslab QA source ZIP](https://github.com/cheuqar/quarslab-qa/archive/refs/heads/main.zip). Then download and extract **one** of the Harbor Fern v0.1.0 participant ZIPs. Use the one you were assigned, or choose either if you are practising alone. Each ZIP contains the site, preset accounts and business documents. Claims start empty. [Cove ZIP](https://github.com/cheuqar/insurance-claims-qa-lab/releases/download/v0.1.0/harbor-fern-cove.zip) · [Dune ZIP](https://github.com/cheuqar/insurance-claims-qa-lab/releases/download/v0.1.0/harbor-fern-dune.zip)

### macOS Terminal

In Finder, locate the extracted `quarslab-qa-main` folder, which contains `personal/start-source.mjs`. In Terminal type `cd` followed by a space, drag that folder into the window, then press Return. Run

```sh
node personal/start-source.mjs
```

Open a second Terminal window. Type `cd` followed by a space and drag the extracted Harbor Fern folder containing `run.py` into it. Press Return and run

```sh
python3 run.py --db .lab/walkthrough.sqlite3
```

### Windows PowerShell

In File Explorer, open `quarslab-qa-main`, type `powershell` in the address bar and press Enter. For PDF reading, set `$env:ASTRA_PDF_POPPLER_DIR` to your full `Library/bin` path in this window before starting QA Hub. For example, use `$env:ASTRA_PDF_POPPLER_DIR = 'C:\Tools\poppler\Library\bin'` if that is where you extracted it. Run

```powershell
node personal/start-source.mjs
```

Open a second PowerShell window the same way from the extracted Harbor Fern folder and run

```powershell
py -3 run.py --db .lab/walkthrough.sqlite3
```

If your Python installation provides `python` instead of `py`, use `python run.py --db .lab/walkthrough.sqlite3`.

Keep both windows open. The first QA Hub launch downloads Chromium and browser tools. Open [QA Hub](http://127.0.0.1:3080/) and [Harbor Fern](http://127.0.0.1:8765/) in separate tabs. QA Hub normally opens and signs you in. If it asks for a password, use the local `hub-password.txt` created by your launcher. The bundled practice site on port 3082 is separate from Harbor Fern. [QA Hub launch and data folders](source-quickstart.md)

If port 3080 is occupied, add `--port=3081` to the QA Hub command. If port 3082 is occupied, add `--demo-port=3083` to the same command. If port 8765 is occupied, add `--port 8766` to the Harbor Fern command. Use the port printed by each app. Replace `8765` everywhere you register Harbor Fern in QA Hub, including in the static resource URLs in step 4. For a new exercise, choose a new database filename and a separate QA Hub project. Keep your existing database and Hub profile to resume.

## 2. Prepare one decided claim in Harbor Fern

This is manual test setup. Leave **Lab date** on its starting date, 1 July 2026. Use the synthetic details from the participant pack.

![Harbor Fern account picker with applicant and claims assessor roles](assets/harbor-fern/account-picker.png)

*Choose the registered representative to file the claim. Switch to the claims assessor to record its decision.*

1. Choose **Mara Vale** → **New claim**. Enter policy **HF-2048** and insured person **Robin Vale**. Select **Confirm cover** → **Start claim**. Record the generated claim reference.
2. In **Care**, enter admission **10 June 2026** and discharge **12 June 2026**. Use the first blank expense row. Choose **Follow-up** and enter service date **20 June 2026**, provider **Fernbridge Children's Centre** and receipt **F-620**. Enter **900.00** under **Claimed amount** and **0.00** under **Other insurer paid**. Leave **Other insurance** on **No** for this single-expense setup.
3. In **Evidence**, choose **Receipt** and select `materials/examples/receipt-f-620.pdf`. Optionally enter **F-620** as the associated receipt reference. Choose **Upload attachment** and check that the filename appears. Check **Filing declaration** and select **Submit claim**.
4. Select **Switch account** → **Tess Park**. In **Review queue**, open the claim you just submitted. Expand **Record decision** and select **Finalize decision**. The decided case now offers a **Decision letter** link.
5. Switch back to **Mara Vale**. From **My claims**, open the same claim. Right-click **Decision letter** and copy the link address. Use this exact link in QA Hub. Wait for the run to capture the letter before viewing it yourself. Save the claim reference, policy number and lab date with your notes.

## 3. Import and check the business sources

In QA Hub, choose **Create a project**, name it `Harbor Fern notice check` and open **Project knowledge**. Select the three files below from the participant folder and choose **Import documents**.

| File under `materials/` | What to check |
| --- | --- |
| `operations/notice-reprints-2026-07.pdf` | Page 1 of CS-26-04, **Check the recipient and determination**. |
| `operations/intake-circular-2026-01.pdf` | Page 1 of CLM-26-01, **Decision advice**. |
| `examples/policy-schedule-hf-2048.pdf` | Page 1, **Registered payee** and the corresponding value. |

Open `policy-schedule-hf-2048.pdf` in QA Hub. Expand **Confirm a PDF table row**. Enter original page **1** and select **Open original page for row review**. Choose the option beginning **Registered payee**. Check that both boxes highlight the correct words on the same original row, confirm the check and select **Save confirmed row**. Return to the project. **Start new research** will pin this updated knowledge version.

![QA Hub highlights the Registered payee label and its matching value on the original policy schedule](assets/harbor-fern/original-pdf-row.png)

*The two outlines mark the source fragments you confirm. This is the documented expectation for the policy.*

## 4. Register the read-only browser scope

Under **Test site**, paste the exact **Decision letter** link as **Test start page URL**. Expand **Add readable pages or resources**. In **Readable pages or resources**, add `http://127.0.0.1:8765/static/style.css` and `http://127.0.0.1:8765/static/app.js`, one per line. If you changed the lab port, use that port in both URLs. Leave the additional start pages empty.

1. Under **Test site sign-in**, select **Preset account buttons (local practice site)**. For **Preset sign-in page path**, use `/login`.
2. Authorize the connection check and select **Find preset accounts**. Under **Authorized account button**, select **Mara Vale**. For **Page showing the signed-in account**, use the Harbor Fern home page (`http://127.0.0.1:8765/` on the default port). Enter **Mara Vale** in **Name shown after sign-in** and **Registered representative** in **Role shown after sign-in**.
3. Select **Sign in and verify selected account**. Check that QA Hub reports the same name and role and an HTTP 200 response. Confirm the read-only permissions, choose **Confirm and save site permissions**, then use **Check connection** if you need to confirm the saved setting again.

![QA Hub verifies Mara Vale as Registered representative and offers read-only site permissions](assets/harbor-fern/read-only-role.png)

*QA Hub verifies this one preset account for read-only work. Tess Park’s assessor access was used only during manual claim setup.*

## 5. Research, review and run one case

Connect your own model before sending research. If your signed-in OpenCode CLI supports `auth export`, stop the running Hub with Ctrl+C or `node personal/start-source.mjs stop`. Follow the [CLI setup](source-quickstart.md#use-an-existing-opencode-go-cli-session) to pin the actual executable. If the command resolves to a symlink or shim, find the underlying executable before hashing it. Restart with `--go-config` using the same profile and port settings, then check the connection in **Model settings**. The live calibration used this signed-in CLI method.

The **Model settings** panel also offers an OpenCode Go Personal API key. Live dispatch using that key remains unverified in this walkthrough. The lab requires no model account for manual setup. QA Hub can also import documents, verify the preset account and reopen saved results with its model disconnected. Review the model destination and the data sent when approving each request. [OpenCode Go account setup](https://opencode.ai/docs/console/go/) · [Model connections and retry controls](../personal/README.md#model-settings)

1. Select **Start new research**. In **Business question**, ask “For policy HF-2048, who should appear in the Payee field on a decided claim’s Decision letter? Which original rules determine the recipient and what must a registered representative verify in the letter?” Review the model consent and select **Research question**. Open its citations and check the roles and rule against the visible original text.
2. Under **Confirm test scope**, select **One case**. Write your claim reference, policy number, date and role. Ask to open and read the existing **Decision letter** as the start page. Confirm the visible heading **Decision letter**, the exact **Claim reference** and **Policy number**, then compare the separate **Payee** field with the source rule. Keep the design to a single read with no clicks or form actions. Select the relevant excerpts, mark each checked PDF excerpt and select **Confirm and generate cases**.
3. Read the case and the **Case design and independent review**. Verify that the case names the same registered representative you verified in **Test site**. Check that it opens the right claim and notice and compares the visible **Payee** with the value from a pinned source. If QA Hub asks for clarification, give the policyholder and registered payee from the original schedule, along with the claim reference and notice link from your setup. Leave the actual Payee in the letter for the browser to record. If the independent review says **Revision suggested**, address its finding in **Revise case** and review the revised case. Authorize the browser only after **Ready to run**.
4. In **Controlled execution**, select the exact **Decision letter** link and confirm the preset role. In **Authorized actions and data**, allow QA Hub to read the heading, claim reference, policy number and payee from that existing letter. A starting-page-only case needs no browser action permissions. Review the site and model consents and choose **Authorize and run**.

## 6. Reopen and verify the evidence

In **Run Console**, compare the case’s expected payee with the observed label and value. Under **Original evidence for this run**, select **Show verified observation**. Reopen the cited policy page. Check the claim reference and policy before interpreting the payee. A supported match is **Met expectations**. A supported mismatch is **Difference found**. **Insufficient evidence** means the run could not prove a required observation or its link to the case. Record the missing evidence so the next attempt can target it.

Save the QA Hub run link. Stop both apps with Ctrl+C. Restart QA Hub with the same profile and Hub URL, then open the run from the project or saved link and reopen its original source and observation. You can verify saved evidence with the lab stopped and the model disconnected. Restart the lab on the same URL with the same database if you want to check the live letter again.

<details>
<summary>Calibration examples and coordinator resources for after the run</summary>

In the fresh single-expense claim shown here, a tester used Harbor Fern’s normal UI to prepare the record and open its decision letter. The browser observed Mara Vale on Cove and Ellis Vale on Dune. The original policy schedule names Mara Vale as registered payee. These are manual site observations from the two released participant ZIPs.

![An actual Harbor Fern Decision letter showing the claim identifiers and Payee field](assets/harbor-fern/decision-letter.png)

*The ordinary Dune site shows the payee for a fresh claim prepared by the tester. This capture is from Harbor Fern.*

In the fresh Dune product run, QA Hub retained the checked sources through a linked design revision, verified the registered representative, opened the exact letter for the prepared claim and captured the claim reference, policy and **Payee**. The browser used no business actions after opening the letter. Independent review returned **Difference found**. The verdict, three original PDFs and both evidence files reopened after restarting QA Hub with the lab stopped and model disconnected.

![QA Hub records the source-backed expected payee, the observed Dune payee and the independent Difference found result](assets/harbor-fern/run-result.png)

*The fresh Dune review compares the payee in the original browser observation with the cited policy schedule.*

### Compare your run with Golden

The lab author froze seven cases before the first replay and added G08 to isolate interacting payment calculations. The full reference identifies eight distinct defect classes. The walkthrough measures the **Decision letter recipient** only, the recipient check within Golden G01 (HFQ-07 in the lab’s results). [Frozen seven cases](https://github.com/cheuqar/insurance-claims-qa-lab/blob/2bb9c68f89d24ed90e8dc7dd2e33d3f506d44ad2/golden/cases.md) · [G08 and follow-up expectations](https://github.com/cheuqar/insurance-claims-qa-lab/blob/c83b5b9bbb6ddcbc8f76c1d085e5a53a3f5fc737/golden/follow-up.md)

| Evidence | Measured | Outside that evidence |
| --- | --- | --- |
| Lab author's Golden replay | Eight cases on each profile. Cove met all 30 determinate checks. Dune met 19 and differed on 11. The differences cover eight classes, and each profile has one open business question. | These are the lab author's browser results. The counts measure checks on Harbor Fern. [Golden results](https://github.com/cheuqar/insurance-claims-qa-lab/blob/v0.1.0/golden/results.md) |
| Earlier manual QA | Confirmed four of eight classes using the ordinary site: companion exclusion, decision letter recipient, current payment allocation and applicant resubmission date. | The other four lacked isolated or eligible observations. This evidence came from a tester operating the lab directly. |
| Fresh QA Hub walkthrough | On macOS, QA Hub opened Dune’s exact Decision letter for the newly prepared claim and independently confirmed the recipient difference. | Fresh Cove received **Revision suggested** from the independent design review. It stopped before browser execution. |
| Earlier QA Hub calibration | QA Hub followed links to the Decision letter on both builds using a different already prepared claim, HF-C00002. Independent review confirmed the Dune recipient difference. Cove displayed the policy’s payee, with the saved result **Insufficient evidence**. | The compared observation covered the recipient field within G01. |
| Separate QA Hub claimant-history check | On the same prepared claim and resubmission revision, the browser observed 6 July on Cove and 5 July on Dune. The test operator recorded the actual resubmission on 6 July and the original filing on 5 July. | Independent product review returned **Insufficient evidence** on both builds because the action and context evidence could not establish the check. |

Across the evaluation runs, QA Hub collected paired browser observations for two of the eight defect classes. Independent product review confirmed one class, the Decision letter recipient difference. Full G01 remains outside this walkthrough’s scope.

Coordinators can use the instructor checkout to assess another case. Give each blind participant only one assigned ZIP. If you are also the tester, open the checkout after saving your evidence. It contains the answers and both profiles. [Harbor Fern v0.1.0 release](https://github.com/cheuqar/insurance-claims-qa-lab/releases/tag/v0.1.0) · [Evaluator setup guide](https://github.com/cheuqar/insurance-claims-qa-lab/blob/cc32934538711a7680914512bc23ebbe3e3d7170/docs/local-setup.md)

```sh
git clone --branch v0.1.0 --depth 1 https://github.com/cheuqar/insurance-claims-qa-lab.git
```

1. Choose a Golden case and fix its source, expected behavior and conditions before the next run. Record the participant ZIP digest, initial data or database, lab date, role and claim reference. Use fresh matching starting conditions when comparing profiles.
2. Save the run link and original evidence before opening the answer key. Preserve the target version, expected result, observed result, source location and basis for each conclusion. Include any unknown or untested condition.
3. Use the rubric with the preserved evidence. Award a point only where its full criterion is supported, and accept equivalent data and paths when they exercise the same rule. A recipient-only check covers part of the Decision letter criterion. Keep unsupported assertions and uncovered criteria visible. The rubric scores eight areas at three points each for a complete submission. [Instructor handoff](https://github.com/cheuqar/insurance-claims-qa-lab/blob/v0.1.0/docs/instructor-handoff.md) · [24-point scoring rubric](https://github.com/cheuqar/insurance-claims-qa-lab/blob/v0.1.0/golden/scoring.md)

</details>

## Credits

Harbor Fern Claims Lab, Copyright © 2026 cheuqar. The Harbor Fern app uses the [MIT License](https://raw.githubusercontent.com/cheuqar/insurance-claims-qa-lab/v0.1.0/LICENSE). The lab’s example data, document excerpts and adapted instructions are credited to **cheuqar, Harbor Fern Claims Lab** under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The screenshots were captured by the quarslab QA project and cropped to the relevant controls and evidence. The row image shows a cropped, highlighted excerpt from [Family Medical policy schedule HF-2048, page 1](https://raw.githubusercontent.com/cheuqar/insurance-claims-qa-lab/v0.1.0/materials/examples/policy-schedule-hf-2048.pdf). [quarslab QA notices](../NOTICE.md)
