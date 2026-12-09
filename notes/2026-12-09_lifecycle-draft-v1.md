# Lifecycle draft v1: after reading

**Written:** 2026-12-09, after the reading in [2026-12-09_reading-log.md](2026-12-09_reading-log.md).
**Baseline:** [2026-12-09_lifecycle-draft-v0.md](2026-12-09_lifecycle-draft-v0.md) (SHA-256 `9D8357D0…E2BD67`).
**Status:** discussion draft. VISION.md is unchanged.

## Tags and source key

Each item is tagged **Unchanged**, **Changed**, **New**, **Weakened**, or **Inference** (my reasoning from a named source, which the source doesn't say itself).

| Key | File (under `C:\Users\orion\GAME_DEV\`) |
|---|---|
| V | `geotalk\VISION.md` |
| MP | `geo\memory\PLAN.md` |
| CA | `geo\seeds\compact-algorithm-seed.md` |
| AC | `geo\seeds\agent-conversation-seed.md` |
| P3 | `geo\sessions\2026-07-02_upgrade\phase3\log.md` |
| CC | `geo\sessions\2026-12-03_context-convergence\log.md` |
| AU | `geo\geo\auditor.md` |
| CO | `geo\geo\coordinator.md` |
| ER | `geo\experiments\README.md` |
| PR / CS / RE | `geo\experiments\2026-06-14_effectiveness-pilot\` preregistration / comparison-spec / result |
| AP | `geo\sessions\2026-06-30_corroborate\analysis\2026-07-02_apparatus.md` (partial read) |
| SD / SP | `sandbox_claude_assistant\DESIGN.md` / `PLAN.md` |

---

## Headline changes

1. **Geo already has this lifecycle, and it's stricter than v0.** Geo's coordinator file defines seven steps: capture → live or late assessment → initial log → independent audits → post-freeze verification and comparison → human review → evidence update (CO:34–70). A real two-model experiment ran through it end to end (RE:3–7). v0 matched its outline without my having seen it. v1 takes over the rigor v0 lacked, mostly in steps 8–10.
2. **GeoTalk overlaps with a Geo tool that was planned but never built.** Draft A was "a `tooling/` python package + small JS/HTML UI on a JSON data contract, so an experiment's audits/comparison/disposition become machine objects and the walkthrough is a UI" (AP:35–36). No `geo\tooling\` folder exists (reading log S6). *Inference:* GeoTalk could be that tool, generalized, or deliberately kept separate from it. That's your call (question 1).
3. **"Exact" was too strong.** Even a direct API call has an unobservable server-side chat template, and SDKs can inject defaults silently (AC:146–147, :195). Geo had already corrected the same overclaim in its own record (AC:72–77).

---

## The lifecycle, v1

### 1. Create
- Goal, question, success criteria, project snapshot hash. **Unchanged** (from V:15, :59).
- Add **what result would count against your expectation**, and **the evidence level you're aiming for** (exploratory vs. a claim you'd stand behind). **New.** Source: PR:10, :43–51.

### 2. Preregister (was "Plan conditions")
- Models, settings, and context conditions locked before runs. **Unchanged** in intent.
- The task spec is frozen with its hash in a **separate sidecar file**, never inside the file itself. **New.** Source: PR:65–67.
- Record model, exact version, interface, settings, tool access, and instruction comparability. **Changed** (v0 said "model IDs, parameters"). Source: PR:68–69.
- Run order randomized and recorded. Run IDs are neutral and don't reveal the condition. **New.** Source: PR:70–72, :110–112.
- **Interaction policy:** what you may say during a run. Only preregistered clarifications, no hints or rescues, and any asymmetry recorded. **New.** Source: PR:96–106.
- **Declared failure handling:** refusal, empty output, an unexpected tool call, the context ceiling as a declared stop, and sampling nondeterminism. **New.** Source: AC:45–48.
- Amendments before the freeze are allowed and logged. After the freeze, deviations go in the result record, never as edits to the frozen spec. **New.** Source: PR:12–14, RE:68–71.

### 3. Retrieve
- Store version, query or manual pick, candidates, kept and dropped. **Unchanged** (from V:26).
- Every retrieved item carries a **tier tag**: general/shared knowledge vs. project knowledge vs. per-run material. The tiers are never mixed, and the source is cited. **New.** Source: SD:29–35. *Inference:* this answers V:53.
- Every knowledge entry carries **confidence, when it was confirmed, when it was last verified, and who confirmed it**. A wrong entry is worse than none. **New.** Source: SD:373–392.
- Load policy per source: always, by condition, or never auto-loaded. **New.** Source: SD:205–214.
- **Auto-loaded harness context** (memory files, project instruction files) is recorded as a source, because it enters context silently. **New.** Source: P3:193–202.

### 4. Assemble
- Ordered pieces, version hashes, final hash, your approval. **Unchanged.**
- Prefer **leaving things out and adding a pointer** over paraphrasing. Any summary or filter is a logged transformation with before and after hashes, because paraphrase is "where mutation creeps." **Changed** (v0 recorded "any cutting or summarizing" as if it were neutral). Source: CA:34–41.
- Text sanitizing (like the sandbox's injection filter) is a transformation too, and has to be logged. **Inference** from SD:274–277 against AC:24 (R1).
- Approval must be explicit. An ambiguous "proceed" or a clarifying remark is not approval. **New.** Source: P3:50–51, AU:18–19.

### 5. Send
- Request, tools offered, time. **Unchanged.**
- Observability levels revised:
  - **wire-logged:** the raw HTTP payload is captured.
  - **SDK-mediated:** you have to check the wire to confirm it matches.
  - **intended only:** an agent harness adds context you can't see.

  All three carry a standing note that the provider's server-side template is never observable. **Changed / Weakened** (v0's "exact"). Source: AC:146–147, :195, :72–77.
- Record the **requested** model ID. **New** (see step 6).

### 6. Receive
- Raw response, stop reason, tokens, tool calls as separate events. **Unchanged.**
- Record **requested vs. reported model** and flag any mismatch. A checker in Geo once ran on the wrong model because the override "didn't take." **Changed.** Source: P3:116–118, :133–135.
- Replay means re-feeding the logged bytes. Identical outputs aren't expected, and divergence is recorded. **New.** Source: AC:45–46, :198.

### 7. Hand off
- A link from the source event to the target context. **Unchanged.**
- Handoffs run through a **declared relay policy**: pass-through, constant prod, or scripted schedule, with no judgment in the relay. **New.** Source: AC:65–66, :117, :189.
- Labels like "Response A/B" are text the relay injects, so they're part of the declared policy, not neutral. **Inference** from AC:114, :157.
- Record whether participants are the **same model family or different families**. **New.** Source: AC:16–17, CO:20–25.

### 8. Compare (split into three)
- **8a. Independent review (optional).** Fresh-context reviewers get the raw outputs, a fixed rubric, and neutral labels, with the condition and other reviews hidden. Each raw review is frozen. Agreement from the same model family counts for less than agreement across families. **New.** Source: CO:48–53, PR:114–115, :185–190, AU:70–71.
- **8b. Cold human score.** You score before model identities or AI reviews are revealed. Anything after the reveal is "informed", never "blind". **Changed** (v0 only recorded "whether blind"). Source: CO:62–66, PR:168–169.
- **8c. Alignment.** Items are matched by verbatim quote. Unmatched items are kept ("never dropped, never smoothed"). No interpretation happens at this step. **New.** Source: CS:6–16.
- Four judgments kept separate: **claims** (supported / qualified / contested / incorrect / unverifiable), **process**, **protocol compliance**, and **cost** (measured, no estimates). No composite score. **New.** Source: AU:61–66, PR:119, :171–179.

### 9. Decide
- Decision, reason, and change linked back to its source event. **Unchanged.**
- Every item is marked **accepted, modified, or rejected, with a reason**. **Changed** (v0 had accept / reject / change). Source: CO:62–66.
- Resulting changes carry **originator / generator / author-of-record** fields. **New.** Source: AU:94–98.
- Outcome claims are checked against evidence, ranked: verified artifact > tool result visible in the transcript > the model's own narration. A missing artifact means **unverifiable, not failed**. **New.** Source: CO:56–61.

### 10. Freeze and result
- Evidence made read-only, plus a statement of what can't be concluded. **Unchanged** in intent. **Now confirmed firsthand** (v0 had it secondhand via V:43).
- Raw records are never overwritten; corrections go in the result. Failed or interrupted runs are **kept and labeled**, never silently re-run. **New.** Source: ER:26, PR:212, RE:19–52.
- The result states its bounds: N, same-family limits, condition leakage, a favorable task. Null and adverse results are kept. **New.** Source: RE:123–133, ER:55–56.
- The frozen copy can't contain the freeze step itself, so that is recorded separately. **New.** Source: P3:186–189.

### Cross-cutting (new)
- **The app is a non-independent coordinator.** GeoTalk, and any AI helping to build contexts, should keep its discretion small and log every discretionary choice. **New.** Source: CO:3–4, :78–86. *Inference:* this session's reading log is a small example.
- **Self-report isn't a trace.** A model's account of what influenced it is self-report. Mechanisms are inferences. Only an access trace shows what was actually read. **New.** Source: CC:26, :36; AU:55–56.

---

## What happened to v0's two observations

- **"Steps 3–6 are one repeating unit; the core record is small."** The design is **unchanged**. It's **weakened as an idea**, though: it is event sourcing plus a materialized view, which Geo already named as a known result (CA:26–28).
- **"Use direct API calls first."** **Unchanged**, and Geo reached the same conclusion (AC:31–35). **Caveat:** that seed was itself written by Claude-family models (AC:12–17), so this is agreement among Claude outputs, not independent confirmation.

## Questions, revised

1. **GeoTalk vs. Geo's tooling track. (New, replaces v0's invented example.)** Is GeoTalk meant to be Geo's unbuilt Draft A (AP:35–36), generalized? Or is it a separate tool that only borrows ideas? If it's the former, a natural first experiment is Geo's owed "fair-ground" Pilot 2 (RE:126–127). Note that AP:166–167 warns against letting tooling work displace that pilot.
2. **Labels in handoffs. (Changed.)** Geo gives reviewers neutral labels (PR:114) and uses pure pass-through between talking models (AC:189). Should GeoTalk discussions carry any labels at all, given that each label is injected text?
3. **Where you approve. (Unchanged)**, with the added rule that approval must be explicit.
4. **A cold reviewer when you're the only person. (New.)** Geo's pilot had to drop its cold human score because the operator had watched collection (PR:21–23). GeoTalk has the same problem. Is being blind to *which model wrote what* enough, or do you want a different arrangement?

---

## Before/after summary

Counted over the 42 lifecycle bullets (steps 1–10 plus cross-cutting), one primary tag each:

| Tag | Count |
|---|---|
| Unchanged | 9 (every step except 8 kept its v0 core) |
| Changed | 6 (one of them, step 5's observability levels, is also Weakened) |
| New | 25 |
| Inference | 2 |

Outside the lifecycle: v0's two observations were both kept, and one was weakened as an idea. Of the four questions, 2 are new, 1 changed, and 1 unchanged.

Steps 1–7 mostly gained recording detail. Steps 8–10 changed shape the most: one "compare" step became three sub-steps, and "decide" and "freeze" gained explicit status rules. The biggest changes in framing are the headline items: Geo's existing lifecycle, the unbuilt tool overlap, and the weaker meaning of "exact."

## Caveat

The tags and citations are my reconstruction of why v1 differs from v0, not a readout of my internal process (AU:55–56; CC:26). I read everything before writing v1, so where two sources make the same point I cite the most direct one, and I can't separate how much each file contributed. Order effects (PLAN.md first, Geo before sandbox) aren't separable either. The access trace is reliable: the reading log and this session's tool calls show exactly what I read. Which file caused which change is less certain.
