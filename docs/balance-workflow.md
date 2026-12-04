# Balance tuning workflow

1. **Capture a baseline.** Keep the seed and run settings fixed across each comparison.

   ```sh
   npm run balance -- --profile quick --seed 1 --label baseline --out /tmp/aw-balance/baseline
   ```

2. **Write a candidate overlay.** Put only the fields you want to change in a JSON overlay (schema mirrors `DEFAULT_BALANCE` in `src/shared/balance.ts`). For example, save `{"city":{"rentRatios":[0.1,0.25,0.5,1.2]}}` as `/tmp/aw-balance/rent.json` and `{"economy":{"startCash":22000}}` as `/tmp/aw-balance/liquidity.json`. Include every level when replacing a tuple. For a one-off run, pass inline JSON with `--override '{"economy":{"startCash":22000}}'`. Use `--params`, `--sweep`, or `--override` one at a time.

3. **Screen quickly.** Run a single candidate or a common-seed sweep against the baseline. Check the parameter diff, scorecard regressions, and tile or subsystem anomalies.

   ```sh
   npm run balance -- --profile quick --seed 1 --params /tmp/aw-balance/rent.json --vs /tmp/aw-balance/baseline/balance.json --out /tmp/aw-balance/quick-rent
   npm run balance -- --profile quick --seed 1 --sweep /tmp/aw-balance/rent.json,/tmp/aw-balance/liquidity.json --vs /tmp/aw-balance/baseline/balance.json --out /tmp/aw-balance/screening
   ```

4. **Confirm the finalist.** Compare matching confirm suites and review the scorecards in `summary.md` and the combined `diff.md`. The standard suite includes four-player balance, `balance-3p`, and meta. The full suite adds two-player balance and the skill ladder. Add `--mode endless` to both suite runs to compare last-survivor pacing. Suites default to limited mode.

   ```sh
   npm run balance -- --profile confirm --seed 1 --suite standard --label confirm-baseline --out /tmp/aw-balance/confirm-baseline
   npm run balance -- --profile confirm --seed 1 --suite standard --label confirm-rent --params /tmp/aw-balance/rent.json --vs /tmp/aw-balance/confirm-baseline --out /tmp/aw-balance/confirm-rent
   ```

5. **Promote and log.** Apply the accepted values to `DEFAULT_BALANCE` in `src/shared/balance.ts`, rerun the suite against the confirmed candidate to verify “No balance parameter changes.”, and append an entry to [balance-log.md](balance-log.md).

   ```sh
   npm run balance -- --profile confirm --seed 1 --suite standard --label promoted --vs /tmp/aw-balance/confirm-rent --out /tmp/aw-balance/promoted
   ```
