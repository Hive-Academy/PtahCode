# Review of the fix batches (TASK_2026_2549_3549)

This is a summary of an independent review of `9a45a85a81..44d737f99d`.
The reviewer read the source diff. No tests or builds ran in that review.

## Result

No Critical or Major defect. One Medium defect, fixed after the review.

| Item                                          | Commit                 | Result |
| --------------------------------------------- | ---------------------- | ------ |
| Sub-agent stops only its own shell processes  | 5d2268fb6b             | PASS   |
| Saved Unsloth key stays with its address      | 2857557f6d             | PASS   |
| No shell token for Unsloth                    | e06427f561             | PASS   |
| Hidden custom provider entries stay           | e7a9ea6307             | PASS   |
| Child worktree real-path check before writes  | 54024b30ee             | PASS   |
| No SDK query after a stop                     | a52767cf02, 2e0136a4f2 | PASS   |
| No message at a level above a pending change  | ded28256af             | PASS   |
| No stop of a Pi answer on a partial key match | 44d737f99d             | PASS   |

## Medium defect, fixed

A message that resumed a finished Ptah CLI lane had no stop check.
2e0136a4f2 adds the check with a regression test.
The coordinator read that diff. It had no second independent review at this point.

## Minor notes

- One save that changes the Unsloth key and address together can bind the key to the old address.
  The next read then refuses the key.
- Two processes that write the key at the same time can leave a binding that refuses the key.
- A refused change to a higher permission level costs one message, which the user must send again.
