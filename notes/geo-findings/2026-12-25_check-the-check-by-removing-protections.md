# To trust a check, take each protection away and see whether it notices

- **Date:** 2026-12-25
- **Source:** building geotalk's self-check on 2026-12-25, described in [the direct check](../2026-12-25_direct-check.md) under "Does the self-check notice a gap?". The self-check runs Claude Code and Codex against a fake model that asks for forbidden things. It follows [A fake model shows what an agent program really sends](2026-12-25_fake-model-shows-hidden-context.md).
- **What happened:** the first version of the self-check passed everything. Then one protection at a time was removed in a copy, 17 in all, and the check ran on each copy. That showed gaps in the check itself:
  - It didn't notice web search or the names of personal skills, because the test used a made-up provider and searched for the wrong text.
  - The trap with a personal `CLAUDE.md` could never have worked: Claude Code reads no such file inside the temp folder, where the test ran. This is why it didn't show up in the earlier test either.

  After the fixes, 13 of the 17 removals were noticed. The other 4 changed nothing, because a second protection still held.
- **Why it might matter for Geo:** a check that has only ever passed says little. Removing the thing it guards is a control run: it shows that the check can fail, and which protections overlap. The same could be done for any rule or test in Geo that is supposed to catch something. The limit: it only covers the removals someone thought of.
