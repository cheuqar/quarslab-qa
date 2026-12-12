# Test your own web app with QA Hub

Before a service desk supplies a copy of a medical claim decision, it needs to know who should receive it. For user acceptance testing (UAT), identify the governing rule, the right claim and the name in the letter’s payee field. A matching name elsewhere on the page proves very little.

This guide uses that example to separate two decisions. **Is this a good test?** You can answer from the documents. **Can the browser verify it?** That depends on the site, the permissions you grant and the evidence the browser can collect.

[Start QA Hub from source](../README.md#start-from-source) · [Try the Harbor Fern claims walkthrough](harbor-fern-claims-lab.md)

## Design a test without a site

1. Choose **Create a project**. Under **Project knowledge**, use **Import documents** or [select requirements from GitHub.com or GitLab.com](knowledge/git-requirements.md). Leave **Test site** empty. You can inspect the originals without a model.
2. Open **Model settings** and [check the destination](../personal/README.md#model-settings). Only send excerpts and test data you are allowed to share. Choose **Start new research** and ask a business question.

   > Under the policy in force on 1 July, who should receive payment for this claim? Which exceptions could change the answer?

3. Check the original version, date, applicable role and exceptions behind each citation. Open **Search coverage and limits** to see what local search could read or exclude. If offered, choose **Research more matches** to send another set of excerpts. Ask the policy owner to resolve a conflict before relying on either rule.
4. In **Scope to verify**, give the authorized test data and the proof you need. For example, supply a synthetic claim reference and policy number. Ask for a read-only check that both appear on the same letter as the payee. Keep the expected payee tied to the rule. Leave unknown button names and navigation open.
5. Select the supporting excerpts and choose **Confirm and generate cases**. Check the data, business steps, expected answer, evidence to collect and findings from the separate design review. The reviewer can use the same model in a separate session. If the reviewer asks a question, [answer it and choose any notes for the new case](project-memory.md#answer-a-design-review-question). When **Design basis** is available, choose **Business requirements only** for this workflow.

At **Design reviewed**, you can hand the test to a colleague for review before opening the site. Open **Design version and checksums**, then choose **Download printable design** or **Export design as JSON**. Both can contain quotations and test data. Keep them private. QA Hub rechecks the saved design and sources on export. The printable copy cannot detect later edits. Reopen the saved run to verify availability.

## Connect a site and start read-only

Use an approved test environment with synthetic records. Confirm that even visiting a page is safe. If opening a link can change data, ask for a restricted account or an isolated copy.

1. In the project’s **Test site** section, enter an approved **Test start page URL** without credentials, query parameters or a fragment. Choose an entry page that opens directly. Under **Add readable pages or resources**, list required same-origin URLs. A folder permission covers its descendants. Leave save URLs empty.
2. If the app requires a login, follow [the sign-in guide](../personal/README.md#test-your-own-site). Enter credentials only in the dedicated sign-in fields. Keep passwords out of research, requirements and case data.
3. Choose **Confirm and save site permissions**. **Check connection** makes a real request. For a form login it can reach the sign-in page before a run verifies the workspace. If permissions need adjustment, approve only the specific paths required.
4. Reopen the reviewed case. Check the start page, build, test data and individual actions. Keep saving off. Review what the model will receive and choose **Authorize and run**. The browser can now observe the approved site. It does not need a selector or a script from you.

A case built for a **registered starting document** has a narrower contract. It checks the specified page, heading, identifying fields and exact labels. Use it when that information and the sign-in setup are already known.

## Where the browser can help

| Situation | Evidence to look for | When to pause |
| --- | --- | --- |
| Several rows say **Open** | A unique row matches the approved subject. The final page shows all required identifiers again. | More than one row fits, a key contradicts the request, or the final record omits a required key. |
| The policy says “registered payee” and the letter says “Payee” | The design review accepted the shorter role, or the visible section and caption together identify the concept. The result shows the actual field and value. | Two labels could mean different things. The expected name also appearing under “Applicant” cannot resolve the ambiguity. |
| A dialog opens without changing the URL | The browser records an action and a visible state change. Check the resulting heading and fields. | The view is unchanged, controls have moved, or the new state cannot be verified. A transition by itself proves no business outcome. |
| A test creates a new draft | One authorized save, a new reference, the lookup and the same record with corroborating fields. | Multiple possible references, missing inputs or an uncertain save. Reconcile the original attempt first. |

The worker observes supported controls and checks them again before acting. It can handle some tables, dialogs and custom controls. Anonymous sites can use page JavaScript. Signed-in pages disable it and preserve verified text, field states and action records without screenshots or video. Protected single-page apps, enterprise SSO, MFA, cross-site sign-in, arbitrary widgets and automatic reuse of a previous route remain outside the verified scope. A live model may still need your help to find a route or interpret a label.

In [pilot task H5](first-encounter-pilot.md#what-a-tester-received), the browser found the right plant and showed mineral oil under “Care prescribed”. The review could not verify that this label meant “Assigned intervention” on that record. The result stayed **Inconclusive**. Check the field’s meaning before accepting a matching value.

### When you need to save

Use a separate case and an approved test account. **Inspect page for forms** visits the page and can suggest ordinary same-site POST forms. It skips script-triggered actions. Check the save URL with the site owner. Approve the project’s save path, then authorize the specific save and any same-record lookup for the run.

Some designs can use an issued reference without predicting the success message. The browser needs a fresh identifier, a confirmed input and an approved lookup form. A design can remain available for review and export while automation is on hold. If the case requires exact confirmation text, check it as written.

If a save outcome is unknown, stop further writes. Check the original workspace and transaction history. Use **Check this submission and reopen the record** when the site supports it. An empty lookup or a rejection message alone cannot prove that nothing was saved.

## Read the result and test a change

In the run, open the evidence for each check. Compare the frozen expectation with the observed record, field and value. **Difference found** can be a correct finding. **Insufficient evidence** leaves the question open. **Blocked** means an obstacle prevented the check from completing.

- **A field has an unfamiliar label.** Open [Help QA Hub](project-memory.md) to pair the business field with the words on the page. Review a linked read-only case, then check the new observation. You can keep the note for later selection in the same project.
- **Only the procedure changed.** Use **Revise case** → **Edit one step** and record why. The new version keeps the original expectations and gets its own review. A new run needs fresh authorization. See the [earlier 0.1.1 example of a caption correction](harbor-fern-qa-hub-011-retest.md).
- **The rule changed.** Reimport the local document under its original name or [refresh the Git selection](knowledge/git-requirements.md#compare-an-update). Review new exceptions as well as the flagged cases. In **Case library**, rerun the original expectation or research the updated documents. The prior decision stays linked to its original basis.
- **Someone needs the evidence.** Reopen the project after a restart using the same profile and URL. You can inspect saved evidence with the model disconnected. [Compare results and preview a report](../personal/README.md#rerun-cases-and-share-a-report) before sharing. Reports omit originals and evidence excerpts by default. Review free text and access rights separately.

For complex tables, formulas or PDF rows, use the [source reading guide](knowledge/native-source-reading.md) to check the original. Scanned pages need a separate reading method.
