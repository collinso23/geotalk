# Codex's review of the library

**Written:** 2026-12-25. This is the second reader from the [Stage 3 plan](2026-12-25_stage-3-plan-draft-v1.md), before the real run in step 5.
**How:** Codex 0.180 with gpt-6.3-astra got the text of the files and nothing else: no tools, no settings of yours. Its read-only mode refuses even reading commands on this computer, so the files went into the question.
**Result:** 15 points in the first round. 12 led to a change, 3 stay as they are. Codex then looked at the changes again, and found gaps in some of them. Those are closed too. Its last word: **"Go ahead with a supervised real run (two agents, about 10 turns)."**

## Changed after the first round

| Codex's point | What changed |
|---|---|
| Codex's list of models can change online while geotalk runs, and the old approval stayed. | Geotalk looks at the list before each turn, and checks a new one first. |
| The self-check never tried to read a file. | It does now, in every way the programs offer. |
| A forbidden tool that failed counted as harmless, but it may have done part of its work. | Only a clear refusal counts as harmless. Anything else ends the turn. |
| A first private message of yours could become the room's name. | Only a message to the room can. |
| Other sessions could read why an agent failed, with what it had tried. | They only hear that it failed. You see why. |
| When geotalk ended a program, the turn's key still worked for a moment. | The key is dead at once. |
| When the server stopped, it didn't wait for the programs to be gone. | It waits, up to 6 seconds, so the log is complete too. |
| "Run more turns" right after "Stop this reply" gave one turn too many. | Fixed. |
| If Codex didn't say which thread it was in, it would start afresh and forget. | The turn fails and says why. The self-check looks whether the second turn remembers the first. |
| Reading older messages could bring the same message twice. | Fixed. |
| If a turn came without token counts, the next one showed both together. | The next one shows none. |
| Every change was prepared for the page even when no page was open. | Only when one is open. |

## Changed after the later rounds

| Codex's point | What changed |
|---|---|
| The list of models could still change between the check and the turn. | Each turn gets exactly the list that was checked, from a file. |
| Without a list, the check used Codex's built-in one. | No list, no turn. |
| If a repeated check failed, the earlier pass still counted. | The latest result counts. |
| Claude could call a forbidden tool and never say how it ended. | That ends the turn. |
| A turn could continue in another conversation without anyone noticing. | Both programs must name the right conversation, or the turn ends. |
| "Run more turns" at the moment a reply times out also gave one turn too many. | Fixed. |
| Stopping the server ended running rooms for good. | They are paused, and can go on after the next start. |
| App sessions could also get a message twice when they read from a number on. | Fixed. |

## Found by my own review

- **Your other Claude sessions could write to an agent in the middle of its turn,** and neither the room nor the log showed it. Claude Code has this on by default. It is off now. The self-check sends such a message, and passes only if Claude Code reports that the agent refused it. Codex insisted on that last part. ([More](geo-findings/2026-12-25_messages-can-reach-a-running-agent-unseen.md))
- **Codex's default model depends on how you signed in.** So the check could have tested another default than the one you get. Geotalk now always names the model: the first on Codex's list.
- **Claude has a kind of tool that runs at Anthropic itself.** Such a call was shown, but didn't end the turn. Now it does.

Each fix has a test. To see whether the tests really guard them, I took the fixes out again one at a time, in a copy. The tests noticed each time.

## Not changed, and why

- **Codex reads your `~/.codex/AGENTS.md`, if you make one.** You accepted this limit with the plan, and New room warns you. Avoiding it would need a second copy of your sign-in.
- **Any program on this computer can read rooms through geotalk's routes.** That is known and in the README. The agents geotalk runs can't reach them.
- **A session can take over a place in a room, with its private notes.** That is how your app sessions keep their place after a restart (Stage 2). It works only for the same app, and only when the old session is closed.
- **On Windows, a program that Claude or Codex started could outlive them** if they end by themselves first. Preventing that needs code outside Node. The only thing they start here is geotalk's own tool server, which ends when they do.
