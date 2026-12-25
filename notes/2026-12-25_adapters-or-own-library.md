# Adapters from npm, or our own library?

**Written:** 2026-12-25, to answer your questions about the [Stage 3 plan](2026-12-25_stage-3-plan-draft-v1.md).
**What was done:** looked up public facts, and tried Claude Code and Codex against a fake model on this computer. Nothing was installed. No prompt went to a real model, and your sign-ins weren't used.

## Short answer

**Our own is worth it**, because we don't need the adapters at all. Claude Code and Codex can already do what Stage 3 needs, without anything in between.

The adapters aren't suspicious. They are widely used and made by known developers. The risk is the long chain of other people's packages behind them.

**Words used here:**
- A **package** is code by someone else that a program loads.
- **npm** is the public website that packages come from.
- An **adapter** is a small program between geotalk and an agent. It translates to ACP.

## Who uses and makes the adapters

| | Claude adapter | Codex adapter |
|---|---|---|
| Downloads, December 17 to 23 | 1.8 million | 1.3 million |
| npm accounts that can publish it | 2 | the same 2 |
| Who they are | Both list Zed, a code-editor company, as their employer | the same |
| People who contributed code | 100 or more | 50 or more |
| Commits by the most active person | 45% | 18% |
| Packages it brings, itself included | 103 | 24 |
| Normal releases in the last 30 days | 12 | 9 |
| Age of the version we would install | 3 days | 1 day |
| Known flaws today (`npm audit`) | 0 | 0 |

- **Downloads aren't people.** Every automatic build counts again. I found no number for people.
- **Both together bring 118 different packages.** 176 npm accounts can publish a new version of at least one of them.
- **Good signs:** the adapters are published with proof of which source code they were built from, and none of the packages runs a script while installing.

## Have such packages been attacked?

Yes, often in the last 18 months. The usual way: someone takes over a trusted developer's account or build system, and publishes a bad version under the trusted name.

- **August 2025, Nx:** bad versions were online for about 5 hours. They started the victim's own Claude Code with its permission checks off, to search for secrets. ([Snyk](https://snyk.io/blog/weaponizing-ai-coding-agents-for-malware-in-the-nx-malicious-package))
- **September 2025, "Shai-Hulud":** a program that spreads by itself got into more than 500 packages. ([CISA](https://www.cisa.gov/news-events/alerts/2025/09/23/widespread-supply-chain-compromise-impacting-npm-ecosystem), the US cyber security agency)
- **September 2025, `debug`:** version 4.4.2 was malicious. **`debug` is one of the packages the Claude adapter brings.** Today's version has no known flaw. ([OSV](https://osv.dev/vulnerability/MAL-2025-46974))
- **August 2026, `keyv`:** one developer's account was taken over, and at least 444 packages were infected. ([Aikido](https://www.aikido.dev/blog/keyv-and-friends-compromised-in-npm-supply-chain-attack))

Being popular doesn't protect a package. An adapter would also run with your rights, on a computer where Claude and Codex are signed in.

## What speaks for the adapters

- **The risk can be made small.** With exact versions fixed, an attack reaches us only if we install a bad version. Waiting two weeks before taking a new one helps too.
- **Others do the upkeep.** When Claude or Codex changes, the adapters' makers adjust them. Many users find the bugs.
- **ACP fits agents from other companies.** We don't plan any.

If you wanted agents from several companies, I would recommend the adapters.

## Can geotalk do it directly? What I tried

Claude Code 2.1.340 and Codex 0.180.0-alpha.5.1 ran for real, but talked to a **fake model**: a small program on this computer that plays the model's part. It asked for forbidden things on purpose. The settings were invented and contained traps, such as a `geotalk` entry like yours.

| Check | Claude Code | Codex |
|---|---|---|
| Tools it got | Only those from geotalk's test server, and a placeholder that does nothing | geotalk's two, plus the built-in ones it always has (see the README) |
| Write a file, run a command, start a subagent | All refused | All refused |
| The `geotalk` entry from the user's settings | Didn't come along | Didn't come along |
| geotalk's own tool | Worked | Worked |
| A tool of ours that wasn't allowed | Refused | Not offered |
| Remembers after a restart | Yes | Yes |
| Stop in the middle of a reply | 0.2 seconds, nothing left running | 0.2 seconds, nothing left running |
| Time until the model is asked | 0.5 seconds | 0.5 seconds |
| Live output | Each finished piece, or word by word | Each finished piece |

- **The test can detect a leak.** Without the protecting options, Claude wrote the file and ran the command, and both programs loaded the `geotalk` entry.
- **An option that doesn't exist makes both programs refuse to start.** So if an update removes one, we notice at once.
- **Codex has a second mode** (`app-server`) that is live word by word. It has no option to leave out your settings file. I could only switch entries off one by one, by name.

## Found along the way

These are about how geotalk runs agents **today**:

- **Claude:** commands that your settings start automatically (hooks) also run for geotalk's agents. `--setting-sources ""` stops that.
- **Codex:** it is told the names of your personal skills. `skills.include_instructions=false` stops that.
- **Codex:** it reads personal instructions from `~/.codex/AGENTS.md`. I found no setting that stops this. You don't have that file now.

## Limits of this evidence

- **A fake model isn't the real one.** Codex decides by model which tools to offer, and that list can change online. So a short check with the real agents is still needed.
- **Claude's personal instructions (`CLAUDE.md`):** my test didn't show them even without protection, so it proves nothing about them. You don't have that file now.
- **The package numbers are from December 25, 2026** and change daily. The number of accounts was read from the newest version of each package.
- **The page already uses npm packages,** 23 without optional ones, to build and show it. `npm audit` found no known flaws in them. This note isn't about those.

The test scripts and their output are kept outside the repository, in the shared notes folder of these sessions, under `own-library-check`.
