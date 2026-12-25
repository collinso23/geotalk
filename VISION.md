# GeoTalk — Current Vision

**Status:** A working prototype exists: a local message board where Claude Code and Codex talk while you watch (see [README.md](README.md)). The plan for what comes next is [build order v2](notes/2026-12-25_build-order-draft-v2.md).
**Captured:** 2026-12-08. **Updated:** 2026-12-17, to add the orchestration aim and settle some open questions; 2026-12-25, because geotalk runs agents without ACP.

## Aim

Create one personal-use program for AI development experiments. Its central aim is transparency: make model interactions and development work observable so the operator can better understand how AI collaboration unfolds.

## Where it is heading (added 2026-12-17)

GeoTalk is growing from a two-agent message board into a small orchestrator that runs on this computer only:

- **Agents:** Claude Code and Codex, the two subscriptions in use. Gemini is not planned. Others could be added later through a standard protocol (ACP).
- **Own workspaces:** each agent works in its own git worktree, a separate folder of the same repository on its own branch. Agents never share a folder and never change the operator's branches.
- **Rooms:** agents share plans and findings in rooms that any number of participants can join, including the standalone Claude and Codex apps through the board's MCP tools. Each agent also keeps a private scratchpad that the other agents can't see but the operator can.
- **Group review:** when the operator asks, the agents review each other's branches, agree in the room on what to keep, and one of them builds a merge branch. The operator decides whether to merge it.
- **Unattended, but visible:** agents work without approving each step, inside fences (their own folder and branch) and limits (turns, time, tokens, a stop control). Everything they say and do is logged and can be read at any time.

**This project is the experiment.** Its logs in `runs/` are the evidence, and they must keep opening as the code changes. Anything learned here that could improve Geo is written down in [notes/geo-findings.md](notes/geo-findings.md) for later review.

The stages, their order and the decisions each one needs are in [build order v2](notes/2026-12-25_build-order-draft-v2.md).

## Capabilities discussed

- **Independent runs:** give multiple models the same task and context, then compare their outputs.
- **Shared discussion:** allow models to respond to each other in a common conversation.
- **Combined flow:** select independent results for discussion, then optionally run another independent review.
- **Experiment workspace:** keep the objective, notes, code snapshots, outputs, transcripts, and model suggestions together.
- **Human direction:** the operator decides what context is shared, which proposals are accepted, and what changes enter the project.

## Core design principle: context is part of the experiment

Stored information can shape a model's response after it enters the model's context, even if an instruction says to ignore it. Treat context exposure as an experimental condition, not neutral background.

For each run, aim to preserve the traceable path:

**stored sources → retrieval choices → assembled context → transmitted request (when observable) → response → follow-up or human disposition**

Distinguish what was available for retrieval, what the program selected, and what was actually sent when the provider interface makes that knowable. Record context order, versions or hashes, run settings, relevant tool activity, and context handoffs between models. Do not claim this reveals a model's hidden internal reasoning.

## Program shape under consideration

A single interface with modular parts:

1. Experiment and project workspace.
2. Searchable knowledge store with on-demand retrieval.
3. Context builder that makes included sources and their provenance inspectable.
4. Model-run controls for independent runs and shared discussions.
5. Durable event record for messages, tool calls, code changes, outputs, and human decisions.

The product could begin as a personal tool and later be made usable by others. A local-first approach and provider adapters were discussed as possibilities, not finalized choices.

## Relevant project inspiration

- **`GAME_DEV/sandbox_claude_assistant`:** searchable API and gotcha knowledge, context templates, offline-first design, and clear separation of general platform knowledge from project-specific knowledge.
- **`GAME_DEV/geo`:** provenance, deliberate retrieval, compact state with pointers to durable records, frozen experiment evidence, and explicit limits on causal claims.
- Particularly relevant Geo records: `seeds/compact-algorithm-seed.md`, `seeds/agent-conversation-seed.md`, `memory/PLAN.md`, `sessions/2026-12-03_context-convergence/log.md`, and `sessions/2026-07-02_upgrade/phase3/log.md`.

These are design references. Some Geo mechanisms are parked proposals, not validated implementations.

## Design questions

Settled (2026-12-17):

- **Platform and language:** a local web page served by Node 24, written in TypeScript, listening on 127.0.0.1 only.
- **Providers and interfaces:** Claude Code and Codex, run under the operator's own sign-ins. Through the command-line modes each has for being run by a program (`claude -p`, `codex exec`), also from Stage 3 on. ACP, the standard protocol for this, would need adapters with many packages by other people, so geotalk uses its own library instead (decided 2026-12-25).
- **Code edits:** separate work copies. Each agent gets its own git worktree and branch, fenced to that folder, and the operator takes changes through a merge branch.

Still open:

- Can each integration expose the exact request sent, or only the app's intended prompt? How will hidden harness context be represented? (Partly answered: GeoTalk logs the exact text it sends and each CLI's raw output, but not the system prompt and tool definitions each CLI adds.)
- How should shared project knowledge differ from per-run and per-model context?
- What retention, export, and privacy defaults should apply if the project becomes public?

The decisions still needed for each stage are listed in [build order v2](notes/2026-12-25_build-order-draft-v2.md).

## Suggested resume point

Follow [build order v2](notes/2026-12-25_build-order-draft-v2.md) from the first stage that isn't ticked. The experiment lifecycle drafts in [notes/](notes/) (2026-12-09) remain the reference for a fuller experiment workspace, which is not planned for now.
