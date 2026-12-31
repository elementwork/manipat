# ManipAT User Guide

ManipAT is an offline-first, deterministic generator for original DAT Perceptual Ability Test (PAT) practice material. It generates all six PAT categories, validates them mathematically, renders printable HTML/SVG exams, and can turn a generated exam into a self-contained portable study exam with answers, explanations, and optional interactive hints.

> ManipAT is an independent practice-content generator and engineering project. It is not an official DAT product and is not affiliated with the American Dental Association or any test administrator.

For architecture and implementation details, see [`DESIGN.md`](DESIGN.md). For portable-runtime internals, see [`PORTABLE_VIEWER.md`](PORTABLE_VIEWER.md). For printable answer/solution behavior, see [`SOLUTIONS.md`](SOLUTIONS.md).

---

# 1. What ManipAT Generates

| CLI category | Common name | Default full-set count | Interactive study view |
|---|---|---:|---|
| `aperture` | Apertures / Keyhole | 15 | Three.js 3D |
| `view-recognition` | TFE / View Recognition | 15 | Three.js 3D |
| `angle` | Angle Discrimination | 15 | No 3D hint; canonical 2D task |
| `paper-folding` | Paper Folding / Hole Punching | 15 | all-steps SVG + fold/unfold animation |
| `cube-counting` | Cube Counting | 15 | Three.js voxel view |
| `form-development` | Spatial Relations / Form Development | 15 | Three.js folded-solid view |

The default profile contains 15 questions per category for a **90-question PAT set**.

ManipAT now has three complementary artifacts/surfaces:

| Artifact | Command | Purpose |
|---|---|---|
| Canonical printable exam | `pnpm dat generate ...` | exam-like practice, printing/PDF |
| Development/debug viewer | `pnpm dat:view` / `pnpm dat:view:dev` | renderer/runtime debugging on localhost |
| Portable study exam | `pnpm dat:view:portable exam.html` | original exam + answers/explanations/interactive hints in one offline file |

---

# 2. Requirements and Installation

Requirements:

- Node.js 22+
- pnpm 10.x
- macOS/Linux/another Node-capable system

The repository declares pnpm `10.15.1`.

```bash
corepack enable
corepack prepare pnpm@10.15.1 --activate
pnpm install
pnpm build
```

Run the environment self-test:

```bash
pnpm dat doctor
```

`doctor` checks Node, Manifold, Three.js basics, deterministic randomness, SVG generation, write access, and the offline fetch guard.

---

# 3. Five-Minute Quick Start

Generate a complete 90-question exam:

```bash
pnpm dat generate set \
  --workers 3 \
  --seed exam-001 \
  --difficulty 3 \
  --offline \
  --solutions key \
  --output ./output/exam-001.html
```

Open it directly (`open` is macOS; on Linux use `xdg-open`):

```bash
open ./output/exam-001.html        # macOS; Linux: xdg-open ./output/exam-001.html
```

Validate every embedded question independently:

```bash
pnpm dat validate ./output/exam-001.html
```

Create the portable study version:

```bash
pnpm dat:view:portable ./output/exam-001.html
open ./output/exam-001.interactive.html
```

The portable file contains the **original exam**, not just the interactive runtime.

---

# 4. Canonical Printable Exam

`pnpm dat generate ...` writes a self-contained HTML exam containing:

- cover page;
- section directions;
- deterministic question pages;
- embedded SVG prompts/choices;
- shared Cube Counting figures where applicable;
- blank Answer Sheet;
- embedded canonical question JSON (`manipat-exam-data`; `--solutions key|full` only — the default `--solutions none` student file is stripped of answers/seeds and cannot be validated, inspected, or opened in the viewer; without `--output` files land in `./output/exam.html`, never named after the seed);
- Letter portrait print CSS;
- no external web assets.

The canonical HTML remains the authoritative scored/print artifact.

## 4.1 Student exam: answers stripped by default (`none`)

Normal generation behaves like an exam, and `none` is the default, so
`--solutions none` may be omitted:

```bash
pnpm dat generate set \
  --seed exam-001 \
  --solutions none \
  --offline \
  --output ./output/student.html
```

This is the student-facing file. The last exam page is a **blank
Answer Sheet**, not an answer key — and the stripping goes deeper than
printing: the embedded data holds only `{id, type, choiceCount}` per
question, the seed is withheld from the manifest/cover, and
answer-bearing SVG `data-*` attributes are removed. A `none` file
therefore cannot be fully validated, inspected, opened in the viewer,
or turned into a portable study exam; keep a `--solutions key|full`
export of the same seed/configuration for those workflows (see
[`SOLUTIONS.md`](SOLUTIONS.md)).

> **Warning: never name a `none` file after its seed** — seed +
> difficulty regenerates the whole answer key, so a seed in the
> filename defeats the stripping. Use a seed-free name such as
> `student.html` or `exam.html`. Without `--output`, generation writes
> `./output/exam.html` (then `exam-2.html`, …; existing files are
> never overwritten), never named after the seed. `key`/`full` files
> may keep the seed in their names: they already embed the seed and
> the answers, and must not be handed to students.

## 4.2 Printable Answer Key

```bash
pnpm dat generate set \
  --seed exam-001 \
  --solutions key \
  --offline \
  --output ./output/exam-001-key.html
```

This appends an **Answer Key** after the blank Answer Sheet.

## 4.3 Printable full solutions

```bash
pnpm dat generate set \
  --seed exam-001 \
  --solutions full \
  --offline \
  --output ./output/exam-001-solutions.html
```

This appends:

```text
Blank Answer Sheet
→ Answer Key
→ Solutions & Explanations
```

Explanations are generated from the same canonical structured data that established the answer; they are not inferred from rendered SVG pixels.

`--include-explanations` remains supported as a backward-compatible alias for `--solutions full`.

## 4.4 Answer Sheet printing

For the standard PAT-size exam (up to 90 questions), the Answer Sheet has a dedicated **single-Letter-page print layout**. The screen version can use slightly roomier spacing; print CSS compacts the row height/gaps and prevents browser print rounding from spilling the last rows onto another sheet.

Custom exams above 90 questions are not force-clipped into one page.

Recommended print settings:

1. Letter paper.
2. Scale 100% / Actual Size.
3. Disable browser headers/footers.
4. Use zero/none browser-added margins if the browser offers that choice; the document defines its own page geometry.
5. Check Print Preview before Save as PDF / physical printing.

## 4.5 Cover-page time limit (`--time-limit-minutes`)

By default the cover-page time limit is derived from the question
count at the DAT PAT pace — 90 questions / 60 minutes, i.e. 40 seconds
per question, rounded up (a 15-question section set reads 10 minutes).
Override it with a positive integer number of minutes:

```bash
pnpm dat generate set --seed exam-001 --offline --solutions key \
  --time-limit-minutes 75 --output ./output/exam-001-key.html
```

`--time-limit-minutes` only changes the printed cover-page limit; it
does not affect generation. There is no config-file field for it.

---

# 5. Generating Sets and Categories

The examples in this section (and §6/§16) omit `--solutions`, so they
produce stripped student files; their output names are therefore
deliberately **not** derived from the seed (see the warning in §4.1).
Add `--solutions key` when you need a validatable/viewable teacher
copy.

## 5.1 Default 90-question set

```bash
pnpm dat generate set \
  --workers 3 \
  --seed practice-001 \
  --difficulty 3 \
  --offline \
  --output ./output/student.html
```

## 5.2 One category

```bash
pnpm dat generate category aperture \
  --count 15 \
  --difficulty 4 \
  --seed aperture-001 \
  --offline \
  --output ./output/exam.html
```

## 5.3 Several categories

```bash
pnpm dat generate categories \
  --categories aperture,tfe,paper \
  --count 5 \
  --difficulty 3 \
  --seed mixed-001 \
  --offline \
  --output ./output/exam.html
```

## 5.4 Category aliases

| Canonical | Accepted CLI aliases |
|---|---|
| `aperture` | `aperture`, `keyhole` |
| `view-recognition` | `view-recognition`, `tfe` |
| `angle` | `angle`, `angles` |
| `paper-folding` | `paper-folding`, `paper` |
| `cube-counting` | `cube-counting`, `cubes` |
| `form-development` | `form-development`, `form` |

## 5.5 Different counts by category

Repeat `--category-count`:

```bash
pnpm dat generate categories \
  --categories aperture,tfe,angle,paper,cubes,form \
  --category-count aperture=10 \
  --category-count view-recognition=10 \
  --category-count angle=5 \
  --category-count paper-folding=5 \
  --category-count cube-counting=6 \
  --category-count form-development=4 \
  --seed custom-counts \
  --offline \
  --output ./output/exam.html
```

Counts must be positive integers.

---

# 6. Difficulty Control

Bands:

```text
1 beginner
2 easy
3 medium
4 hard
5 expert
```

Use a fixed band:

```bash
--difficulty 4
```

or name:

```bash
--difficulty hard
```

Use a range:

```bash
--difficulty 2-4
```

Use an exact weighted mix:

```bash
--difficulty-mix 1:1,2:2,3:4,4:2,5:1
```

Per-category overrides are repeatable:

```bash
pnpm dat generate set \
  --difficulty 3 \
  --category-difficulty aperture=5 \
  --category-difficulty view-recognition=4 \
  --category-difficulty paper-folding=2-4 \
  --seed category-difficulty-001 \
  --offline \
  --output ./output/exam.html
```

Difficulty changes actual source/problem parameters (model complexity, projection information, angle spacing, fold count, voxel structure, net complexity, distractor closeness). It is not merely a label.

The current bands are engineering heuristics rather than empirically calibrated psychometric scores.

## 6.1 Large low-difficulty batches and duplicate saturation

Batch generation rejects exact and near-duplicate questions by default, so a
batch can only deliver as many questions as the requested category + band
actually contains distinct questions. The lowest bands are small spaces:
measured on the current generators, Paper difficulty 1 holds only about
250 semantically distinct questions (a raw 300-seed retest sample on
2026-12-30 contained 100 distinct semantic keys), and Cube difficulty 1 is smaller still under
near-duplicate matching (28/300 distinct). A request such as 300 Paper
difficulty-1 questions therefore cannot be filled with unique questions;
generation fails atomically (no partial file) with an error naming how many
were delivered, the category and band, and the remedies below.

**First remedy: mix bands.** Drawing on two bands multiplies the unique
space while keeping the set easy:

```bash
# 300 easy Paper questions: half band 1, half band 2
pnpm dat generate category paper \
  --count 300 \
  --difficulty-mix 1:1,2:1 \
  --seed paper-easy-300 \
  --offline \
  --output ./output/paper.html

# or a near-uniform range
pnpm dat generate category cubes \
  --count 200 \
  --difficulty 1-2 \
  --seed cubes-easy-200 \
  --offline \
  --output ./output/cubes.html
```

As a rule of thumb, keep a single-band difficulty-1 Paper batch at or below
~100 questions and Cube difficulty 1 at or below ~25 if every question must
be unique; above that, mix bands.

**Second remedy: relax duplicate detection.** When repeats or near-repeats
are acceptable (drill sets, load testing), relax explicitly:

```bash
--near-threshold 0.25   # shrink the near-duplicate radius to 25%
--near-threshold 0      # exact-only: near duplicates admitted
--dedup exact           # same as --near-threshold 0
--dedup off             # repeats admitted (duplicate ids still rejected)
```

`--near-threshold` takes a number from 0 to 1 and only applies with the
default `--dedup near`. The batch stats (and `--json-progress` output)
report the `dedupMode` and `nearThresholdScale` actually used, and the
human-readable progress summary calls out any relaxation. Note that
relaxing near detection does not create new distinct questions: 300 Paper
difficulty-1 questions still fail under `--dedup exact` (249 delivered)
because the exact space itself is smaller than 300 — only `--dedup off`
(admitting repeats) or mixing bands reaches 300.

## 6.2 Avoiding repeats across batches (`--existing`)

To grow a question bank without repeating earlier batches, pass each
earlier batch with `--existing <path>` (repeatable). A path may be a
persisted batch directory (its `questions.jsonl` is read), a
`questions.jsonl` file, or a canonical exam HTML file — i.e. generated
with `--solutions key|full`; a stripped `--solutions none` student
file is rejected because its answers were withheld. The loaded
questions seed the duplicate detector (and the committed-id set), so
the new batch neither repeats nor near-repeats them, subject to the
`--dedup` mode above (`exact` admits near-repeats of bank questions,
`off` admits repeats, but duplicate ids are always rejected):

```bash
pnpm dat generate set --seed week04 --offline \
  --existing ./output/exam-001-key.html \
  --existing ./output/week03-key.html \
  --output ./output/student.html
```

---

# 7. Seeds and Reproducibility

Use meaningful stable seeds:

```bash
--seed week03-fullset-a
```

Given the same code revision and configuration, generation is deterministic. Intentional algorithm changes can change output across revisions, so archive the Git commit SHA alongside long-lived exam artifacts.
### Engine/schema version and stored questions

Current engine is **0.2.0** and canonical question schema is **2**
(`schemaVersion` field on every question, plus mandatory
`metadata.difficultyComponents`). The 0.1.0-era audit-fix batches changed
generation semantics incompatibly, so questions, JSONL batches, and exam
files generated by engine 0.1.0 (or without `schemaVersion` /
`difficultyComponents`) are **legacy**: every category validator rejects
them with an `engine-version` failure, and `validate` exits 5 with a
regenerate note. Stored question banks must be regenerated with the
current engine; do not reuse 0.1.0 artifacts.


For debugging, `DEBUG_PAT_SEED` can provide a default root seed when `--seed` is absent. An explicit CLI seed wins.

---

# 8. Offline Mode

Normal/reproducible generation should use:

```bash
--offline
```

This installs a rejecting `globalThis.fetch` guard. The generator does not require network access, and canonical exam HTML has no external scripts/styles/fonts/images.

The generated portable study exam is also self-contained after generation.

---

# 9. Worker Threads

Use:

```bash
--workers 3
```

for mixed-category generation.

Each worker has its own engine/Manifold context. Result ordering remains deterministic. For a six-category set, 2–4 workers is a practical starting point; actual performance depends on hardware and difficulty/model mix.

---

# 10. Development / Debug Viewer

The viewer needs canonical question data, so its source exam must
have been generated with `--solutions key` or `--solutions full`; a
stripped `--solutions none` student file is rejected.

Use the localhost viewer while working on runtime rendering:

```bash
pnpm dat:view ./output/exam-001.html
```

or explicitly:

```bash
pnpm dat:view:dev ./output/exam-001.html
```

Open:

```text
http://127.0.0.1:4173/
```

This mode intentionally serves ordinary browser modules and is preferable for DevTools/source debugging.

Category examples:

```bash
pnpm dat:view:dev ./output/exam-001.html --category aperture
pnpm dat:view:dev ./output/exam-001.html --category tfe
pnpm dat:view:dev ./output/exam-001.html --category paper
pnpm dat:view:dev ./output/exam-001.html --category cubes
pnpm dat:view:dev ./output/exam-001.html --category form
```

Development reconstruction check without starting WebGL:

```bash
pnpm dat:view ./output/exam-001.html --category aperture --dry-run
```

---

# 11. Portable Study Exam

The portable source exam **must be canonical — generated with
`--solutions key` or `--solutions full`**. A stripped
`--solutions none` student file is rejected (`StrippedExamDataError`)
because Study Tools needs the withheld answers; regenerate the same
seed/configuration with `--solutions key` first. The portable file
itself contains answers/explanations, so it is a study/teacher
artifact, not a student exam.

Create a standalone study companion from the canonical exam:

```bash
pnpm dat:view:portable ./output/exam-001.html
```

Default output:

```text
./output/exam-001.interactive.html
```

Custom name:

```bash
pnpm dat:view:portable ./output/exam-001.html \
  --output ./output/exam-001-study.html
```

Open it directly; no localhost server is required (`open` is macOS;
on Linux use `xdg-open`):

```bash
open ./output/exam-001.interactive.html        # macOS; Linux: xdg-open ./output/exam-001.interactive.html
```

## 11.1 What is preserved

The portable study file retains:

- original cover;
- original question/choice pages;
- original blank Answer Sheet;
- original embedded canonical question JSON;
- original print layout.

It adds screen-only Study Tools.

## 11.2 Study Tools

Open the floating **Study Tools** button.

For any selected question you can use:

- **Check Answer** — reveal/hide the canonical correct answer;
- **Show Explanation** — reveal the structured explanation (and answer);
- **Interactive Hint** — optional visual exploration where supported.

The question selector plus Previous/Next can also scroll the exam to the selected item.

Interactive hints start collapsed because immediately exposing a rotatable model, target view, hidden lines, or folding animation can substantially reduce the perceptual challenge.

## 11.3 Interactive behavior by category

| Category | Hint behavior |
|---|---|
| Aperture | Explore in 3D; camera presets, Color Code/Ghost/Surface/Edges where supported |
| TFE | Explore in 3D; canonical orthographic/target controls |
| Angle | no interactive hint; remains 2D |
| Paper Punching | Explore folding; all-steps overview + interactive forward/reverse/rewind timeline |
| Cube Counting | voxel view with Surface/Edges/Ghost and explanation highlighting |
| Form Development | folded-solid 3D exploration |

Paper controls include:

```text
Previous step
Next step
Play
Pause
0.5× / 1× / 2×
```

The timeline runs forward folds → punch → reverse unfolds → solved state → rewind.

## 11.4 Portable filters

```bash
pnpm dat:view:portable ./output/exam-001.html --category aperture
pnpm dat:view:portable ./output/exam-001.html --category paper
pnpm dat:view:portable ./output/exam-001.html --question-id <question-id>
```

Important: these filters limit **interactive hint payloads**. They do **not** remove the other canonical exam pages or their answer/explanation data from the study file.

## 11.5 Printing portable output

Study UI is hidden by print CSS. Print Preview should show the underlying canonical exam, not the Study Tools drawer/modal.

For authoritative printing, the original `exam.html` is still preferred.

---

# 12. Why Portable Works Without a Server

The development viewer uses a server because normal browser ES-module trees have origin/MIME/relative-import constraints under `file://`.

The portable packer instead embeds the required compiled module graph:

```text
ManipAT runtime
Three.js
OrbitControls
question payloads
study UI
```

Modules are encoded as `data:` JavaScript URLs and connected with an inline import map. Relative imports are rewritten to synthetic specifiers. The study file therefore does not fetch `/runtime/*`, `/vendor/three/*`, or CDN assets.

---

# 13. Validation

Validate a generated exam later from its embedded data:

```bash
pnpm dat validate ./output/exam-001.html
```

The command reconstructs the unified engine and reruns category validators. Validation is mathematical/semantic rather than image-recognition based.

Full validation needs canonical data, so validate a `--solutions key|full` file. A stripped `--solutions none` student file gets only a structural check of its embedded `{id, type, choiceCount}` records, is reported as `passed: false`, and exits with the validation error code.

Typical checks include uniqueness, topology, solver consistency, fold validity, support/connectivity, non-overlapping nets, line/fingerprint validity, and correct answer index consistency.

---

# 14. Inspecting and Regenerating Questions

Create a diagnostic inspection page:

```bash
pnpm dat inspect ./output/exam-001.html \
  --output ./output/exam-001-inspect.html
```

The inspector exposes visual assets plus structured data such as seed, template, fingerprints, validation, difficulty and explanation metadata. It likewise requires a canonical (`--solutions key|full`) source; a stripped `--solutions none` file is rejected.

Regenerate a candidate from seed/type:

```bash
pnpm dat regenerate \
  --type aperture \
  --seed my-seed \
  --difficulty 5
```

Optional narrowing:

```bash
--question-id <exact-id>
--template <template-id>
```

---

# 15. Config Files

Example:

```json
{
  "seed": "practice-config-001",
  "output": "./output/practice-config-001.html",
  "difficulty": "2-4",
  "offline": true,
  "solutions": "full",
  "categories": {
    "aperture": { "count": 10, "difficulty": 4 },
    "view-recognition": { "count": 10, "difficulty": "3-5" },
    "angle": 5,
    "paper-folding": 5,
    "cube-counting": 6,
    "form-development": 4
  },
  "formats": ["html"]
}
```

Run:

```bash
pnpm dat generate config --config ./practice-config.json
```

Recognized config fields include:

- `seed`
- `output`
- `difficulty`
- `categories`
- per-category `count` / `difficulty`
- `formats`
- `offline`
- `solutions`: `none | key | full` (default `none`, the stripped student file — if the config `output` names the file after the seed, set `solutions` to `key`/`full` or rename the output; see §4.1)
- legacy `includeExplanations: true` → full solutions
- `dedup`: `near | exact | off` (default `near`; same semantics as `--dedup`, §6.1)
- `nearThresholdScale`: number from 0 to 1 (default 1, the calibrated near-duplicate radius; 0 is exact-only; same semantics as `--near-threshold`, and only valid with `dedup: "near"` — combining it with `exact`/`off` is a configuration error)
- `includeMeshes` (recognized but persisted mesh output is intentionally rejected)

Command-line flags override config values (e.g. `--dedup` /
`--near-threshold` over `dedup` / `nearThresholdScale`).

Standalone generation currently supports HTML output only.

---

# 16. Profiles

Default profile:

```json
{
  "name": "default-full-set",
  "categories": {
    "aperture": 15,
    "view-recognition": 15,
    "angle": 15,
    "paper-folding": 15,
    "cube-counting": 15,
    "form-development": 15
  }
}
```

Use another profile:

```bash
pnpm dat generate set \
  --profile ./profiles/my-profile.json \
  --seed profile-001 \
  --offline \
  --output ./output/exam.html
```

---

# 17. Progress, Benchmark and Utility Commands

Suppress generation progress:

```bash
--quiet
```

Machine-readable generation statistics:

```bash
--json-progress
```

List public names:

```bash
pnpm dat list categories
pnpm dat list difficulties
pnpm dat list profiles
```

Benchmark deterministic category generation:

```bash
pnpm dat benchmark
```

Environment/runtime checks:

```bash
pnpm dat doctor
```

---

# 18. Development and Verification

Core local checks:

```bash
pnpm build
pnpm lint
pnpm test
```

The repository treats ESLint warnings as failures.

CI additionally runs a full 90-question offline worker smoke, a printable `--solutions full` smoke, a portable 90-question study-exam smoke, hard-band category smokes, and artifact upload.

For geometry/rendering changes, tests are necessary but not sufficient. Also generate fixed-seed HTML and visually inspect it.

For portable/runtime changes compare:

```bash
pnpm dat:view:dev ./output/three-review.html
```

against:

```bash
pnpm dat:view:portable ./output/three-review.html
open ./output/three-review.interactive.html
```

For print changes, inspect browser **Print Preview**, not only the normal screen page simulation.

---

# 19. Recommended Manual Review Checklist

## Canonical exam

- all six category layouts are legible;
- no clipped SVGs/lines;
- TFE visible/hidden lines are coherent;
- Paper fold panels/reference outlines read correctly;
- Cube shared figures are grouped correctly;
- Form choices look closed;
- **90-question Answer Sheet stays on exactly one printed Letter page**;
- optional Answer Key/Solutions append after the blank Answer Sheet.

## Portable study exam

- original exam pages are still present;
- Answer Sheet remains present;
- Study Tools opens/closes cleanly;
- Previous/Next/question selector target the expected question;
- Check Answer and Show Explanation work across representative categories;
- Angle disables the interactive hint;
- 3D hints open the selected Aperture/TFE/Cube/Form question;
- Paper opens the selected all-in-one folding walkthrough;
- camera presets/orbit/pan/zoom work;
- Color Code/Ghost/Surface/Edges behave as expected;
- no viewer-module network request occurs;
- Print Preview hides Study Tools and the hint modal.

---

# 20. Troubleshooting

## `pnpm dat` cannot find compiled files

```bash
pnpm build
```

## Geometry/Manifold failure

```bash
pnpm dat doctor
node --version
pnpm install --frozen-lockfile
pnpm build
```

Preserve seed/category/difficulty for reproducible failures.

## Generated exam validates but looks visually wrong

Validation proves mathematical/structural invariants, not every visual-quality property. Record:

- seed;
- question ID;
- category;
- difficulty;
- template ID;
- screenshot/generated HTML.

Use `pnpm dat inspect` and turn the defect into a fixed-seed regression when possible.

## Answer Sheet prints on two pages

Make sure you are on the current build/branch and regenerated the HTML after building. The current renderer gives ≤90-question Answer Sheets a print-only single-page layout.

Then check:

- Letter, not A4;
- 100% / Actual Size;
- browser headers/footers off;
- no extension/user stylesheet altering print CSS;
- current Chrome/Edge/Safari/Firefox.

If the current 90-question artifact still splits, preserve the HTML plus browser/version/print-preview screenshot; that should be treated as a print-layout regression.

## Portable file opens but interactive hint does not render

First compare development mode:

```bash
pnpm dat:view:dev ./output/exam-001.html
```

Then regenerate portable output after `pnpm build`. Check the browser console for module/WebGL errors and confirm the file was produced by `dat:view:portable`, not copied from an older branch.

## Output differs after a code update

Determinism is scoped to the same implementation revision and inputs. Archive generated HTML and commit SHA for long-lived regression corpora.

---

# 21. Current Limitations

- HTML is the canonical generated format; native PDF export is not implemented.
- difficulty is heuristic rather than psychometrically calibrated;
- persisted mesh output is disabled;
- Paper Folding truth uses a discrete 4×4 layer model;
- browser/printer visual regression is not yet fully automated;
- portable Study Tools are a self-contained learning aid, not an LMS/account/analytics platform;
- real WebGL and physical print behavior still benefit from manual browser review.

---

# 22. Useful Command Reference

```bash
# Build / verify
pnpm build
pnpm lint
pnpm test
pnpm dat doctor

# Full exam, canonical teacher copy (--solutions key) so the viewer,
# portable, validate and inspect commands below can all run on it.
# For a student copy omit --solutions and use a seed-free name,
# e.g. --output ./output/student.html (never name it after the seed).
pnpm dat generate set --workers 3 --seed exam-001 --offline \
  --solutions key --output ./output/exam-001.html

# Printable answer key
pnpm dat generate set --seed exam-001 --offline --solutions key \
  --output ./output/exam-001-key.html

# Printable full solution manual
pnpm dat generate set --seed exam-001 --offline --solutions full \
  --output ./output/exam-001-solutions.html

# Development viewer
pnpm dat:view:dev ./output/exam-001.html

# Portable study exam
pnpm dat:view:portable ./output/exam-001.html

# Portable hint payload limited to Paper
pnpm dat:view:portable ./output/exam-001.html --category paper

# Validate
pnpm dat validate ./output/exam-001.html

# Inspect
pnpm dat inspect ./output/exam-001.html --output ./output/inspect.html

# Reproduce candidate
pnpm dat regenerate --type aperture --seed debug-seed --difficulty 5
```

---

# 23. Documentation Map

- [`../README.md`](../README.md) — project overview and quick start.
- [`USER_GUIDE.md`](USER_GUIDE.md) — this operational guide.
- [`DESIGN.md`](DESIGN.md) — current architecture, invariants and implementation details.
- [`SOLUTIONS.md`](SOLUTIONS.md) — printable answer/solution modes.
- [`PORTABLE_VIEWER.md`](PORTABLE_VIEWER.md) — portable study packaging and runtime delivery.
- [`THREE_RUNTIME.md`](THREE_RUNTIME.md) — Three.js/runtime contract.
- [`INTERACTIVE_LEARNING.md`](INTERACTIVE_LEARNING.md) — runtime learning controls and Paper walkthrough behavior.
- [`dev/`](dev/) — historical requirements, research and implementation specifications.

If documentation disagrees with executable behavior, the current code and tests are authoritative; update docs in the same change that updates behavior.
