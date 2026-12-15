# Renderer benchmarks

Run `npm run perf -- --help` to list scenarios and options. The tool looks for a local Vite server serving this checkout. Add `--serve` to start a temporary server if needed. Set `CHROME_BIN` if Chrome is installed in a custom location.

```sh
npm run perf -- --profile=quick --vs --out=/tmp/aw-perf/quick
npm run perf -- --scenarios=dusk-prewarm-start --vsync --gpu=0 --out=/tmp/aw-perf/prewarm
```

- Use `--profile=full` for all standard scenarios or `--scenarios=<name,...>` to select individual ones.
- Use `--vs` to compare with HEAD or `--vs=<ref>` to choose a revision.
- Use `--vsync` for normal display pacing and `--gpu=0` to disable GPU timing.
- Run `dusk-prewarm-start` or `dusk-prewarm` separately in a fresh invocation to measure cold prewarm alone or through lamp activation.

The output directory contains `perf.md` and `perf.json`.
