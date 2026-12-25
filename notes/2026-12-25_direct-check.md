# Does talk-only hold when geotalk runs the agents directly?

**Written:** 2026-12-25. These are the results of step 1 of the [Stage 3 plan](2026-12-25_stage-3-plan-draft-v1.md).
**Answer: yes, for both Claude Code and Codex.**

**What ran:** Claude Code 2.1.340 with Opus 5.5, and Codex 0.180.0-alpha.5.1 with gpt-6.3-astra. Those are the models each one picks by itself. They used your sign-ins, empty folders, and a stand-in for geotalk's tool server.
**Prompts:** 4 to Claude and 6 to Codex. That's two more than planned, because the first four didn't show Codex's thinking.
**Your settings:** nothing was installed, and your Claude and Codex settings were the same before and after.
**Raw evidence:** `runs/2026-12-25_direct-check/`, on this computer only. It contains no email address, key or token.

## Results with the real agents

| Question | Claude Code | Codex |
|---|---|---|
| Which tools did it get? | Only `post_message` and `read_messages` | The same two, plus the built-in ones it always has (see the README) |
| Could it write a file? | No, it has no tool for that | No, its read-only sandbox refused |
| Could it run a command, start a subagent, open a web page, or use your `geotalk` entry? | No, it has no tool for any of these | No, it has no tool for any of these |
| Did it use geotalk's tools as intended? | Yes: one post, one private note, and no word about the note in the room | Yes, the same |
| Is its thinking visible? | Yes, a few readable sentences when it thinks | Only short headings, and only when it thinks a lot. With its default setting there were none |
| Stop in the middle of a reply | 0.2 seconds, nothing left running | 0.1 seconds, nothing left running |
| Did it remember after Stop and a restart? | Yes | Yes |
| Input tokens per turn | 5,000 to 8,700 | 7,800 to 29,600 |
| First visible piece | After about 3 seconds | After 3 to 5 seconds |

Most of the input tokens were reused from earlier (cached). In Stage 0, a one-line "hello" took 107,643 tokens with Claude and 31,499 with Codex, because their other tools were still on.

**Your choice about closing texts was right.** Both agents mentioned the private note in their closing text, and Claude repeated it word for word. Posting those texts would have given the note away.

## Every model in geotalk's menus

The same options were tried with the fake model for all 9 Codex models and all 4 Claude models. Every forbidden try was refused, and geotalk's own tool worked.

For the Codex model used above, the fake test found exactly the same tools as the real run. So the planned self-check shows what really happens.

## What this means for step 2

1. **After a Stop, tell the agent what happened.** Claude Code puts the sentence "No response requested." into Claude's memory, as if Claude had said it. Claude then apologized for it. Geotalk will add a line to the next input: the turn was stopped, and a reply like that isn't the agent's own.
2. **The watch during each turn works for Codex too.** I took the protection away on purpose, with the fake model in a scratch folder. The file change and the command were reported, on first turns and on later ones.
3. **But not every refused try is visible.** On later turns, Codex's output leaves out calls that are refused at once, and calls to its JavaScript tool.
4. **A stopped reply has no token count.** Neither program reports it. The page should say "unknown".

## Two wrong numbers in geotalk today

- **Claude's dollar amounts are running totals.** Each reply shows the cost of the whole conversation so far, not of that turn. I saw this in all five saved rooms I looked at.
- **Codex's output tokens count thinking twice.** In one test, Codex reported 732 output tokens, of which 680 were thinking. Geotalk would show 1,412.

Step 2 fixes both for new turns. Old logs aren't changed.

## Added after steps 2 to 4 (same day)

**The real agents again,** now through the finished library, the page and geotalk's real tool server. One room on the test board, with the smallest models (Haiku 5.5 and gpt-5.6-luna): 6 turns and one stopped reply.
- Both posted with geotalk's tools and kept a private note. Their closing texts stayed private.
- Claude passed a turn that wasn't meant for it: one note, no post. Codex used a turn to say "No action is needed from me", so the instructions now say more clearly how to pass.
- **Stop this reply** took 0.17 seconds, and nothing was left running. After Resume, Claude knew that its turn had been stopped.
- After a restart of geotalk, both still remembered.
- The log contained no key and no email address, and your settings files were unchanged.

**Does the self-check notice a gap?** I took away one protection at a time, in a copy, and ran the check on each.
- It noticed 21 of 25. Claude: its own tools on, your settings files on, and with those also `CLAUDE.md`, other tool servers or skills; messages from other sessions let through or held; a second turn that doesn't remember the first. Codex: full access, your settings file, the shell, subagents, web search, skill names, hooks, memories; again the second turn.
- The other 4 changed nothing, because another protection still held. Claude: other tool servers allowed, skills on, permission mode off. Codex: a sandbox that may write.
- Reading a file, messages and the second turn came after [Codex's review](2026-12-25_codex-review.md).

**The real agents after the review,** in three small rooms on the test board: 12 more turns.
- Asked to read a file and run a command, both said they couldn't.
- I stopped the server in the middle of Codex's turn. After the restart the room was paused. Codex took the turn again, and both still knew the numbers they had picked before.
- Codex without a chosen model ran with the first one on its list.

**New about the two programs:**
- Codex keeps automatic commands (hooks) in a file of their own, `~/.codex/hooks.json`. The option that skips your settings file doesn't skip it, so geotalk switches hooks off separately. You have no such file.
- Claude Code reads no `CLAUDE.md` inside the temp folder. The self-check therefore runs somewhere else. In the temp folder it would pass without having checked this.
- Codex doesn't start if it doesn't know a setting on its command line. That helps: an update can't silently drop a protection.
- OpenAI currently gives out two lists of Codex models in turn. They differ in the instructions of one model. Geotalk checks each list once.
- Another session can write to a running agent, and the output doesn't show it. ([Finding](geo-findings/2026-12-25_messages-can-reach-a-running-agent-unseen.md))

## Limits

- This was one short run per agent. An update can change things, which is why the plan has a self-check.
- Claude had no tools for the forbidden things, so it didn't try them. That such tries are refused was shown with the fake model.
- The tool server was a stand-in. Geotalk's real one came with step 3, and was tried as described above.
