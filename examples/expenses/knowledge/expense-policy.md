# Expense draft policy

- Document owner: Practice finance team
- Version: 1.1
- Applicable build: expense-demo-v1
- Currency: Hong Kong dollars (HKD)

This is a standalone practice policy for synthetic data. It covers creating a draft and retrieving that draft.

## EXP-01 · Required information

A draft needs an expense reference, a category, an amount, and an expense date. The expense reference must have 1 to 72 characters. Available categories are Meal, Transport and Supplies.

The amount must be greater than zero. Enter it in HKD with no more than two decimal places. The practice period includes every date from 1 January 2026 to 31 December 2026.

## EXP-02 · Business explanation

A Meal expense requires a business explanation only when its total exceeds HKD 300.00. A Meal expense of HKD 300.00 or less may be saved with a blank business explanation. Transport and Supplies expenses do not require an explanation under this policy.

When an explanation is required and missing, the draft stays on the form with an actionable message and the entered values remain available. A provided explanation may contain up to 500 characters.

## EXP-03 · Save and retrieve

A successful Save draft confirms that the record is a Draft and shows its assigned draft ID. The browser agent leaves the confirmation page, opens Find a draft, enters the assigned Draft ID and chooses Find draft. A tester can also open the matching record from Saved drafts using the expense reference. The reopened record must show the same draft ID, category, amount, expense date and explanation as saved.

Saving a draft has no submission, notification, approval or reimbursement effect.
