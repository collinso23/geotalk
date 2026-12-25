# A fake model shows what an agent program really sends

- **Date:** 2026-12-25
- **Source:** a test on 2026-12-25, described in [Adapters from npm, or our own library?](../2026-12-25_adapters-or-own-library.md). Claude Code 2.1.340 and Codex 0.180.0-alpha.5.1 ran with invented settings against a small program on the same computer that answered in place of the model.
- **What happened:** the stand-in received each program's complete request: the system prompt, the tool list and the messages. That showed things the programs' own output doesn't:
  - Codex named the user's personal skills and included a personal instructions file, although its settings file was switched off.
  - Claude Code ran an automatic command (a hook) from the user's settings, although all its tools were off.

  It used no tokens and no sign-in, and one run took about two seconds. A control run without the protecting options was needed: one trap (Claude's personal `CLAUDE.md`) didn't show up even there, so its absence in the protected run proved nothing.
- **Why it might matter for Geo:** Geo treats context as part of an experiment, and the part an agent program adds by itself is usually invisible. This could record it exactly for each program version, before an experiment starts. The limit: a real model or service may get a different tool list, so it doesn't replace a look at a real run.
