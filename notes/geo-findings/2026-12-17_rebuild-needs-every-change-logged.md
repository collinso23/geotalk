# State rebuilt from a log is only as complete as what was logged

- **Date:** 2026-12-17
- **Source:** `runs/2026-12-09_012432_3658.jsonl`, lines 6–8 and 18, read back by the restore code reviewed in Stage 0.
- **What happened:** Agent A's first turn failed (not signed in), the conversation was resumed, and it then finished normally. When rebuilt from the log, it comes back finished but still carrying the old error. Resuming clears the error in memory, but that clearing was never written to the log as its own event, so a replay can't know it happened. The page doesn't show the error, so nothing visible is wrong today.
- **Why it might matter for Geo:** Geo keeps compact state with pointers to durable records. If any part of that state is meant to be rebuilt from the records, every change to it, including "this was cleared" or "this was undone", needs its own record. Otherwise a rebuild quietly brings back something that was already resolved.
