# Balance tuning log

History of promoted balance changes (see [balance-workflow.md](balance-workflow.md) for the tuning workflow).

| Date | Label / Git SHA | Hypothesis | Parameter changes | Baseline / Candidate reports | Scorecard & anomalies | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-01 | `c370c31` (initial pass) | Tone down overpowered special tiles and chokepoints; lift regular city rents to strengthen core city play | `city.rentRatios` `[0.1, 0.25, 0.5, 1]` → `[0.15, 0.4, 0.8, 1.5]`; `invest.prices.choke` `1500` → `2000`; `invest.chokeTolls` `[200, 300, 400, 500]` → `[100, 150, 200, 250]`; `special.hongKongRates` `[0.05, 0.1, 0.15]` → `[0.03, 0.05, 0.07]`; `special.zurichBonuses` `[100, 200, 300]` → `[50, 100, 150]`; `special.rioBonuses` `[200, 500, 1000]` → `[150, 300, 450]` | Pre-workflow pass (no archived JSON) | — | Promoted to `main` |
