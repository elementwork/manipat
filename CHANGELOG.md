# Changelog

## 0.2.0 — audit-fix series (2026-12-30)

Breaking release. The six audit-fix batches and re-audit leftovers changed
generation semantics incompatibly with 0.1.0, so the 0.x minor version
bumps and the canonical question schema becomes **2**
(`QUESTION_SCHEMA_VERSION` in `@manipat/core`).

- Every generated question now carries `engineVersion: "0.2.0"`,
  `schemaVersion: 2`, and mandatory `metadata.difficultyComponents`.
  Batch manifests and exam-HTML manifests record both versions.
- **Stored questions must be regenerated.** Artifacts from engine 0.1.0
  (no `schemaVersion`, possibly no `difficultyComponents`, superseded
  cube `paintingConvention: "exposed-except-bottom"`) are legacy: all six
  category validators reject them with an `engine-version` failure and a
  readable regenerate reason; CLI `validate` exits 5 with a note.
- Highlights since 0.1.0: leak/hardening fixes, independent
  solvers/validators for all six categories, exact geometry engine,
  completed question-type vocabulary (patterns, cylinders/holes,
  partial/peel-back folds, half-holes, floating cubes), difficulty-band
  rebuild with distractor-similarity control and a 32-cube cap, semantic
  dedup and transactional batch generation, readable goldens, angle
  arm-length independence, stripped `--solutions none` student export
  (answers/seed/answer-bearing `data-*` removed; `key`/`full` embed
  canonical data), seed-free default output filename,
  floating-cube underside painting (only the ground-resting bottom is
  unpainted; edge/corner-only cube connections are illegal), semantic
  TFE distractors, dedup relaxation switches for low-difficulty
  saturation, cube figures carrying up to four questions, aperture
  4/4 single-parameter distractor sets at bands 4-5, and batch stats
  exposing aperture similarity-band fallback count/rate.

- Full retest 2026-12-30 after the leftover series merged (PR #21):
  build/lint pass, 55 test files / 341 tests pass, 3,600 sampled
  questions (six categories × bands 1/3/5 × 200) all validate with
  exactly one solver solution, three 90-question sets validate 90/90,
  cross-batch dedup residual 0, and `--solutions none` output contains
  no answer/seed/mutation data.

## 0.1.0

Initial deterministic DAT PAT question generator (six categories).
