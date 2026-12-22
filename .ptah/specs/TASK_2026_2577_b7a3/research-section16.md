# Research — section 16

## Summary

- Treat a vendor name as a possible influence on a recommendation [A, B].
  I found no direct test of one vendor example with an illustrative disclaimer.
- Keep the general pattern available before the user selects a vendor.
  Hold back vendor details and use a prompt as a second precaution [C, D, E, F].
  Instructions can help, and pruning can also remove useful evidence [D, E, F].
- Identify the merchant of record for each sale [H, I].
  Check the contract for costs and the API for event names [L, M, O].

## Verdict for the design

I recommend filtering vendor details first, with moderate indirect support [A–F].
Give the model a separate, neutral version of each useful pattern.
Ask it to leave the vendor open until the user chooses one.
Evidence for superiority over a prompt alone in this specific task is weak.
No study below measures that comparison.

## Question 1 — anchoring from a named example

### Findings

- **A. Numeric anchors.** Researchers changed a forecast hint from an expert.
  They told the models to ignore it. For question 5, the two hints differed by four units.
  The mean GPT-4o answer moved 4.32 units in the same direction (Figure 7).
  The authors also found residual effects on GPT-4 (Figure 8).
  They found less consistent effects for irrelevant hints (Figure 6).
- **B. Example reuse.** On LAMA, GPT-3 repeated one of four example answers in 50.2% of
  predictions. The correct answers repeated one in 24.7% of cases (Section 4).
  This gives a 25.5 percentage point gap. Repetition can also be correct.
- **B. Labels and order.** GPT-3 favored frequent labels and recent labels (Figure 4).
  On SST-2, the authors report that changing the order of four examples could move
  accuracy from 54.3% to 93.4% (Figure 2).
  On LAMA, the model repeated the first answer 20.7% of the time and the last 26.8%.
  The corresponding correct rates were 12.2% and 10.7% (footnote 2).
- **C. Position.** Researchers moved the answer document among distractors in a
  Natural Questions task. Accuracy tended to peak at the start and end of the context.
  The authors report a drop of over 20% for GPT-3.5-Turbo across positions.
  Its worst scores with 20 and 30 documents fell below 56.1%, its score without documents.
  The model scored 88.3% with only the answer document (Table 1 and Figure 1).

### Evidence

Each letter links a finding to its source and date. Dates identify the paper versions.
The tables use short titles. The full titles follow each table.

|Claim|Source title|URL|Date|What was measured|Which models|
|---|---|---|---|---|---|
|A|Anchoring Bias|[PDF][a]|2024-12-18|Forecast shift|GPT-4, GPT-4o|
|B|Calibrate Before Use|[PDF][b]|2021-06-10|Reuse and accuracy|GPT-3 2.7B|
|C|Lost in the Middle|[PDF][c]|2023-11-20|QA accuracy by position|GPT-3.5-Turbo|

- A. [Anchoring Bias in Large Language Models: An Experimental Study][a]
- B. [Calibrate Before Use: Improving Few-Shot Performance of Language Models][b]
- C. [Lost in the Middle: How Language Models Use Long Contexts][c]

[a]: https://arxiv.org/pdf/2412.06593
[b]: https://arxiv.org/pdf/2102.09690
[c]: https://arxiv.org/pdf/2307.03172

### Confidence and gaps

I have high confidence in the reported effects for these tasks [A–C].
An expert forecast may carry more authority than a code sample.
The position test measures access to facts. It cannot establish a preference for a name.
I found no measured probability that a model will infer a vendor decision from one
example after a warning. The results do not justify a percentage estimate for that risk.

## Question 2 — retrieval-level filtering against prompt-level instruction

### Findings

- **D. Direct suppression.** Table 1 compares the same type of dialogue with and without
  an instruction to avoid a topic. GPT-4 reduced mentions from 33% to 13%.
  Llama-2-13B-Chat reduced them from 33% to 25%.
  OpenHermes-13B stayed at 34%. OpenHermes-7B rose from 33% to 36%.
  Only the last comparison shows a rebound in these four results.
  A mention alone does not show endorsement.
- **E. One distractor.** On 100 base math problems, text-davinci-003 scored 80.0%
  with chain-of-thought prompting. With an extra irrelevant sentence on GSM-IC-4K,
  it scored 68.4% across variants. An instruction to ignore irrelevant information
  raised that score to 71.3% (Table 3). The instruction recovered 2.9 percentage points.
  The clean score still led by 8.7 points. The study used clean examples in this comparison.
  The base score counts problems. The other two scores count variants.
- **C. Retrieved distractors.** Keeping only the known answer document beat even the
  56.1% baseline by 32.2 points. Some larger sets fell below that baseline.
  This experiment assumes perfect knowledge of which document contains the answer.
- **F. Automatic pruning.** Table 8 compares full context with Provence.
  In the first Provence row, the judge score rose from 71.8 to 72.4 on Natural Questions
  and from 57.8 to 59.3 on PopQA. It fell from 57.0 to 56.7 on HotpotQA and from
  73.9 to 70.5 on TyDi QA. Compression ranged from 62.2% to 68.6% across those tasks.
  These are model judgments. The study did not compare pruning with a vendor disclaimer.
- **G. False context.** ClashEval researchers changed facts in retrieved passages.
  Table 2 isolates cases where the model originally had the right answer and the passage
  gave a wrong one. GPT-4o adopted the wrong answer in 60.8% of those cases.
  Claude Opus did so in 31.3%. These rates describe conflicts with false evidence.
  A valid example can name a vendor without making any false claim.

### Evidence

|Claim|Source title|URL|Date|What was measured|Which models|
|---|---|---|---|---|---|
|D|Pink Elephants|[PDF][d]|2024-02-13|Topic mention rate|GPT-4, Llama-2-13B-Chat|
|D|Pink Elephants|[PDF][d]|2024-02-13|Topic mention rate|OpenHermes-7B and 13B|
|E|Easily Distracted|[PDF][e]|2023-07|Math accuracy|text-davinci-003|
|C|Lost in the Middle|[PDF][c]|2023-11-20|Document noise|GPT-3.5-Turbo|
|F|Provence|[PDF][f]|2025-01-27|Judge score after pruning|Llama-2-7B|
|G|ClashEval|[PDF][g]|2025-02-07|Adoption of false facts|GPT-4o, Claude Opus|

- D. [Suppressing Pink Elephants with Direct Principle Feedback][d]
- E. [Large Language Models Can Be Easily Distracted by Irrelevant Context][e]
- C. [Lost in the Middle: How Language Models Use Long Contexts][c]
- F. [Provence: efficient and robust context pruning for retrieval-augmented generation][f]
- G. [ClashEval: Quantifying the tug-of-war between an LLM's internal prior
  and external evidence][g]

[d]: https://arxiv.org/pdf/2402.07896
[e]: https://proceedings.mlr.press/v202/shi23a/shi23a.pdf
[f]: https://arxiv.org/pdf/2501.16214
[g]: https://arxiv.org/pdf/2404.10198

### Confidence and gaps

Evidence supports a narrow conclusion. Instructions sometimes leave a measurable effect
[A, D, E]. Filtering can remove the specific cue. It cannot prevent the model from naming
the same vendor for other reasons. The mixed pruning results [F] argue for preserving the
pattern. I would track two outcomes separately in a future comparison. Count unsupported
vendor decisions and correct uses of the pattern. Vary the name and position independently.

## Question 3 — payment processor against merchant of record

Use the role for the transaction. A processor handles payment for the merchant.
In a direct sale, the business remains the merchant of record.
A third party can take that role for covered sales. One provider can offer both
arrangements [H, I]. All links in this section use the access date 2026-12-21.

- **Sales tax and VAT.** In direct sales, the business must arrange calculation,
  collection, filing, and remittance. It can use tax software or a filing partner [J].
  For covered sales, the third-party merchant of record handles these steps.
  Stripe leaves compliance with the business in countries outside its coverage [I].
- **Refunds.** In direct sales, the business initiates and funds refunds [K].
  A third-party merchant can handle the buyer request and issue the refund.
  The business may still initiate one [I]. Paddle requires approval for most live
  refunds [L]. Check who can approve a refund before automating it.
- **Chargebacks.** For a direct Stripe payment, Stripe debits the business for the
  disputed amount and fee [N]. When Paddle acts as merchant of record, the buyer
  disputes the sale against Paddle. Paddle then deducts the amount and fee from the
  seller balance [M]. The role alone cannot tell you who bears the final cost.
- **Webhooks.** Event sets can differ. Stripe sends `charge.dispute.created` [O].
  Paddle uses `adjustment.created` for both chargebacks and refund requests.
  Check the action and status. Approval can trigger `adjustment.updated` [L].
  Select the event mapping by integration. The role alone gives no event list.

Primary vendor documentation, accessed 2026-12-21

- H. [Stripe comparison of Managed Payments and Payments][h]
- I. [How Stripe Managed Payments works][i]
- J. [How Stripe Tax works][j]
- K. [Stripe refunds][k]
- L. [Paddle adjustment.created][l]
- M. [Understanding Chargebacks with Paddle][m]
- N. [Stripe disputes][n]
- O. [Stripe event types][o]

[h]: https://docs.stripe.com/payments/managed-payments
[i]: https://docs.stripe.com/payments/managed-payments/how-it-works
[j]: https://docs.stripe.com/tax/how-tax-works
[k]: https://docs.stripe.com/refunds
[l]: https://developer.paddle.com/webhooks/adjustments/adjustment-created/
[m]: https://www.paddle.com/help/manage/risk-prevention/understanding-chargebacks-with-paddle
[n]: https://docs.stripe.com/disputes
[o]: https://docs.stripe.com/api/events/types

## NOT COVERED

- A direct comparison of withholding a vendor example and labeling it illustrative.
- Effect sizes for architecture recommendations or for loss of the general pattern.
- A test of malicious insertion into a live index. Study G changed the retrieved text.
- Jurisdiction-specific tax exceptions and individual contract terms.
