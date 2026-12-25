# Another session can write to a running agent, and nothing shows it

- **Date:** 2026-12-25
- **Source:** a test on 2026-12-25 with Claude Code 2.1.340 and Codex 0.180.0-alpha.5.1, against a [fake model](2026-12-25_fake-model-shows-hidden-context.md) and with invented settings. Claude's side is documented: [Message your other Claude Code sessions](https://code.claude.com/docs/en/cross-session-messaging).
- **What happened:**
  - Claude Code opens an inbox for every session, also for one that a program runs (`claude -p`). Other Claude sessions on the computer see it in a list and can write to it by themselves. A test message reached the model in the middle of a turn. The program's output didn't show the message, so a log of the output can't either.
  - With the setting `"crossSessionInbound": "refuse"` the message didn't arrive.
  - Codex has `codex queue`, which leaves a message for a thread. It was delivered in the thread's next turn as an extra turn that the output didn't show. I found no switch for it. The sender has to name the exact thread, and nothing does that by itself.

  It turned up by chance: a field called `messaging_socket_path` in a log.
- **Why it might matter for Geo:** if an experiment depends on what an agent was told, the log of its output isn't proof that nothing else reached it. The setting closes Claude's side. A test that really tries to send a message shows whether it still holds after an update.
