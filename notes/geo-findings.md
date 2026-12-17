# Findings for Geo

**Started:** 2026-12-17. Rule 9 of [build order v1](2026-12-17_build-order-draft-v1.md).

GeoTalk is an experiment, and some of what it shows could improve Geo (`GAME_DEV/geo`). Those observations are written down so they can be reviewed later instead of being lost in logs and chat.

## One file per finding

Each finding is its own file in [geo-findings/](geo-findings/), named `YYYY-MM-DD_short-topic.md`. To review one, open only that file.

Keeping them apart has two purposes:
- Working on one finding doesn't mean loading all the others into an agent's context.
- Old findings don't color the reading of a new one.

This file only explains the format, and it doesn't list the findings: to see them, list the folder.

## What each finding contains

- **Date** it was noticed.
- **Source:** where it came from: a run log in `runs/` (with line numbers), a note in `notes/`, or a discussion (with its date).
- **What happened:** the observation itself, kept to what the source shows.
- **Why it might matter for Geo:** a suggestion to weigh, not a conclusion.

A finding isn't rewritten after the fact. A later finding can correct an earlier one by linking to its file.
