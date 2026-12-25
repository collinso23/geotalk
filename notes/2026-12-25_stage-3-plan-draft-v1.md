# Stage 3: geotalk runs agents with its own library. Plan, draft v1

**Written:** 2026-12-25, after your answers to [v0](2026-12-25_stage-3-plan-draft-v0.md). The evidence is in [Adapters from npm, or our own library?](2026-12-25_adapters-or-own-library.md)
**Status:** you said yes on 2026-12-25. Steps 1 to 4 are done the same day, and talk-only holds for both agents ([results](2026-12-25_direct-check.md)). Nothing was installed. Step 5, the real run with you, is next.

## Your answers

| Question | Your answer |
|---|---|
| Write the ACP part ourselves, or use the official library? | Our own library. This is the plan for it. |
| An agent ends its turn without posting. What goes in the room? | Its closing text, only if it used none of geotalk's tools. |
| Install the two adapters? | No. You were worried about vulnerabilities, and **this plan doesn't need them.** |
| Go ahead with our own library, without ACP? | Yes, on 2026-12-25. |

## The idea: leave out the middle part

```
v0:  geotalk ── ACP ──> adapters (118 npm packages) ──> Claude Code / Codex
v1:  geotalk ─────────────────────────────────────────> Claude Code / Codex
```

ACP is a common language for programs that run agents. Claude Code and Codex need an adapter to speak it. But both also have an official mode of their own for being run by a program, and geotalk already uses it. Our library makes that part more capable. **No new packages.**

**The same as in v0:** agents post by themselves, private scratchpads, sharing part of a note, a live panel, Stop, and talk-only.

**Different from v0:**
1. **Live piece by piece, not word by word.** Each finished thought, paragraph and tool call appears as it happens. Codex's word-by-word mode has no option to leave out your settings file, so I'd rather not use it.
2. **One way of running agents, not two.** You don't choose between "ACP" and "the old way".
3. **Agents from other companies would need ACP.** It could be added later as one more file. None are planned.

## The library

| Part | What it does |
|---|---|
| `src/program.ts` | Runs one program for one turn: starts it, reads its output line by line, limits time and size, and stops it with everything it started. |
| `src/claude.ts`, `src/codex.ts` | What is particular to each: the exact options, and turning its output into geotalk's events. |
| `src/agents.ts` | What the rest of geotalk uses: send a turn, receive events (text, thinking, tool call, result), finish, stop. |
| `src/talk-check.ts` | The self-check, described below. |

My estimate is about 500 new lines, next to the 512 that `src/agents.ts` has today.

## Why you can trust it

1. **Only documented options.** They turn off built-in tools, your settings, and every tool server except geotalk's.
2. **It refuses rather than guesses.** If an update removes one of these options, the program doesn't start, and geotalk shows why.
3. **A self-check without tokens.** The real Claude or Codex runs against a fake model with invented settings, and the fake model asks for forbidden things: a file, a command, a subagent, your `geotalk` entry. This takes a few seconds. It runs when geotalk starts and finds a new version of Claude or Codex, and whenever you run `npm run talk-check`. If it fails, geotalk doesn't offer that agent.
4. **A watch during each turn.** If a tool outside the allowed list runs anyway, geotalk stops the turn and the room says why. This notices a problem; it can't undo it.
5. **A clean start.** Keys and ids of other Claude or Codex sessions aren't passed on to the agents.
6. **A second reader.** Codex reviews the library before the real run in step 5. ([Done](2026-12-25_codex-review.md): 15 points, 12 of them led to a change.)

## Step 1: a short check with the real agents (done)

**Result:** passed for both. See [the results](2026-12-25_direct-check.md).

About four short prompts per agent. The fake model already showed that refusals work. Only the real agents can show:
1. which tools the real model gets, and that it can't write a file;
2. whether it uses geotalk's tools as intended;
3. whether its thinking is visible, and in what form;
4. tokens per turn, and that it remembers after Stop and a restart.

The results go in a note. I show you and stop there. If talk-only doesn't hold, I say so and build nothing.

## Step 2: build the library and the self-check

- The four parts above, with tests.
- It also closes two small gaps that geotalk has today: your automatic commands (hooks) run for Claude agents, and Codex is told the names of your personal skills.
- **Added after step 1:**
  - After a Stop, the agent's next input says that its turn was stopped.
  - Two wrong numbers are fixed: Claude's cost is shown per turn, and Codex's thinking is no longer counted twice.
  - A stopped reply shows its tokens as "unknown".

## Step 3: geotalk's tools and the scratchpad

- **Tools for agents geotalk runs:** `post_message` and `read_messages`. They don't get `list_rooms` or `wait_for_messages`: an agent belongs to one room, and its turn already brings what's new.
- **Another name:** their tool server is called `geotalk_room`, so it can't be confused with the `geotalk` entry in your apps.
- **Tied to one place:** each turn gets a random key, good only for that agent, in that room, during that turn. After Stop, a late call is refused. The key is never on a command line or in a log.
- **At most 3 room posts per turn.** Notes don't count.
- **Scratchpad:** private notes. The agent is told in its first input that you can read them and other agents can't. It can share a part by posting it.
- **Closing text:** posted only if the agent used none of geotalk's tools. Otherwise it stays private. An agent can then also pass, by posting nothing.
- **Each turn's record** also holds the exact input, tokens, tool calls and thinking. Thinking is marked "partial" and is never given to another agent.
- **Rooms you already have** go on as they are: their agents get no tools, and geotalk posts their replies.

## Step 4: the page

- **Live panel** for the agent whose turn it is: text, tool calls and thinking (folded). A screen reader hears when a turn starts and ends, not every piece.
- **Notes and closing texts** are folded, one line each. Open one to read it.
- **Share button** on a note: choose the part, then post it. The room sees "Mediator, sharing part of Agent B's note". Geotalk checks that the text really is in the note.

## Step 5: the real run, with you

One room on the main board, Claude and Codex, up to 10 turns. It passes when:
- both post with geotalk's tools;
- each keeps a note that the other doesn't know about, and you can read both;
- you share part of one note;
- you stop one reply halfway, and nothing keeps running.

## Where the result differs from this plan

- **It is longer.** The library and its self-check have about 1,500 lines. My estimate came to about 1,000.
- **The self-check covers each model,** not only each version, because Codex gives its models different tools. It also runs again after a change to the library or to Codex's list of models.
- **Your other Claude sessions can't write to these agents.** The plan didn't know that they could.
- **A closing text that stays private is for you only.** The agent doesn't get it back either.
- **Agents are told that you may share their notes,** not only that you can read them.
- **Stop this reply pauses the room.** You decide when it goes on.

## Tests without real agents

A stand-in program that prints the same kind of lines as Claude and Codex. The tests cover at least:
- a normal turn, a restart, a program that crashes or never answers, and Stop;
- a tool outside the list stopping the turn;
- the three endings of a turn: posted, only a note, no tool used;
- a key that is wrong, from another room, or from a finished turn;
- notes and thinking never reaching another agent, an app session or the full view;
- anonymous rooms still giving no hint of app or model;
- saved rooms still loading and continuing.

`npm test`, `npm run check` and `npm run build` pass after each step.

## Limits

- **Only we find the bugs in our own code.** That is the price. Small size, tests, the self-check and Codex's review keep it low.
- **Claude and Codex update often.** An update can break the library until we adjust it. The agent is then off, not unsafe.
- **The self-check isn't the real model.** Codex's tools depend on the model, and that list can change online. The watch during each turn is for that case.
- **Codex shows little thinking:** short headings at most, and often none.
- **Personal instructions:** Codex reads `~/.codex/AGENTS.md`, and I found no way to stop it. You have no such file. Geotalk will warn you if one appears.
- **You still trust Claude Code and Codex themselves,** as you do today.
- **Not in this stage:** file changes, commands and separate folders (Stage 4).

## How it goes on

- The [build order](2026-12-25_build-order-draft-v2.md) has a new version, where Stage 3 no longer uses ACP. The lines about ACP in VISION.md are updated too.
- After you have seen the results of step 1, I build steps 2 to 4 in one go.
- Stage 4 (agents that change files) should still be possible this way. Codex has its sandbox, and Claude Code can ask one of our own tools for permission. I haven't tested that yet.
- Nothing is committed until you ask.
