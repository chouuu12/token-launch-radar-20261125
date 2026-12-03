# Token Launch Radar v2

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/chouuu12/token-launch-radar-20261125/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/chouuu12/token-launch-radar-20261125/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Entry 2 for the [make.fun "Build the best token launch radar" bounty](https://make.fun/competitions/token-radar-01) (`token-radar-01`).

## What it does

`main.ts` (Node 22, standard library only) reads the sealed DefiLlama snapshot
(`input/snapshot.json`, 758 protocols as of 2026-11-14), fits the value model on the
snapshot's own token-having peers, ranks every rankable pre-token protocol by fitted
implied value, prices a costed farm plan for each row, and writes the board, the
dashboard data, the dashboard, the screenshots and the judge's dossier.

## The model

- **Fitted value, not a guessed constant.** On the 128 protocols whose token already
  trades, ordinary least squares fits
  `log10(market cap) = a + b·log10(TVL) + c·growth + d·age_years`.
  The fit is tested twice held-out (a deterministic slug split, then older-listed
  trains newer-listed walk-forward) and against a shuffled-target noise control that
  must explain ~nothing. A pre-token protocol's implied value is its fitted market cap.
- **Launch odds from the peers' record.** Each category's token rate and each age
  bucket's token rate, both shrunk toward the global rate, combined in log-odds.
  Expected value is implied value × launch odds.
- **Costed farm verdicts.** Capital by TVL tier, gas by first chain, a weekly
  qualifying action for the whole hold window, and a per-farmer payout from an assumed
  7.5% airdrop pool shared across TVL / $5,000 estimated farmers. Verdict FARM / WATCH /
  SKIP is net dollars per hour of the farmer's time.
- **Every protocol accounted for.** 198 pre-token rows ranked, 416 live-token protocols
  set aside with their market caps, 144 pre-token protocols set aside with a reason —
  all 758 in the snapshot.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json
```

## Layout

- `main.ts` — the whole program: snapshot parsing, the fitted model, odds, farm
  economics, board, dashboard data and dossier.
- `vendor/makefun-board.ts` — make.fun's dossier library, byte for byte from the kit.
- `dashboard/` — the static page (no network): `index.html`, `app.css`, `app.js`.
- `screenshots/` — board, detail view and filtered view.
