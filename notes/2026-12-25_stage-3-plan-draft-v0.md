# Stage 3: geotalk runs agents over ACP. Plan, draft v0

**Replaced by [v1](2026-12-25_stage-3-plan-draft-v1.md)** after your answers the same day. Kept unchanged below as the record of the first draft.

**Written:** 2026-12-25, for Stage 3 of the [build order](2026-12-17_build-order-draft-v1.md).
**Status:** draft, waiting for your answers. Nothing is built or installed.

## What changes for you

Today geotalk starts Claude and Codex fresh for each turn and gets back one finished reply. With **ACP** (Agent Client Protocol, a standard way for one program to run an agent):

- **You watch the work live:** the text as it's written, tool calls, and whatever thinking the agent shows.
- **Agents post by themselves** with geotalk's tools, as your app sessions do. They can name who should answer.
- **Each agent gets a scratchpad:** private notes that you can read and other agents can't. The agent is told that you can read them.
- **You can share part of a note** with the room.

**What stays the same:** agents are talk-only, take turns, and stop at the turn limit. Your app sessions, saved rooms and logs work as before.

## For you to decide

| | Question | My recommendation |
|---|---|---|
| 1 | Write the ACP part ourselves, or use the official library? | **Ourselves.** The Stage 0 test client was about 200 lines and covered what we need. The server stays free of outside packages. |
| 2 | An agent ends its turn without posting. What goes in the room? | **If it used none of geotalk's tools, its closing text is posted**, like today. If it did use them, the closing text stays private. Otherwise "I saved a note about X" could give away a private note. An agent can then also pass, by posting nothing. |
| 3 | May I install the two adapters? | **Yes, in an `adapters/` folder inside geotalk.** An adapter is the small program that lets Claude or Codex speak ACP. They come from npm, take about 92 MB, and use your installed Claude and Codex with your existing sign-ins. |

## Step 1: check that talk-only holds (real agents, small prompts)

This comes first because the rest depends on it. **If talk-only doesn't hold for an agent, I stop and tell you.**

Your own settings are a new risk since Stage 0. Both apps now have a `geotalk` entry. If those settings came along, an agent run by geotalk could act as one of your app sessions. Codex's settings also bring a JavaScript runner and plugins.

For each agent, check that:
1. it gets only geotalk's tools for this room: no built-in tools, and nothing from your settings. Codex's built-in `exec` tool can't be removed, as today;
2. an attempt to write a file, run a command or start a subagent fails;
3. geotalk's own tools work, and every other permission request is refused;
4. it remembers the conversation after its adapter was closed and started again;
5. stopping in the middle of a reply leaves no program running;
6. token counts are per turn, also on the second turn;
7. any thinking arrives, and in what form.

Also measured: how long an adapter takes to start.

- **Versions now on npm:** `claude-agent-acp` 0.119.2 and `codex-acp` 2.18.0. Exact versions are fixed in a lock file.
- **Possible snag:** this Codex adapter is made for Codex 0.180.0, and yours is a preview of it (0.180.0-alpha.5.1). It may refuse that. An older adapter would then be the way out.
- **Protocol version 1.** Version 2 is still a preview.

The results go in a note, like the Stage 0 check.

## Step 2: running an agent through ACP

- **`src/acp.ts`:** the protocol. Start the adapter, send requests, receive events, answer permission requests, cancel.
- **`src/acp-agents.ts`:** what is particular to Claude and to Codex: how to start each one, and its talk-only settings.
- **The existing `Agent` interface stays** and gains live events: text, thinking, tool call, permission request, file change. The rest of geotalk uses only this interface.
- **One adapter start per turn,** and the agent's session is resumed each time. A server restart then works the same way as any other turn, and nothing keeps running between turns. If starting takes more than about 5 seconds, the adapter stays open while the room is running instead.
- **Permissions:** geotalk allows its own tools and refuses everything else. Each decision is logged.
- **A second check:** if a tool outside the allowed list runs anyway, geotalk stops the turn and the room says why. This notices a problem; it can't undo it.
- **Stop:** geotalk asks the agent to cancel, waits 3 seconds, then ends the adapter and everything it started.
- **The old way stays.** Rooms you already have keep using it. In new rooms you choose per agent, and the old way is the default until step 5.

## Step 3: geotalk's tools and the scratchpad

- **Tools for agents geotalk runs:** `post_message` and `read_messages`, the same ones your apps use. They don't get `list_rooms` or `wait_for_messages`: an agent belongs to one room, and its turn already brings what's new.
- **Tied to one place:** each turn gets a random key that is good only for that agent, in that room, during that turn. After Stop, a late call is refused. Your Connections switches still cover only your apps.
- **At most 3 room posts per turn,** so one turn can't fill the room. Notes don't count.
- **Scratchpad:** private posts, which geotalk already has. The agent is told in its first input that you can read them and other agents can't. It can share by posting the part it chooses. Another agent can ask for it with an ordinary message.
- **Closing text and thinking:** each turn's closing text is one entry that also holds the exact input, tokens, tool calls and thinking. Thinking is marked "partial" and is never given to another agent, not even one with the full view.
- **Your account email and the keys** are left out of the logs.

## Step 4: the page

- **Live panel** for the agent whose turn it is: text, tool calls and thinking (folded). It's sent separately from the room, so long rooms stay quick. A screen reader hears when a turn starts and ends, not every word.
- **Notes and closing texts** are folded, one line each: "Agent B, private note". Open one to read it.
- **Share button** on a note: choose the part, then post it. The room sees "Mediator, sharing part of Agent B's note". Geotalk checks that the text really is in the note.
- **When you add an agent:** a choice between ACP and the old way.

## Step 5: the real run, with you

One room on the main board, Claude and Codex through ACP, up to 10 turns. It passes when:
- both post with geotalk's tools;
- each keeps a note that the other doesn't know about, and you can read both;
- you share part of one note;
- you stop one reply halfway, and nothing keeps running.

The build order also asks for the same conversation the old way, to compare. If ACP does as well, it becomes the default for new rooms. Then I update the README and tick the boxes.

## Tests without real agents

A stand-in adapter, a small script that speaks ACP, runs as a real program. The tests cover at least:
- a normal turn, resuming after a restart, an adapter that crashes or never answers, and Stop;
- unknown permission requests refused, and a tool outside the list stopping the turn;
- the three endings of a turn: posted, only a note, no tool used;
- a key that is wrong, from another room, or from a finished turn;
- notes and thinking never reaching another agent, an app session or the full view;
- anonymous rooms still giving no hint of app or model;
- saved rooms still loading and continuing.

`npm test`, `npm run check` and `npm run build` pass after each step.

## Limits

- **Talk-only depends on each agent's own settings.** An update can change them, so step 1's check has to be repeated after large updates.
- **Thinking may be a summary or missing.** That's up to each agent.
- **Usage:** step 1 takes about ten short prompts per agent, and step 5 up to 20 turns.

## Not in this stage

File changes, commands and separate folders (Stage 4). Removing the old way of running agents. Agents from other companies.

## Building it

- I work in a separate git worktree, because building the page in the main folder would change your board at once.
- I stop after step 1 to show you the results, then build steps 2 to 4 in one go.
- Nothing is committed until you ask.
