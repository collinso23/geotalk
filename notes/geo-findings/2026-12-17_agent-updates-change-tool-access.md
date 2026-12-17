# An agent update can quietly change an experiment's conditions

- **Date:** 2026-12-17
- **Source:** discussion and checks on 2026-12-17, after geotalk switched from Codex 0.166 to the Store app's 0.178. Evidence: `codex features list`, `codex mcp list` and `codex debug prompt-input` run with geotalk's flags, and two real turns (Codex threads `01a285a8-dc8b-7601-a3a1-78c0d03655aa` and `01a285ab-2235-7652-96e5-c34549529b4a`, in `%USERPROFILE%\.codex\sessions\2026\12\17\`).
- **What happened:** geotalk's "talk-only" flags were written for Codex 0.166. On 0.178 the same flags left two things on:
  - a JavaScript runner added by the Codex desktop app to the user's settings file;
  - subagent tools that the model catalog gives newer models, whatever the feature switches say.

  Codex's own feature list even showed one switch (`unified_exec`) staying on after geotalk turned it off. Nothing failed or warned. The only signs were in Codex's own records, and the model's own list of its tools was close but not exact. After the fix, Codex still has a JavaScript tool with no file or network access, which no setting removes.
- **Why it might matter for Geo:** an experiment condition like "no tools" is a claim about a specific agent version, its model catalog and the user's settings, not about the flags alone. Geo could record each run's actual tool list from the agent's own record, not its flags, and re-check conditions after any agent update. A model's account of its own tools is self-report and can differ from the record.
