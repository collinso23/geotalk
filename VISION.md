# GeoTalk — Current Vision

**Status:** Discussion notes; no implementation has started.
**Captured:** 2026-12-08

## Aim

Create one personal-use program for AI development experimentss. Its central aim is transparency: make model interactions and development work observable so the operator can better understand how AI collaboration unfolds.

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

## Open design questions

- Which platform and language should the first version use?
- Which model providers and interfaces should it support?
- Can each integration expose the exact request sent, or only the app's intended prompt? How will hidden harness context be represented?
- How should shared project knowledge differ from per-run and per-model context?
- What controls should govern model code edits: discussion only, separate work copies, or proposed patches for human review?
- What retention, export, and privacy defaults should apply if the project becomes public?

## Suggested resume point

Continue by defining one end-to-end experiment lifecycle—from creating an experiment, through retrieval and model runs, to comparison and human disposition—and identify which information must be recorded at each step. Keep the design discussion separate from implementation until the workflow is clear.
