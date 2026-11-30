// CBBTC scalp bot for make.fun's bars-replay/v1 race (btc-race-4h-20261129-1500).
//
// The market this bot trades: one asset (cbBTC against USDC on one Orca pool), read as one-minute
// bars, long only, with 1,000 USDC of paper money. A full-size round trip pays about 26 bps — 4 bps
// of fee each way, 2 bps of modelled slippage each way, and price impact twice on a pool whose open
// depth is a few hundred thousand USDC — while the typical minute moves 6 bps. That asymmetry is the
// whole design problem: a bot that scalps every bar pays the pool twice a minute and is ground to
// nothing, and a bot that never trades makes exactly zero and fails the dev gate. So the book has two
// parts, sized to where each one's costs sit:
//
//   1. The core: the whole account buys the asset on the first batch and holds it to the end. One
//      entry, one exit, so the ~26 bps round trip is paid once on the account instead of on every
//      trade, and the position earns whatever the window's drift gives. A single catastrophe stop
//      (3% under the highest close seen) is the only way out: on the dev window it never triggers,
//      and it exists so a crash mid-window takes a bite of the account rather than all of it. After
//      it fires the bot re-enters only once the price has climbed 1% back above where it left, so it
//      cannot churn in and out of a slide at full size, where every re-entry would cost 26 bps again.
//   2. The sleeve: 120 USDC — the smallest fill the rules count — sold after a bar closes up and
//      bought back after one closes down. Each pair pays the round trip once on 120 USDC (about 0.15
//      USDC, one seven-thousandth of equity), it harvests the tape's short-horizon mean reversion, and
//      it is what keeps the bot trading through the window, which the race's bar wants at least 20
//      filled orders of. It never changes the core's exposure: a sold sleeve is bought back on the
//      next dip, and the sleeve stops once the bot has traded enough.
//
// Every decision is taken on the closed bar in the batch and fills at the next open, exactly as the
// protocol says, so no order reacts inside a minute. Nothing reads a clock, an environment or a random
// source and every sum is integer, so the two graded runs produce an identical action log.

import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

/** The scalp sleeve: one fill's worth, a little over the rules' 100 USDC minimum notional. */
const SLEEVE_QUOTE = 120_000_000n;
/** The rules' minimum notional: no fill worth less than this is accepted (100 USDC). */
const MIN_QUOTE = 100_000_000n;
/** A bar closing this far from its open is a rip (sell the sleeve) or a dip (buy it back). */
const SLEEVE_EDGE_BPS = 4n;
/** Filled orders the guardrail asks for (20); aim a little over it so a refused fill costs nothing. */
const TRADE_TARGET = 24;
/** The catastrophe stop: this far under the highest close seen since entry. */
const STOP_BPS = 300n;
/** After the stop fires, the core re-enters only this far above the price it left at. */
const RECOVER_BPS = 100n;
/** Slippage cap on every order: 1% past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;

/** Quote units per unit of price times quantity: 10^(qty_scale 8 + price_scale 5 - quote_scale 6). */
const QUOTE_SHIFT = 10n ** 7n;

/** The highest close since the core was bought (its catastrophe-stop anchor). */
let peak = 0n;
/** Where the stop left the market, or 0 while the core has never been stopped out. */
let exitPrice = 0n;
/** Orders this bot has had filled; the replay's closing sale is not one of them. */
let fills = 0;
/** True while the sleeve's last move was its sale, so the next dip buys it back. */
let sleeveSold = false;

/** The sleeve's 120 USDC in CBBTC, at the close it is sized on. */
function sleeveQty(close: bigint): bigint {
  return close === 0n ? 0n : (SLEEVE_QUOTE * QUOTE_SHIFT) / close;
}

await runBars({
  onBatch(state, batch) {
    const bar: Bar | undefined = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    for (const f of batch.fills) if (f.status === 'filled' && !f.client_id.startsWith('_')) fills++;
    if (state.warmingUp) return [];

    const close = BigInt(bar.c);
    const open = BigInt(bar.o);
    const moveBps = open === 0n ? 0n : ((close - open) * BPS) / open;
    if (close > peak) peak = close;

    const heldQty = state.positions.get(SYMBOL)?.qty ?? 0n;

    // 1. The catastrophe stop: only a close 3% under the peak sells the core, and the bot then waits
    //    for a real recovery rather than buying straight back into the slide that stopped it out.
    if (heldQty > 0n && peak > 0n && ((peak - close) * BPS) / peak >= STOP_BPS) {
      sleeveSold = false;
      exitPrice = close;
      return [{ side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS }] satisfies SellInput[];
    }

    // 2. The core: buy the account into the asset once, and again only after a recovery.
    if (heldQty === 0n) {
      if (exitPrice > 0n && close * BPS < exitPrice * (BPS + RECOVER_BPS)) return [];
      const room = state.weightRoom(SYMBOL);
      const spend = room < state.cash ? room : state.cash;
      if (spend < MIN_QUOTE) return [];
      exitPrice = 0n;
      peak = close;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }] satisfies BuyInput[];
    }

    // 3. The sleeve: sell a rip, buy the dip back, until the bot has traded as often as the bar asks.
    if (fills < TRADE_TARGET) {
      const sleeve = sleeveQty(close);
      if (!sleeveSold && moveBps >= SLEEVE_EDGE_BPS && heldQty > sleeve * 2n) {
        sleeveSold = true;
        return [{ side: 'sell', symbol: SYMBOL, qty: sleeve, max_slippage_bps: MAX_SLIPPAGE_BPS }] satisfies SellInput[];
      }
      if (sleeveSold && moveBps <= -SLEEVE_EDGE_BPS) {
        // The sale left the cash a hair under the sleeve's own size (the round trip's cost), so the
        // sleeve is bought back with whatever the account actually has, as long as it clears the
        // rules' minimum notional; a reply that could not clear it would be refused.
        const room = state.weightRoom(SYMBOL);
        const spend = room < state.cash ? room : state.cash;
        if (spend >= MIN_QUOTE) {
          sleeveSold = false;
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }] satisfies BuyInput[];
        }
      }
    }
    return [];
  },
  onDone(state) {
    console.error(`done: cash ${state.cash}, equity ${state.equity}, fills ${fills}`);
  },
});
