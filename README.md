# cbbtc-scalp-bot

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/g3mbok/cbbtc-scalp-bot/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/g3mbok/cbbtc-scalp-bot/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

An entry in make.fun's *BTC scalp race on 1-minute bars*: a bot that trades Coinbase Wrapped BTC
(cbBTC) against USDC, minute by minute, in a replay of one Orca Whirlpool's on-chain prices, starting
with 1,000 USDC of paper money.

## Why it trades the way it does

A full-size round trip on this pool pays about 26 bps — 4 bps of fee each way, 2 bps of modelled
slippage each way, and price impact twice against a pool a few hundred thousand USDC deep — while the
typical one-minute bar moves 6 bps. Scalping every minute therefore loses the fee twice a minute, and
a bot that never trades makes exactly zero and fails the dev gate. The book is split in two:

- **The core** buys the asset with the whole account on the first batch and holds it, so the round
  trip is paid once on the account rather than on every trade. A 3% catastrophe stop under the
  highest close seen is the only exit, and after it fires the bot waits for a 1% recovery before it
  re-enters, so it cannot churn in and out of a slide at full size.
- **The sleeve** is 120 USDC — the smallest fill the rules count — sold after a bar closes up and
  bought back after one closes down. It pays the round trip once on 120 USDC instead of 1,000, it
  earns the tape's short-horizon mean reversion, and it keeps the bot above the race's bar of 20
  filled orders.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` on stdin and stdout; `vendor/makefun-bars.ts` is the
competition's byte-for-byte SDK shim, which owns the line protocol and the account state. Grade it on
the published dev window with the kit's own harness:

```sh
node cli/makefun.mjs grade-local --kit . --bot ../cbbtc-scalp-bot --driver process
```

## License

MIT. See [LICENSE](LICENSE).
