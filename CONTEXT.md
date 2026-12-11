# QA terminology

Testers find the expected behavior in source documents, confirm it, exercise the test site and use the evidence from the run to decide the result.

**Test case** means the conditions, test data, actions and expected results to check. A case can have several runs.

**Test basis** means the source versions, locations and applicable human decisions that support the expectations for a run.

**Target version** means the website or system build under test. Document and QA tool versions tell you which sources and tools the test used.

A **preset test account** is an account that a local practice site offers as a sign-in choice without a username and password. The tester approves one account and role for the run.

A **rerun** exercises the test site again within the allowed scope to capture new observations. A **new review** draws a conclusion from evidence already captured.

The **original result** records the conclusion reached from the observations at the time. Current evidence availability tells you what you can verify today.

A **mismatch** is an observation that differs from the expected behavior. Correctly rejecting a request can pass a test when rejection is expected.

**Blocked** means a condition prevented the check from completing. **Insufficient evidence** means the observations leave the outcome unresolved.

**Unknown save outcome** means the site may have received a request to change data and the available evidence cannot confirm the result.

**Comparability** describes the shared conditions between two runs, the changes and any conditions that could not be verified. Use those details to investigate the cause of a changed result.
