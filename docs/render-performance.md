# Measuring renderer changes

Use `npm run perf -- --help` to list scenarios and switches. The CLI probes the local Vite server and checks its checkout. When no server is running, add `--serve` for a temporary one. Run browser measurements one at a time and use the same Chrome, viewport and power conditions for both sides.

## Start with gameplay

```sh
npm run shots -- --tiles=hong-kong,las-vegas --lv=2 --hours=12,18,0 --size=1600x900 --vs --expect=same
npm run perf -- --profile=quick --frames=120 --warmup=32 --repeats=3 --gpu=0 --vs --out=/tmp/aw-perf/cpu
npm run perf -- --scenarios=hk-night-live,lv-night-live,overview-night --frames=150 --warmup=50 --repeats=3 --gpu-passes=0 --vs --out=/tmp/aw-perf/gpu
```

Tile shots default to the in-game focus camera. Inspect `max|Δ|` in the table or `compare[].stat.max` in the JSON when checking exact equivalence. The default noise tolerance can accept a small number of changed pixels. For lift and construction, the following shot list captures intermediate poses and then moves selection to the adjacent plot.

```sh
npm run shots -- --list='[{"name":"lift","tile":13,"select":true,"step":0.03,"hour":0},{"name":"upgrade","tile":14,"select":true,"setlot":{"owner":1,"level":3},"step":0.12,"hour":0}]' --size=1600x900 --vs --expect=same --out=/tmp/aw-shots/motion
```

The performance CLI writes `perf.md` and `perf.json` in the output directory. `--vs` compares against HEAD, or pass `--vs=<ref>`. Check a small win with `--baseline-first` to reverse run order. Use `--cmp=/path/to/perf.json` to reuse an earlier sample with matching scenario IDs and settings.

- **CPU submit** measures the rendering pipeline. World advancement and camera setup have separate timings. `--gpu=0` disables timer queries while retaining draw, upload and CPU counters.
- **GPU** uses asynchronous timer queries when supported. Check resolved frame counts. ANGLE Metal can give several pass queries the same command-buffer span. Use `--gpu-passes=0` for whole-frame timing and avoid adding pass times. If GPU timings exceed frame intervals, cross-check with `--vsync` for normal display pacing and a frozen `--draw-batch` for throughput. Treat GPU deltas as changes in reported duration. On this backend a resolved query can still overstate wall time.
- **Geometry** counts unique attribute and index arrays in the source scene. It excludes renderer proxies, textures and driver allocations. Uploads count data passed through WebGL buffer and texture upload calls.
- **Repeats** keep one representative run, selected by median GPU P50 when available, then CPU P50, then frame interval. Check the P50 spread and the range of P95 frame intervals before interpreting small changes. The JSON keeps each run's P95 in `noise.frameP95ByRunMs`. The HUD reuses one paused room within a scenario. Separate sessions can have different bot moves.
- **Transitions** in `--profile=full` exercise camera movement, dusk and upgrades. Run `--scenarios=dusk-to-night --repeats=1` on its own to observe the first prewarm. Earlier night scenes can prime the caches. The default 90 frames compress 80 seconds of game time into a stress run. Use `--frames=4800 --vsync --gpu=0` to approximate the original pacing at 60 Hz. Check `summary.peakCpuFrame` for the busiest CPU submission and its matching stage timings, uploads and volume counters. Its zero-based `sampleIndex` excludes warmup frames. Comparison rows also retain the maximum CPU submission, P99 and maximum frame intervals, and total texture bytes from each version. Compare peaks across multiple independent runs of the same length.

For a shorter cold start, `dusk-prewarm` covers just the ten seconds around the first volume work and lamp activation. Start a fresh invocation for each measurement. With a 60 Hz display cadence its default 600 frames preserve the game's day length. Compare the sample index and `peakCpuFrame.volume` across cold starts to distinguish a repeated first-use cost from an unrelated spike.

```sh
npm run perf -- --scenarios=dusk-prewarm --warmup=32 --vsync --gpu=0 --vs --out=/tmp/aw-perf/first-light
```

## Isolate a cost

```sh
npm run perf -- --tiles=hong-kong,las-vegas --hours=0 --frozen --gpu=0 --repeats=5 --draw-batch=40 --sweep=tileBatches,localOcclusion --out=/tmp/aw-perf/focus
npm run perf -- --scenarios=overview-night-frozen --gpu=0 --repeats=5 --draw-batch=40 --sweep=tileBatches --out=/tmp/aw-perf/board
```

`--sweep` turns off one enabled feature at a time and alternates run order. Some features share work, so their individual savings can overlap. `--draw-batch=N` adds a separate frozen measurement outside the profiler. A one-pixel readback drains prior work, then a second readback completes the N draws. The result includes CPU submission and GPU completion, excludes simulation and presentation, and cannot predict displayed FPS. Use the per-run values in `summary.drawBatch.runsMs` to check consistency.

Add `--batch-hz=60` to draw the same moving scene on both versions. For example, `--frozen --draw-batch=60 --batch-hz=60` seeks to times 1/60, 2/60, …, 1 second inside the batch. This includes time-based animation and moving shadow updates. The fixed camera and game clock stay still, and no display pacing or gameplay input is simulated. The ordinary frame sample remains frozen. Compare batches with the same length and pose rate.

With GPU timing enabled, a single timer query spans all draws in each batch. The report pairs the median wall time with the GPU reading from that same run. Each entry in `summary.drawBatch.gpuRuns` records the **whole batch** query duration and wall time from query start to result retrieval, or null for a missing or disjoint reading. If a GPU query exceeds that window, the CLI warns about the affected runs. Use the synchronized wall times for throughput in that case. The batch cannot capture individual frame stalls or the GPU's idle time between refreshes.
