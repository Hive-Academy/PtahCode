# Follow-ups after review

Two small items stay open. Neither blocks this change.

1. The run does not report a failed start when the first write to the
   process input throws, or when the output limit is reached before the
   first valid frame. The run still ends with an error. The only effect is
   that the runtime choice is kept for one more run.
2. An abort that arrives during the launch does not stop the process at
   once. The run ends at its time limit or at the next check.
