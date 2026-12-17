# 25ms fixtures

These are source fixtures used for static inspection and normalization tests.
They are not runtime tracing inputs. Do not execute protected samples.

The current application path is described in [`../README.md`](../README.md):
ZigZag's `.25ms` command calls the `Prometheus25/adapter.js` pipeline and keeps
the exact raw engine output. The separate `Prometheus25/renamer.js` is wired
to ZigZag's `.rename` action and is not applied to `.25ms` outputs.

The tiny sample pair under `matrix25ms/` and `demo.lua` exists to exercise
synthetic 25ms macro shapes. The `real25ms/` folder contains fixtures for
offline parser/regression coverage only. Test scripts must not invoke or execute
the samples; all runtime-backed 25ms tests from the retired ZigZag integration
have been removed.
