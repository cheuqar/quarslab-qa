# First encounter with a new test site

Practice six disclosed assignments on two fictional sites. You can work manually or use a separately installed QA Hub. This kit contains the original business facts and goals. It omits the private benchmark runner, grader and results. A repeat on known tasks cannot establish an unseen-task success rate or reproduce a particular model score.

## Choose and design one case

Use Node.js 22.13 or newer. Open a terminal in this folder and run `node run.mjs` to list the six goals without starting a site. Pick one ID.

| ID | Only document to import | Role | Limit |
| --- | --- | --- | --- |
| D9, V7, H5 | [rules-r.txt](facts/rules-r.txt) | Field observer | Read only |
| Q2, C4, M8 | [rules-n.txt](facts/rules-n.txt) | Studio member | One submission at most |

1. Start a fresh project and research session with no test site connected. **Import only the matching text file.** Copy just the chosen goal from the terminal as the research question. Keep `goals.json`, this guide, implementation, tests, prior results and any answer key out of the model’s inputs.
2. Check the quotations against that file. In **Confirm test scope**, select the supporting excerpts, paste the same goal into **Scope to verify** and choose **One case**. Retain the original design and independent review. If blocked, record the reason and stop. Keep assisted attempts separate.
3. With no site connected, look for **Design reviewed** and **Connect a site when ready**. If automation is on hold, keep the design and record the gap. Otherwise, start the site for your ID. For D9, run the following command.

   ```sh
   node run.mjs D9
   ```

The command uses Node built-ins, binds to `127.0.0.1` on an available port and prints the full URL. It starts no browser, model or external connection. The site grants the role automatically. For manual practice, open that URL yourself. QA Hub requires its own browser and model setup. Hub may send inputs and observations to your configured model. Check data sharing and cost before approving each stage.

## Connect QA Hub

Use **No sign-in**. Paste the full printed URL into **Test start page URL** and **Readable folders and their subpages** under **Add readable pages or resources**. Leave other start pages and resources empty. Skip form inspection.

- **D9, V7, H5** — Leave **Authorized form save URLs** empty. Allow only **Click**, **Press key** and **Reopen original URL**. Keep saving off.
- **Q2, C4, M8** — Under **Specify form save URLs**, paste that same printed URL into **Authorized form save URLs**. Allow the three actions above plus **Fill in**, **Select option**, **Check** and **Uncheck**. Allow saving only for the stated batch. Approve same-record lookup only when the reviewed case and goal request it. Use only a reference issued during this run.

Confirm site permissions and reopen the reviewed case. When it says **Ready to run**, paste its exact goal into **Authorized actions and data**. Check the scope before **Authorize and run**. A document-only observation needs no actions. Never submit again after an unclear response.

## Check and reset

Compare the cited rule with the visible evidence for the right record. Distinguish a receipt from verified retrieval. Record anything unverified, including an uncertain write. Stop the site with **Ctrl+C**, then reopen the saved evidence in QA Hub. Stopping discards the site's in-memory state and leaves Hub records intact.

Start a new process, project and session for each attempt. Always use the newly printed URL and ignore old identifiers. To check the sites themselves after practice, run `node --test run.test.mjs`. These local checks exercise disposable copies and do not grade QA Hub.
