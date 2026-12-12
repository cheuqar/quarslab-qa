# Help QA Hub when a check stalls

A policy calls a field **Registered payee**. The letter calls it **Payment recipient**. QA Hub checked the right claim but could not identify the field. You know the two labels mean the same thing on this letter. Give QA Hub the label, leave out the name you expect, then see what the browser actually finds.

For an example with screenshots, see [how a tester used one label on two records](assisted-recovery.md) and why a one-run note could expire before the next visit.

A note is optional guidance. The [original sources and confirmed business decisions](testing-your-own-app.md#design-a-test-without-a-site) still determine the expected result. If two policies disagree, resolve that with the policy owner and record a supported business decision. If a save might have gone through, [check that attempt first](testing-your-own-app.md#when-you-need-to-save).

## Give a clue

1. Open the stopped or reviewed run. Expand **Help QA Hub** and read the scope and unresolved check. If the run asks for required details, use **Answer in this run** when offered. It takes you to the existing answer form. Saving a note is a separate choice.
2. If saved notes are already on offer, expand **Add a note**. Choose **How a field is labelled**. Check the **Business field** and choose the **Label on the page**. Under **Check the fields on the saved page**, compare the heading, record and caption with the original observation. You can type an exact label if the list is incomplete. Never choose by matching the expected value. Leave an ambiguous pairing unresolved.
3. For a procedure, choose **An answer, a step or background** instead. For example, “Open the current letter under Documents.” Leave out credentials, personal details, scripts and expected answers.
4. Choose **Use once** for a single run or **Remember for this project** to make the note available for later selection. **Preview note** shows what will be saved, the project, knowledge version and site. Choose **Change note** to correct it or **Approve note** to save locally. Saving a note makes no model request and opens no site.

**Use once** still leaves a history. The same run can select the note again for its next stage. A new run needs its own selection. Project notes stay in this project, and QA Hub never selects a new note by default.

## Try a linked case

1. For an independently approved, read-only record or document check, select the exact note under **Notes for read-only execution**. Confirm the destination and choose **Review a linked case**. The new version keeps the original scope, sources, data, steps and expected results. The reviewer can see the guidance. The earlier verdict and evidence stay with the earlier run.
2. Read the new review. If it clears the case, check the site, record, permissions and notes. Choose **Authorize and run** only when you are ready. This version cannot save test data. For a label match the browser receives the pair of names. You decide where it applies. The browser has to identify the record and observe the field again.
3. If the linked option is unavailable, read the reason in **Help QA Hub**. Changed requirements need new research. A change to the test procedure or expectations may need a [separate case revision](testing-your-own-app.md#read-the-result-and-test-a-change).

## Answer a design review question

If the reviewer needs a detail before the first site visit, open **Answer requested details**. Give a complete answer in your own words. For example, “Use the role already assigned to the tester.” A short “yes” can lose its meaning because QA Hub keeps a question that could quote private notes with the original review.

1. For an eligible single read-only record or document check, look for **Notes for the new case (optional)**. Leave it empty to continue without guidance. To use a label again, tick its current version. A one-run note already used on the earlier case needs a new approved version in [Project memory](#use-a-note-again).
   - The earlier run may warn that its note changed or is unavailable. That warning refers to the version saved with the earlier run. Check the version and reuse scope beside the checkbox for the new case before selecting it.
2. Check the answer, scope and selected notes. Changing the selection clears the confirmation. Choose **Save answer and generate cases**. QA Hub keeps the confirmed scope, sources and decisions, then generates and reviews a new design. Inspect its steps and expectations again.
3. If the design clears review, check the site and permissions. **Copy confirmed scope**, when offered, fills an empty authorization field. You still choose the permitted actions and authorize the visit separately.

An answer to a design review starts a linked case. A follow-up to a research question stays in the same conversation and retains the indicated research notes.

## See what happened

Read the reviewed outcome first. A browser model can describe a likely match even when the reviewer lacks enough proof. Expand the original observation for context, then open **What shaped this result?** to compare the linked versions, source links and stages that received the note.

- **Provided or presented** means the note was included in a request. You cannot infer that it changed a model response.
- **Field used in the review** identifies a verified use of the label pair. Compare the exact observed caption and value with the expectation. Open the saved observation and check the record again. A mismatch is a useful finding.
- **Other notes now in the project** lists versions outside this run’s selection. Some may have been added later. A note can also be replaced or withdrawn after a run. Earlier observations and verdicts remain unchanged.

## Use a note again

Start new research in the same project. Tick **Notes for this question** to supply background. Answers to a pending question, additional matches and retries reuse the indicated notes. For a different selection, start a new question. To use a note during execution, select it separately under **Confirm test scope** for a single read-only case. Threshold groups and ordinary reruns do not pick it up automatically. If a new case names the business field differently, check the wording before selecting the note.

Open **Project memory** to search, see **Affected cases and research**, or inspect **Version history**. **Edit or change reuse** can turn a one-run note into a project note. After a source or site-permission change, use **Review for the current version** and check the new context before approving another version. **Withdraw note** stops future selection and keeps earlier versions available.

Use **Download Markdown** to keep a private copy of a specific version. Keep it with your QA records. A note does not establish a business rule, and importing it as a requirement is unsupported.
