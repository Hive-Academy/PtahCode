# Make the schedule date test independent of the current year

`cron-format.spec.ts` compared a fixed date in 2026 with the format for the
current year. `formatTime` uses the real clock, so the test failed on `main`
and on every pull request from 1 January 2027.

The application code is correct: a date of another year shows its year. The
spec now fixes the clock, and a new case covers the change of the year.
