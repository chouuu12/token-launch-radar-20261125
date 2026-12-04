# Token Launch Radar v3 — validated, fitted, ranked

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/chouuu12/token-launch-radar-20261125/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/chouuu12/token-launch-radar-20261125/reward.svg)](https://make.fun/c/token-radar-01)

Entry 3 for make.fun's [Build the best token launch radar](https://make.fun/c/token-radar-01) bounty ($1,325 in USDC).

## What it does

A validation-first token launch radar. It reads the sealed DefiLlama snapshot (758 protocols), fits its value model on the protocols whose token already trades, validates every term out of sample before trusting it, and ranks the genuine launch candidates by fitted implied value — each with concrete farm steps.

## The model

`log(market cap / TVL) = b0 + b1 · growth + b2 · log(age) + b3 · log(TVL)`, fitted by OLS on the 95 live-token protocols with a known listing date. The size term is the one that earns its keep (correlation −0.47 with the multiple, t ≈ −4.9); growth and age are fitted too and reported with their standard errors, even though they barely predict. The target is winsorized at log ±2 so one 400× outlier cannot dominate the fit.

Validation, all computed from the snapshot and shown in the dashboard:

- In-sample R² 0.217
- Held-out split-half (hash): 0.121 / −0.005
- Held-out split-half (listing cohort): 0.157 / 0.172
- Walk-forward refits: 0.140 / −0.010
- Placebo (shuffled target) R² 0.035

## The board

198 launch candidates ranked by fitted implied value, covering all 40 watchlist protocols. 144 protocols are set aside with their fitted value still shown — wrapped, staked or bridged products of a token that already trades, versioned copies, or exchanges, under the snapshot's own watchlist rule — and 24 live-token protocols are shown apart with their market values, never mixed into the ranking.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22, standard library only. The program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` to the output directory, and nothing into its own repository directory. Two runs write the same bytes.

## License

MIT
