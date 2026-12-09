# Lifecycle draft v0: baseline before reading

**Frozen:** 2026-12-09, before reading any Geo or sandbox_claude_assistant files.
**Inputs at the time of writing:** `geotalk/VISION.md`, an empty Claude memory folder for this project, and Claude's general knowledge.
**Body below:** Claude's reply from the session, word for word. Only this header was added.

---

I read [VISION.md](VISION.md). We stopped at defining one complete experiment lifecycle, from creating an experiment to your final decision, and listing what has to be recorded at each step. Here's a first draft for you to react to.

## Draft lifecycle

| # | Step | What happens | What must be recorded |
|---|------|--------------|-----------------------|
| 1 | **Create** | You state the goal, the question, and what "better" means. | Experiment ID, goal text with its version, success criteria, project snapshot hash |
| 2 | **Plan conditions** | You choose the models, their settings, and what context each one gets. | Model IDs, parameters, condition definitions. These are locked before any run starts. |
| 3 | **Retrieve** | Candidate sources are pulled from the knowledge store. | Store or index version, the search query or your manual pick, the candidates returned and their scores, and what was kept or dropped and by whom |
| 4 | **Assemble** | The context is built in order. | Each piece's source ID and version hash, any cutting or summarizing, the final hash, and your approval |
| 5 | **Send** | The provider connector makes the call. | The request itself, its **observability level** (exact, intended only, or unknown), the tools offered, the time |
| 6 | **Receive** | The response and any tool calls come back. | Raw response, the model version the provider reports, why it stopped, token counts, and each tool call and result as a separate event |
| 7 | **Hand off** (optional) | One run's output goes into another model's context. | A link from the source event to the target context, and whether the author was named |
| 8 | **Compare** | You review the results side by side. | Your notes and scores, and whether the review was blind |
| 9 | **Decide** | You accept, reject, or change proposals. | The decision and your reason, and any resulting change linked back to the event it came from |
| 10 | **Freeze** | The experiment closes. | The evidence is made read-only, plus a summary that states what can't be concluded from it |

## Two things the draft shows

**Steps 3–6 are one unit that repeats.** An independent run is that unit done N times with the same context. A shared discussion is the same unit done in sequence, where retrieval also pulls earlier responses from the event record. So step 7 is really just retrieval, and tool calls loop back the same way. That means the core record is small: **Source → Context → Call → Event**, plus a **Decision** record. Comparing and discussing are then ways of putting those units together, not separate systems.

**This answers part of the "hidden harness context" question.** Calling a provider's API directly lets you see the exact request sent. Agent tools like Claude Code or Codex CLI add their own system prompts and tools that you can't fully see. My recommendation: **the first version uses direct API calls only**, so step 5 is always "exact." Add agent tools later and label them "intended only," so the transparency claim stays honest from the start.

## Questions to settle next

1. **A concrete first experiment.** For example: give 2–3 models the same small bug fix from one of your projects, compare their patches, run one round where they critique each other, then you pick one. Is that the kind of thing you want to learn from, or do you have a different first case in mind?
2. **Naming authors in handoffs.** When model B reads model A's answer, should B know it came from model A? Since the author's name is itself context, my default would be anonymous labels ("Response A/B") with naming as an option you can turn on.
3. **Where you approve.** Do you approve the assembled context (step 4) before every call, or only the first call in a run, with later calls built automatically and recorded?

Once we agree on the lifecycle, I can write it into VISION.md as its own section, still separate from implementation.
