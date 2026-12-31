# ManipAT AI Project Context

> **Purpose:** durable handoff for a fresh AI coding session working on `elementwork/manipat`.
>
> **Snapshot baseline:** `main` after merged PR #22, commit `3910e79` (2026-12-30); full retest that day: 55 test files / 341 tests pass, 3,600 sampled questions solver-unique.
>
> This file is a project-orientation layer, not a substitute for reading current code. At the start of every new session, verify the current `main` HEAD and re-read the files listed under **Read First**. If this document disagrees with current code/tests, **current code and tests are authoritative**.

---

# 1. Fresh-Session Bootstrap

A new AI session should begin with something close to:

```text
Work on my GitHub repo elementwork/manipat.

First read:
- docs/AI_PROJECT_CONTEXT.md
- docs/DESIGN.md
- docs/USER_GUIDE.md
- docs/PORTABLE_VIEWER.md
- docs/SOLUTIONS.md
- docs/THREE_RUNTIME.md

Then verify current main HEAD and current CI before making changes.
Preserve all non-negotiable invariants in AI_PROJECT_CONTEXT.md.
Do not merge a PR unless I explicitly ask you to merge it.

Task: <new task here>
```

For a large feature, the agent should **not** start coding from this file alone. It should first inspect the current implementation paths relevant to the task.

---

# 2. Repository Identity and Current Baseline

Repository:

```text
elementwork/manipat
```

Default branch:

```text
main
```

Baseline represented by this handoff:

```text
3910e79 (merge of PR #22, 2026-12-30; PR #22 was docs-only retest sync on top of PR #21 / ee08ced)
```

That state includes, on top of the earlier viewer work (PR #9):

- the six audit-fix batches plus re-audit leftovers 1-7 (PRs #13-#21);
- engine 0.2.0 / question schema 2, legacy artifacts rejected;
- independent solvers/validators, semantic dedup, difficulty bands;
- floating-cube underside painting and semantic TFE distractors;
- full retest 2026-12-30: build/lint pass, 341/341 tests,
  3,600 sampled questions validate with exactly one solver solution.

**Important:** this SHA is a historical anchor only. Future agents must query current `main` before assuming it is still HEAD.

---

# 3. Project Mission

ManipAT is a deterministic, geometry-first generator for original DAT Perceptual Ability Test (PAT) practice material.

It supports all six PAT categories:

1. Apertures / Keyhole
2. View Recognition / TFE
3. Angle Discrimination
4. Paper Folding / Hole Punching
5. Cube Counting
6. Spatial Relations / Form Development

Default full set:

```text
90 questions
15 per category
```

The project is intended to generate mathematically valid, automatically solvable, independently validated, printable and optionally interactive PAT practice material.

It is not an official DAT product and does not depend on reproducing a proprietary question bank.

---

# 4. Non-Negotiable Architectural Invariants

These rules should be treated as hard constraints unless the user explicitly decides to redesign the system.

## 4.1 Rendered pixels never determine truth

Core pipeline:

```text
seed + difficulty
      ↓
canonical geometry/state model
      ↓
category solver
      ↓
correct answer
      ↓
controlled distractors
      ↓
independent validator
      ↓
SVG / printable exam / explanation / interactive view
```

Never replace this with:

```text
render → inspect pixels → infer answer
```

SVG, WebGL and screenshots are presentation layers.

## 4.2 Solver and validator remain separate concerns

The generator may compute the answer while constructing a question, but the validator must independently verify enough canonical state that an incorrect `correctChoiceIndex` cannot silently pass.

## 4.3 Determinism is a product contract

Do not introduce ambient randomness such as `Math.random()` into generation.

Given the same code revision, seed and generation configuration, output should remain reproducible.

## 4.4 Three.js is never answer truth

Three.js exists for:

- interactive learning;
- runtime visualization;
- developer inspection.

It must not become the authoritative solver for Aperture, TFE, Cube Counting or Form Development.

## 4.5 Printable SVG is the scored presentation layer

The canonical exam must remain usable without WebGL or runtime JavaScript.

## 4.6 Portable study output must remain offline/self-contained

After `dat:view:portable` generates the `.interactive.html` file, viewing it must require:

```text
no Node process
no localhost server
no CDN
no internet connection
no neighboring JS module files
```

## 4.7 Do not create a second answer/explanation database

Correct answers and explanations come from canonical persisted question objects:

```text
correctChoiceIndex
question.explanation
canonical geometry/state
```

The printable solution appendix and portable Study Tools must consume this same source of truth. That source exists only in a canonical (`--solutions key|full`) file: a stripped `--solutions none` student file withholds answers, explanations, and the seed, so Study Tools cannot be built from it (see §10).

## 4.8 Visual learning aids must remain optional

Color Code, Ghost mode, interactive 3D, fold animations and explanation highlighting are teaching aids. They should not silently alter scored question semantics.

---

# 5. Technology Stack

Current workspace requirements:

```text
Node.js >= 22
pnpm 10.15.1
TypeScript
ESM
Vitest
ESLint zero-warning policy
```

Root scripts:

```bash
pnpm build
pnpm lint
pnpm test
pnpm dat ...
pnpm dat:view ...
pnpm dat:view:dev ...
pnpm dat:view:portable ...
```

Geometry/rendering stack:

- **Manifold (`manifold-3d`)** — robust CSG / canonical 3D geometry for Aperture/TFE and shared geometry operations.
- **Custom discrete/2D algorithms** — Paper Folding, Cube Counting, Angle, Form Development semantics.
- **Custom SVG** — deterministic printable line art.
- **Three.js** — interactive runtime visualization only.

Do not force all PAT categories through one geometry library merely for architectural uniformity.

---

# 6. Workspace Map

```text
packages/core
  deterministic PRNG, vectors/math, canonical serialization, shared types

packages/geometry
  Manifold wrapper, owned geometry handles, topology, projection, silhouettes

packages/object-generator
  reusable procedural 3D template registry for Aperture/TFE

packages/svg
  deterministic SVG construction helpers

packages/renderer-three
  runtime payloads, Three.js scenes, controls, semantic learning overlays

packages/pat-aperture
  Aperture generator / solver / validator / renderer / runtime reconstruction

packages/pat-view-recognition
  TFE generator / solver / validator / renderer / runtime reconstruction

packages/pat-angle
  2D angle generator / solver / validator / renderer

packages/pat-paper-folding
  discrete fold state, punch solving, panel renderer, fold-animation geometry

packages/pat-cube-counting
  sparse voxel structure, painted-face solver, SVG rendering

packages/pat-form-development
  polyhedra, nets, foldability, spatial distractors, rendering

packages/question-bank
  unified engine, batch scheduling, persistence, exam HTML, solutions

packages/cli
  generation CLI, dev viewer server, portable packer, study shell

runtime/
  @manipat/runtime — public programmatic API for application integration
  (Predent); wraps the question-bank engine, splits public/private payloads
```

---

# 7. Read First

For any substantial task, inspect these first:

```text
docs/DESIGN.md
docs/USER_GUIDE.md
docs/PORTABLE_VIEWER.md
docs/SOLUTIONS.md
docs/THREE_RUNTIME.md
```

Then read the subsystem-specific code involved in the requested change.

Additional useful reference:

```text
docs/INTERACTIVE_LEARNING.md
```

### Documentation discrepancy (resolved)

Paper playback options are only:

```text
0.5× / 1× / 2×
```

`docs/INTERACTIVE_LEARNING.md` previously also listed `1.5×`; that stale sentence has been corrected to match the implementation. The current `1×` was intentionally slowed to roughly one-third of the earlier playback rate.

**Do not reintroduce `1.5×`.** Verify code before modifying playback.

---

# 8. Three Product/Runtime Surfaces

ManipAT intentionally separates three surfaces.

## 8.1 Canonical printable exam

Command:

Canonical (validatable/viewable) form — note `--solutions key`:

```bash
pnpm dat generate set \
  --seed exam-001 \
  --offline \
  --solutions key \
  --output ./output/exam.html
```

Properties:

- self-contained HTML;
- deterministic SVG questions and choices;
- no external scripts/assets and no executable JavaScript (the only `<script>` element is the inert `application/json` data block);
- blank Answer Sheet;
- embedded question JSON under `manipat-exam-data` — full canonical questions only for `--solutions key|full`; stripped records for `none` (below);
- Letter portrait print CSS;
- authoritative scored presentation.

Default solution mode is `none`, and `none` is **not** merely "no answer appendix". `--solutions none` (the default) is the **stripped student file**: the embedded per-question data is only `{ id, type, choiceCount }`, the seed is withheld (`withheld (solutions=none)` wherever the manifest/cover would show it), and answer-bearing SVG `data-*` attributes are scrubbed from the artwork. A stripped file cannot be fully validated, inspected, or opened in the development viewer or the portable study exam (`validate` runs only a structural check and reports `passed: false`; inspect/view/portable reject it with `StrippedExamDataError`). Only `--solutions key|full` embed the full canonical questions (correct answers, explanations, seeds, fingerprints, recipes) and therefore support validate/inspect/view/portable workflows. Any generate → validate/view/portable chain must generate with `--solutions key` or `--solutions full`.

**Filename rule:** the default output filename never contains the seed (`./output/exam.html`, then `exam-2.html`, …), because seed + difficulty is the whole deterministic recipe and a seed in a student file's name would let anyone regenerate the answer key. The same seed-free default applies to `key|full` for uniformity. An explicit `--output` is used verbatim, but examples and student-facing files must not be named after their seed.

## 8.2 Development/debug viewer

Commands:

```bash
pnpm dat:view ./output/exam.html
pnpm dat:view:dev ./output/exam.html
```

The source must be a canonical `--solutions key|full` file; a stripped `--solutions none` file is rejected.

Default URL:

```text
http://127.0.0.1:4173/
```

Purpose:

- source-level browser debugging;
- ordinary ES-module loading;
- WebGL inspection;
- rapid Three.js/runtime iteration.

The dev server serves runtime and Three modules such as:

```text
/runtime/*
/vendor/three/*
/vendor/three/addons/*
```

Do not remove this mode merely because portable mode exists.

## 8.3 Portable study exam

Command:

```bash
pnpm dat:view:portable ./output/exam.html
```

Default output:

```text
./output/exam.interactive.html
```

The source must be a canonical `--solutions key|full` file. A stripped `--solutions none` student file cannot be turned into a portable study exam — the answers/explanations Study Tools would reveal were withheld from that file by design.

This is **not** a viewer-only page.

It starts from the original canonical exam and adds a screen-only study layer:

```text
original exam
  + Study Tools
  + Check Answer
  + Show Explanation
  + optional Interactive Hint
  + embedded runtime module graph
```

The original cover, questions, choices, blank Answer Sheet and `manipat-exam-data` remain present.

---

# 9. Portable Study Exam Architecture

Primary files:

```text
packages/cli/src/portable-bin.ts
packages/cli/src/portable-viewer.ts
packages/cli/src/study-exam.ts
packages/cli/src/viewer-server.ts
packages/cli/src/viewer-payload.ts
packages/cli/src/visualize.ts
```

## 9.1 Packaging model

The portable packer:

1. starts from compiled ManipAT runtime modules;
2. recursively discovers the needed runtime dependency graph;
3. includes Three.js and OrbitControls;
4. rewrites relative module imports to deterministic synthetic specifiers;
5. embeds modules as `data:text/javascript;base64,...` URLs;
6. writes an inline import map;
7. embeds the all-in-one viewer into the portable study document.

There is intentionally no extra Webpack/Rollup/esbuild dependency just for portable packaging.

Unexpected bare/external dependencies should fail closed rather than silently fetch from a CDN.

## 9.2 Study Tools

Portable study exam provides a floating **Study Tools** launcher.

Drawer behavior:

```text
Previous
Question selector
Next
Check Answer
Show Explanation
Interactive Hint
```

Rules:

- selecting a question may scroll the canonical exam to that question;
- Check Answer reveals canonical answer data;
- Show Explanation reveals explanation and answer;
- Interactive Hint is optional/collapsed by default;
- Angle has no 3D interactive hint;
- Paper uses the existing all-in-one fold workspace;
- 3D categories open the current runtime viewer at the selected question.

## 9.3 One reusable viewer

Do **not** create one WebGL canvas for all 90 questions.

Current design uses one reusable embedded all-in-one viewer and sends it the selected question ID.

Benefits:

- avoids many simultaneous WebGL contexts;
- keeps exam pages primary;
- reuses one implementation;
- reduces resource leaks and duplicated UI logic.

## 9.4 Portable filters

Examples:

```bash
pnpm dat:view:portable ./output/exam.html --category aperture
pnpm dat:view:portable ./output/exam.html --category paper
pnpm dat:view:portable ./output/exam.html --question-id <id>
```

These filters constrain which questions receive interactive payloads.

They must **not** remove the canonical exam pages, answers or explanations from the portable artifact. (The source itself must be `--solutions key|full`; a stripped `none` file is rejected before filtering.)

---

# 10. Printable Solution Modes

Primary implementation:

```text
packages/question-bank/src/solutions.ts
packages/cli/src/index.ts
```

Supported modes:

```text
none
key
full
```

Semantics (all six docs state this identically):

- `none` (default): stripped student file — embedded data only `{ id, type, choiceCount }` per question, seed withheld, answer-bearing SVG `data-*` attributes scrubbed. It cannot be fully validated, inspected, or opened in the dev viewer / portable study exam.
- `key`: Answer Key appendix appended **and** full canonical questions embedded, so the file remains validatable/inspectable/viewable.
- `full`: Answer Key + detailed explanations appended, canonical questions embedded likewise.

Commands:

```bash
# Stripped student exam (default; not validatable/viewable)
pnpm dat generate set --solutions none --output ./output/exam-student.html

# Answer Key only (canonical embedded; validatable/viewable)
pnpm dat generate set --solutions key --output ./output/exam.html

# Answer Key + detailed explanations (canonical embedded)
pnpm dat generate set --solutions full --output ./output/exam-solutions.html
```

Never chain a `none` file into `validate` / `inspect` / `dat:view` / `dat:view:portable`; regenerate the same seed with `--solutions key|full` for those workflows. `validate` on a stripped file runs only a structural check, reports `passed: false`, and exits with the validation error code.

Backward-compatible alias:

```text
--include-explanations  =>  --solutions full
```

Config supports:

```json
{
  "solutions": "full"
}
```

Legacy:

```json
{
  "includeExplanations": true
}
```

also maps to full.

### Explanation truth

Explanation output is category-specific but comes entirely from canonical fields.

Current explanation families include:

- Aperture: projection facts + distractor failure reasons;
- TFE: missing view + cross-view correspondences + distractor mutations;
- Angle: measured angle values + correct order;
- Paper: reverse-unfold sequence, punch layers, final hole locations;
- Cube: target painted-face count + matching cube coordinates;
- Form: marked faces, adjacency and folding/chirality relationships.

**Explanation contract — position descriptions, no bare internal ids:** student-facing explanation text must never print raw internal identifiers (feature ids, face ids, fold ids, cube coordinates as bare tuples). The renderer in `packages/question-bank/src/solutions.ts` translates them into positional descriptions: Aperture/TFE features by kind and effect, Paper folds by panel position and crease, Cube matching cubes by layer / column-from-left / row-from-front, and Form faces by shape, pattern, and position in the net (e.g. “the striped square in the upper-left of the net”). New explanation renderers must preserve this contract; internal ids stay in canonical data only.

---

# 11. Print Contract

Primary file:

```text
packages/question-bank/src/exam-html.ts
```

## 11.1 Standard Answer Sheet

For standard exams up to 90 questions, the Answer Sheet receives:

```text
answer-sheet-single-page
```

Print behavior intentionally:

- prevents breaking inside the Answer Sheet;
- fixes it to one Letter page;
- uses tighter print-only vertical gaps and row height;
- preserves the roomier screen appearance.

For custom exams over 90 questions, do not force all rows into one page and silently clip them.

## 11.2 Portable print behavior

Study Tools, drawer, and interactive modal must remain hidden by `@media print`.

Printing a portable study exam should expose the underlying canonical exam layout, not the study UI.

For authoritative output, the canonical `exam.html` remains the preferred print/PDF source.

## 11.3 Browser reality

CSS assertions in CI cannot fully guarantee a particular browser's physical print pagination.

When changing print CSS, manually inspect Chrome/Safari Print Preview at Letter size.

---

# 12. Runtime 3D Architecture

Primary package:

```text
packages/renderer-three
```

Important files:

```text
src/index.ts
src/question-viewer.ts
src/runtime-viewer.ts
src/runtime-payload.ts
src/cameras.ts
src/scene.ts
src/semantic-patches.ts
src/materials.ts
src/mesh-adapter.ts
src/voxels.ts
```

## 12.1 Canonical axes

```text
+X = right
+Y = depth/back
+Z = up
```

TFE projection frames (`viewDirection` = direction the camera looks; camera
sits at `-viewDirection`; every frame is right-handed:
`imageRight x imageUp = -viewDirection`):

```text
FRONT (camera on the front -Y side, looking toward +Y/back)
viewDirection = [0,1,0]
imageRight    = [1,0,0]
imageUp       = [0,0,1]

TOP (camera at +Z, looking down)
viewDirection = [0,0,-1]
imageRight    = [1,0,0]
imageUp       = [0,1,0]

RIGHT_END (camera at +X right side, looking toward origin)
viewDirection = [-1,0,0]
imageRight    = [0,1,0]
imageUp       = [0,0,1]
```

Three.js camera presets must remain aligned with these mathematical frames
(front camera at -Y, screen-right +X). Corrected 2026-12-30: FRONT previously
had `viewDirection = [0,-1,0]`, a left-handed frame that computed visibility
from the back while drawing +X to the right (audit P0-2).

## 12.2 Browser controls

Current 3D controls include, where applicable:

- mouse/touch orbit;
- pan;
- wheel/pinch zoom;
- `3D` isometric orthographic preset;
- Front;
- Top;
- End;
- Target view when defined;
- Reset;
- Auto rotate;
- Surface;
- Edges;
- Ghost/hidden lines;
- semantic Color Code;
- explanation highlighting where payloads support it.

The runtime viewer owns renderer/controls/resize/render-loop disposal.

**Initial camera reproduces the printed pictorial pose (Aperture):** the payload carries `pictorialPresentation` (`spin` ∈ {0, 90, 180, 270} about +Z plus `inverted`), copied from `metadata.pictorialSpin` / `metadata.pictorialInverted`; `createPictorialCamera` (`src/cameras.ts`) poses the initial 3D camera to match the printed pictorial instead of always opening at the fixed spin-0 view. Reset returns to that reproduced pose.

---

# 13. Semantic Color Code

Primary implementation:

```text
packages/renderer-three/src/semantic-patches.ts
```

Color Code is educational only.

Current semantic intent:

```text
neutral/body       light gray
raised/protrusion  pale blue
recess/cut         pale coral
terminal interior  pale amber
```

Important implementation decisions:

- classify connected smooth surface patches, not individual triangles;
- explicit feature/provenance IDs are strong semantic evidence;
- recess fallback is conservative and patch-level;
- terminal fallback is conservative and patch-level;
- **do not infer protrusion/raised coloring purely from curvature** when provenance is missing.

Missing semantic color is preferable to teaching the wrong geometry.

### Technical-debt note

Confirmed against current code (2026-12-31 doc sweep): the duplication **still exists**. `scene.ts` retains its own legacy per-triangle classifier (`classifySemanticTriangles`), including a curvature-based protrusion guess that the corrected path deliberately avoids. The question viewer does not use it for Color Code: `question-viewer.ts` calls `createLearningPictorialPreview` (`semantic-patches.ts`), which builds the scene preview and then replaces its semantic-overlay geometry with patch-based classification. Direct `createPictorialPreview` callers (e.g. Form Development's `three-preview.ts`, renderer tests) still get the legacy per-triangle overlay. Consolidate only with regression coverage; do not describe `scene.ts` classification as the Color Code contract.

---

# 14. Cube Counting Interactive Controls

Primary runtime implementation:

```text
packages/renderer-three/src/voxels.ts
```

Cube runtime supports:

- Surface;
- Edges;
- Ghost/hidden lines;
- explanation highlighting.

Important visual rule:

The edge network is derived from exposed cube-face boundaries and intentionally preserves seams between individual cubes.

Do not replace it with only a Boolean-union outer shell: cube seams are part of the perceptual task.

Ghost mode uses translucent faces plus visible/occluded edge treatment rather than simply hiding geometry.

---

# 15. Paper Folding / Hole Punching

Paper remains a discrete 2D/layer-state problem. Do not force it into Three.js for architectural uniformity.

Primary relevant files include:

```text
packages/pat-paper-folding/src/render.ts
packages/cli/src/visualize.ts
packages/cli/src/viewer-payload.ts
packages/cli/src/viewer-server.ts
```

## 15.1 Scored/canonical diagram model

The renderer preserves:

- dashed original square reference;
- separate current paper panels;
- visible folded-over flap boundaries;
- punch on final folded state;
- deterministic panel clipping/reflection/layer ordering.

## 15.2 Current all-in-one interactive workspace

One page, responsive split layout:

```text
LEFT
All steps overview

RIGHT
Interactive walkthrough
```

Desktop uses two columns; narrow screens stack.

## 15.3 All-steps overview labels

Current layout intent:

- `Forward: fold and punch` has adequate separation before the forward diagrams;
- `Reverse: unfold to the answer` sits **below** the reverse diagram row with clear spacing.

Do not regress these caption-placement decisions casually.

## 15.4 Unified state timeline

Conceptual states:

```text
Start
→ Forward fold 1 ... last fold
→ Punch
→ Reverse unfold steps
→ Solved
```

Manual controls:

```text
Previous step
Next step
```

Automatic playback:

```text
forward folds
→ punch
→ reverse unfolds
→ solved
→ rewind
→ original
```

Playback controls:

```text
Play
Pause
0.5×
1×
2×
```

Current `1×` is intentionally much slower than the original early implementation (about 3× slower).

Pause/resume should preserve the current tween rather than restart it.

Changing speed during an active fold should affect ongoing animation.

Reduced-motion browser preferences should avoid unnecessary tweening.

## 15.5 Explanation grammar

During reverse unfolding:

```text
dark holes        existing/current
coral holes       newly exposed
heavy/dashed gray prior stacked positions
dashed blue       fold axis
```

Also show useful layer/hole/folds-remaining information.

Forward/reverse animation must be derived from canonical fold geometry; reverse is the same transition run in the opposite direction, not a second solver.

---

# 16. Category-Specific Truth Models

## 16.1 Aperture / Keyhole

Truth:

```text
orthographic silhouette/cross-section of canonical 3D solid,
all disjoint outer components preserved (holes dropped, islands kept)
```

Prompt uses a shaded pictorial/isometric-style object whose azimuth spin
({0, 90, 180, 270} about +Z, recorded as `metadata.pictorialSpin`) is drawn
randomly from the spins whose decisive-edge visibility stays within 0.15 of
the best and above the floor (not always the maximal spin — presentation
varies so students cannot learn a fixed fingerprint); the pictorial may also
be presented inverted (upside down, same camera). Seeds whose best spin
hides too much of the decisive outline are rejected.

Decision (2026-12-30): in-plane rotation and mirror/inverse variants of the
correct silhouette are equivalent correct openings (arbitrary rotation
before entering, entry from either direction) and must never be distractors.
Implemented in batch 2 (2026-12-30): the independent solver rebuilds the
object from template id + seed, recomputes all 6 principal projections and
judges each choice exact (congruent under rotation/reflection) and
containing (a principal projection fits inside it); a valid question has
exactly one of each, the same index. Solvers never read
`targetFingerprint`/`correctChoiceIndex`. Synchronous validation cannot
detect a zero-solution Aperture question — use `PatEngine.validateAsync`
(CLI validate and batch generation already do).

Batch 4 (2026-12-30): vocabulary returns to base + 1-3 features (keyhole
template library K01-K06; advanced composites are a minority at every band:
pool family weights give advanced 0 at d1/d2 and 1 of 9 weight at d3-d5
(≤20% of the weighted pool, asserted in tests), with feature-count
multipliers further capping 4+-feature composites at d5). Distractors are semantic near-misses
(protrusion added/removed, feature shift, single-parameter proportion,
true non-principal silhouette, wrong projection, concavity), each proven
by the solver neither equivalent nor containing; mirror/rotation variants
are never distractors. Entry direction covers all 6 principal directions
(3 standard + 3 inversion), presentation rotation is randomized, and
distractor quality floors ban slit/rectangle-only silhouettes.

Shared display scale (Aperture, TFE, Form): prompt/given and all choices in
one question use model units as SVG units (`data-display-scale="1"`) with an
identical square viewBox (Form: identical viewBox size, translation-only
origins). Exam layout must render all SVGs of a question at the same CSS
width to preserve true relative scale. Validators verify this from the
rendered SVGs, not metadata alone.

## 16.2 View Recognition / TFE

Truth:

```text
strict orthographic front/top/right-end views
```

Visible edges are solid; hidden edges dashed.

Distractors should remain coherent plausible projections rather than arbitrary line corruption.

Batch 2 (2026-12-30): the independent solver proves each choice consistent
or inconsistent with the given views from presented segments only —
shared-axis extent alignment, bidirectional segment correspondence, and an
exact orthogonal-solid SAT check for axis-aligned views. Every distractor
must carry a named inconsistency reason; slanted/curved views get
correspondence checks only (necessary, not sufficient).

Batch 4 (2026-12-30): cylinder bosses, vertical/horizontal through-holes,
wedges and rounded edges are in the generation vocabulary, including a
diagonal composite (flat plate + back-left through-hole + front-right
underside boss). Curved-view solver judgment remains correspondence-based
(necessary, not sufficient); admission filtering rejects any candidate the
solver cannot refute, so emitted distractors all carry named reasons.

Re-audit leftover 2 (2026-12-30): semantic feature distractors
(feature-kind-swap hole<->boss, feature-swap positions,
feature-duplicate two-bosses/no-hole, feature-flip-side boss above
instead of below) over detected feature groups (circle / wall pair /
rectangle), plus a solver feature-status check deciding whole-group
solid/dashed status in curved drawings from both given views'
wall-pair evidence (covering surface level common to both views;
wall-pair status equal in both side views; conservative guards skip
ambiguous evidence). Band-5 composition measured: semantic ≈39%
(≈37% in cylinder questions), visibility-flip ≈15%, no family >40%,
line-count diff within ±1, no majority crack.

Batch 3 (2026-12-30): shared geometry precision. Hidden-line classification
computes exact visible intervals per logical edge (affine half-plane/depth
interval intersection per occluding triangle), replacing subdivision
sampling; projected segments are canonicalized as an arrangement (split at
crossings/T junctions/collinear overlaps, solid-wins interval subtraction,
segmentation- and scale-invariant fingerprints, idempotent, no
micro-segments). Topology no longer deletes shallow creases; display
suppression exempts true silhouettes before applying the 32° crease
threshold. Cylinders use ≥32 segments (chord deviation ≤0.5%r). Tolerances
are scale-relative (`scale * 1e-7`).

## 16.3 Angle

Truth:

```text
mathematical angular separation/ranking
```

No Three.js hint is needed.

## 16.4 Paper

Truth:

```text
discrete fold/layer state + exact reverse unfolding of punches
```

Decision (2026-12-30): half-holes are supported with precise semantics — a
punch may sit on a fold line / folded edge, so only a half-circle is punched
while folded; unfolding mirror-completes it into a complete round hole. The
final answer pattern contains complete holes only, never half-holes.
Implemented in batch 4 (2026-12-30) together with partial folds (corner
partial diagonals, extent-limited strip folds) and peel-back folds
(top-layer-only reverse folds with layer-stack semantics). The solver
reverse-unfolds a layer-token stack, so peel-back does not invent mirror
holes; completed half-holes may sit between grid centers, always rendered
as complete round holes in choices.

Batch 2 (2026-12-30): the independent solver reverse-unfolds from the
presented fold sequence + punch positions only (footprint-aware preimages,
no fingerprint/answer fields); exactly one choice must match its hole set.

## 16.5 Cube Counting

Truth:

```text
sparse voxel coordinates (grounded, supported, or floating side-attached) + painted exposed faces
```

Painting convention:

> all exposed faces are painted except the ground-resting bottom; a
> floating cube's exposed underside IS painted (Research §9.3, owner
> decision 2026-12-30 per ADA instructions + DAT Bootcamp/eruditionprep).
> Edge-only or corner-only contact is illegal (cemented = face-to-face).
> paintingConvention is "exposed-except-ground-bottom"; stored questions
> with the old "exposed-except-bottom" value fail validation.

Each figure carries **at most 4 questions** (batch scheduling caps a Cube group at the current difficulty band's remaining quota, so a quota-truncated group may carry fewer — e.g. 3, 2, or 1 — rather than overshooting the band). If no in-band structure offers 4 non-zero painted-face categories, the generator steps down 4 → 3 and records the downgrade reason instead of asking a zero-count category (0 is never an answer); `metadata.sharedFigureQuestionCount` keeps the *requested* count so regeneration replays the same fallback deterministically.

Explanation text locates matching cubes by position (layer, column from the left, row from the front) and states the floating-underside painting rule — never bare coordinate tuples or internal ids (see §10 contract).

Batch 4 (2026-12-30): floating cubes (Research §9.2: held by a single side
face, nothing beneath; edge/corner contact alone is not a connection) are
generated at every band (floatingRange d1 [0,1], d2 [1,1], d3 [1,2],
d4 [2,2], d5 [2,3] — band means 0.5/1/1.5/2/2.5), with single-cube ablation (add/remove,
exact picture-signature criterion) extending the batch-1 column ablation so
no hidden cube is non-essential.

## 16.6 Form Development

Truth:

```text
logical polyhedron + valid 2D net + face adjacency/orientation/chirality
```

Do not determine foldability from rendered answer images.

Batch 2 (2026-12-30): fold convention is **fold into the screen, printed
side out** (interior on the unprinted side; the outward-fold mirror is
rejected). The independent solver reconstructs foldability from net
geometry + presented choice vertices only (face congruence with orientation,
hinge gluing, closed oriented surface, chirality). Batch 4 (2026-12-30): face patterns (shaded, half/diagonal-shaded, stripes,
dot, label) are defined in face-local anchor coordinates and rendered
through the same local frame in net and choices; the solver judges pattern
identity, orientation and chirality, so mirror / pattern-swap /
pattern-orientation distractors are solver-refuted. Seven solid families
(cube, triangular prism, square pyramid, trapezoidal prism, house prism,
profile prism, concave composite) are produced from spanning-tree-sampled
nets; deformation candidates are planarity-checked.

---

# 17. Question-Bank / Batch Layer

Primary directory:

```text
packages/question-bank/src
```

Important files:

```text
index.ts
engine.ts
batch.ts
workers.ts
batch-worker.ts
exam-html.ts
solutions.ts
semantic-dedup.ts
fingerprints.ts
runtime-models.ts
storage.ts
serialization.ts
assets.ts
errors.ts
types.ts
```

Responsibilities:

- unified PAT engine dispatch;
- generation and validation routing;
- duplicate detection;
- difficulty scheduling;
- exact weighted difficulty quotas;
- grouped Cube Counting handling;
- worker-thread orchestration;
- persistence;
- printable exam rendering;
- printable solutions (explanation text uses position descriptions, never bare internal ids — §10 contract).

### Batch 6 semantics (2026-12-30)

- Semantic dedup (`semantic-dedup.ts`): canonical keys normalized for
  translation/rotation/scale (per-category; Aperture mirror = exact,
  Cube/Form mirror = near), near-duplicate distances with exported
  thresholds, invariant bucketing (not O(n^2)).
- Cross-batch: `BatchConfig.existingQuestions` / CLI `--existing <path>`
  (repeatable; batch directory, `questions.jsonl`, or canonical
  `--solutions key|full` exam HTML — stripped `none` files are rejected)
  seeds the detector + id guard; question ids embed seed+difficulty.
- Dedup controls: `--dedup near|exact|off` (default `near`: reject exact +
  near duplicates; `exact` admits near duplicates; `off` admits repeats,
  though duplicate ids are still rejected) and `--near-threshold <0..1>`
  (scales the near-duplicate radius; 1 = calibrated default, 0 = exact-only;
  only applies with `--dedup near`). Config equivalents: `dedup`,
  `nearThresholdScale`. **Saturation guidance:** large low-difficulty batches
  (e.g. hundreds of Paper/Cube difficulty-1 questions) can exhaust the
  unique-question space; first mix difficulty bands (e.g. `--difficulty 1-2`),
  then shrink `--near-threshold`, then relax to `--dedup exact`, and only
  then `--dedup off`. Stats report the dedup mode/scale and exact vs near
  rejection counts so a relaxed batch is never mistaken for a fully
  deduplicated one.
- Batch accounting: candidates vs attempts ledgers, group rollback on
  mid-group failure, `validateBatchConfig` schema validation, stats split
  exact/near duplicate rejections.
- Exam cover time/sections derive from the actual set (40s/question);
  answer-card columns follow each question's choice count.
- Readable goldens: `fixtures/readable-golden.json` (hand derivations);
  provenance-unknown `test/golden/*.svg` removed.

### Grouped Cube Counting warning

Cube generation produces up to 4 questions for one shared figure.

Batch scheduling caps the group at the current band's remaining quota (a quota-truncated group may therefore carry 3 or fewer questions) and must respect that cap before accepting a group. Do not reintroduce quota overshoot.

---

# 18. Difficulty Model

Difficulty bands:

```text
1 beginner
2 easy
3 medium
4 hard
5 expert
```

Difficulty is an engineering heuristic, not yet psychometrically calibrated.

It should affect actual source-question parameters, not merely metadata.

Examples:

- Aperture: model bank / feature complexity / projection complexity;
- TFE: model complexity / view information / hidden lines;
- Angle: angular separation;
- Paper: fold/punch complexity and distractor similarity;
- Cube: footprint, towers, total structure;
- Form: profile/net complexity and distractor geometry.

Weighted mixes should be converted to exact integer quotas.

Batch 5: difficulty enters template parameters and distractor similarity
bands in every category (`packages/pat-*/src/difficulty.ts` spec tables,
`metadata.difficultyComponents` actuals, validator band-consistency checks,
no silent fallback — bounded rejection or explicit recorded substitution).
Angle gaps follow the Research Reference (d5 2.5–3.5°, never compress
further; full-circle rotation + stratum layering carry the
difficulty, arm lengths independent of measure — anti-correlation
was a learnable signal and was removed). Cube scale rises toward a hard cap of 32 cubes (owner decision 2026-12-30,
validator-asserted) with structural difficulty primary. Paper d5 distractor distance centres on 2 with real
distance-1 options; Form deformation descends to 5–8% at d5; Aperture
near-miss similarity bands replace maximin selection; TFE distractors match
logical-line counts with a no-majority-value rule. Batch answer letters are
balanced per 15-question block by rejection sampling (never option
reordering), range quotas are near-uniform, and difficulty sequences are
seed-shuffled; stats report letters, balance rejections and fallbacks.
Versioning (re-audit leftover 5): engine 0.2.0 / question schema 2
(`ENGINE_VERSION`/`QUESTION_SCHEMA_VERSION` in `packages/core/src/version.ts`);
every question carries both stamps plus mandatory
`metadata.difficultyComponents`. Legacy 0.1.0 artifacts are rejected by
all six validators (`engine-version` check, readable regenerate reason;
CLI validate exits 5) — stored banks must be regenerated.

---

# 19. CLI Surface

Main CLI entry:

```text
packages/cli/src/index.ts
```

Core commands:

```text
generate
validate
inspect
regenerate
benchmark
doctor
list
```

Common examples:

```bash
pnpm dat list categories
pnpm dat doctor

# --solutions key: canonical embedded, so validate/inspect/view can follow.
# (Default --solutions none is the stripped student file: only
# {id, type, choiceCount} embedded, seed withheld, data-* scrubbed;
# it cannot be validated/inspected/viewed. Default filename never
# contains the seed.)
pnpm dat generate set \
  --workers 3 \
  --seed exam-001 \
  --difficulty 3 \
  --offline \
  --solutions key \
  --output ./output/exam.html

pnpm dat validate ./output/exam.html

pnpm dat inspect ./output/exam.html \
  --output ./output/exam-inspect.html
```

Viewer commands:

```bash
pnpm dat:view ./output/exam.html
pnpm dat:view:dev ./output/exam.html
pnpm dat:view:portable ./output/exam.html
```

Generation flags worth knowing: `--dedup near|exact|off` and `--near-threshold <0..1>` (see §17 saturation guidance), `--existing <path>` for cross-batch dedup, and `--solutions none|key|full` (see §10). Explanation output follows the no-bare-internal-id contract in §10.

**Synchronous validation contract:** `PatEngine.validate()` is solver-incomplete for Aperture — it cannot detect a zero-solution Aperture question, so an otherwise-passing Aperture result returns `status: "incomplete"` with `passed: false` (never a silent pass). Use `validateAsync()` for the complete verdict; CLI `validate` and batch generation already do. Callers must treat `incomplete` as not-validated, not as a pass.

---

# 20. CI and Verification Contract

Workflow:

```text
.github/workflows/pr-verify.yml
```

Current Verify job uses:

```text
Node 22.14.0
pnpm 10.15.1
```

Core gates:

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm lint
pnpm test
```

Then CI performs:

1. full 90-question offline smoke generation with 3 workers;
2. asserts the standard Answer Sheet single-page print contract;
3. asserts the default (`--solutions none`) exam is stripped — no Answer Key, no canonical answers/seed in the embedded data;
4. printable `--solutions full` smoke;
5. portable study exam smoke;
6. asserts portable output retains Answer Sheet + `manipat-exam-data` + Study Tools;
7. rejects retained dev-server runtime imports in portable output;
8. difficulty-5 smoke generation for all six categories;
9. uploads generated HTML artifacts.

Do not weaken these gates merely to make a feature pass.

For rendering changes, CI is necessary but not sufficient: perform manual visual inspection.

---

# 21. Manual Validation Expectations

## Printable changes

Check:

- Letter paper;
- 100%/actual size;
- browser headers/footers disabled;
- question clipping;
- line weights;
- page breaks;
- Answer Sheet remains one page for standard 90-question set;
- Answer Key/Solutions begin on intended later pages.

## Runtime changes

Compare:

```bash
pnpm dat:view:dev ./output/three-review.html
```

against:

```bash
pnpm dat:view:portable ./output/three-review.html
```

(`three-review.html` here is the canonical `--solutions key` file from §26; a stripped `none` file would be rejected by both viewers.)

Check:

- Aperture/TFE 3D rendering;
- OrbitControls;
- Front/Top/End/Target presets;
- Color Code;
- Ghost;
- Surface;
- Edges;
- Cube highlighting;
- Paper forward/reverse/rewind;
- Form Development;
- question/category navigation;
- viewer disposal/reopening;
- portable Network tab shows no module fetches.

---

# 22. Known Limitations / Technical Debt

Treat these as known context, not necessarily immediate work items.

## 22.1 Browser visual regression is still largely manual

There is no complete fixed-seed Playwright screenshot/print-diff pipeline yet.

A mathematically valid change can still create a bad PAT visual.

## 22.2 Native PDF export is not the canonical pipeline

Use browser Print / Save as PDF.

Do not add native PDF output unless it can preserve the existing print layout reliably.

## 22.3 Difficulty is heuristic

No large student-performance/IRT calibration layer exists yet.

## 22.4 Semantic CSG provenance can be improved

Color Code fallback inference is intentionally conservative. Richer surface provenance through Boolean operations would improve teaching overlays.

## 22.5 Portable packer intentionally supports a constrained module graph

If new browser dependencies are introduced, explicitly add/test portable packaging support. Do not fall back to remote/CDN imports.

## 22.6 Paper truth is grid/layer based, not a general origami engine

Do not assume arbitrary continuous fold/punch geometry is already supported.

## 22.7 Documentation can lag code

Always resolve conflicts in this order:

```text
current code/tests
→ newest focused docs
→ AI_PROJECT_CONTEXT.md
→ older broad docs/history
```

Known-outdated statements found and corrected in the 2026-12-31 doc sweep (do not resurrect them from older copies): `--solutions none` described as merely "no answer appendix" while portable/viewer/validate chains were shown starting from it; Paper playback `1.5×` in INTERACTIVE_LEARNING; Cube "no floating cubes" and Aperture fixed-pictorial descriptions in DESIGN; binary-search visibility refinement described as current; the public API described as future work although `runtime/` already exists. One known inconsistency remains in code, not docs: `runtime/package.json` still says version `0.1.0` while `MANIPAT_RUNTIME_VERSION` and every other package are `0.2.0` (see PREDENT_INTEGRATION.md).

---

# 23. Security / Trust Boundaries

Generated questions use controlled data, but persisted/imported files may be untrusted.

Preserve:

- HTML escaping for visible imported strings;
- safe embedding of JSON (`<`, `>`, `&` escaped in script JSON);
- safe/sanitized filenames for imported IDs;
- no `eval` / dynamic Function dependency for runtime packaging;
- offline generation should not silently access network resources.

---

# 24. Working Style for AI Agents on This Repo

These are practical collaboration preferences for this project.

## 24.1 Prefer implementation over speculative planning once scope is clear

For a concrete engineering request:

- inspect current code;
- make the change;
- test it;
- present concise results and manual validation steps.

Do not repeatedly ask for confirmation when the intent is already actionable.

## 24.2 Ask design questions before coding only when the user explicitly requests discussion

When the user says “let's discuss this before implementing,” do not code until the direction is agreed.

Otherwise, make a best-effort implementation.

## 24.3 Use meaningful commits, not file-by-file commit noise

Batch related changes into a coherent feature/fix commit when practical.

Avoid frequent commits/pushes for every tiny edit.

## 24.4 PR behavior

For substantial work:

- branch from current merged `main`;
- use an `agent/...` branch;
- open a draft PR unless requested otherwise;
- keep PR description current;
- run CI;
- leave the PR unmerged until the user explicitly asks for merge.

**Never merge a PR on your own.**

## 24.5 Visual feedback is authoritative for presentation defects

The user manually reviews generated HTML and interactive output and often provides precise visual feedback. Treat fixed-seed visual defects as real issues even when validators pass.

## 24.6 Final implementation responses

Prefer a concise structure:

```text
what changed
commit/head/PR
CI status
commands to pull/regenerate
specific manual checks
```

Do not bury the actionable commands in excessive narrative.

---

# 25. Git Workflow for a New Large Task

At the beginning:

1. inspect current `main` HEAD;
2. inspect open PRs relevant to the task;
3. confirm working baseline is post-latest merge;
4. create `agent/<meaningful-feature-name>` from current main;
5. inspect implementation before writing.

During work:

1. keep user updated periodically for long tasks;
2. surface early findings if a material bug/design issue is discovered;
3. keep changes focused;
4. add regression tests for fixed bugs;
5. run build/lint/tests before claiming success;
6. run representative full-set/category smoke generation if generation/rendering changes.

Before handoff:

1. keep branch history reasonably clean;
2. open/update draft PR;
3. ensure CI is green or explain exact blocker;
4. give commands for local/manual visual review;
5. do not merge without explicit instruction.

---

# 26. Useful Local Commands

Setup:

```bash
corepack enable
corepack prepare pnpm@10.15.1 --activate
pnpm install
pnpm build
```

Quality gates:

```bash
pnpm build
pnpm lint
pnpm test
```

Full set (canonical `--solutions key`, so the portable/dev-viewer commands below can open it; omit `--solutions` only for the stripped student file, which those commands reject — and never name a student file after its seed):

```bash
pnpm dat generate set \
  --workers 3 \
  --seed three-review \
  --offline \
  --solutions key \
  --output ./output/three-review.html
```

Portable study exam:

```bash
pnpm dat:view:portable ./output/three-review.html
open ./output/three-review.interactive.html
```

Dev viewer:

```bash
pnpm dat:view:dev ./output/three-review.html
```

Paper-only dev viewer:

```bash
pnpm dat:view:dev ./output/three-review.html --category paper
```

Printable full solutions:

```bash
pnpm dat generate set \
  --workers 3 \
  --seed three-review \
  --solutions full \
  --offline \
  --output ./output/three-review-solutions.html
```

---

# 27. High-Value Files by Task Type

## Printable exam / page layout

```text
packages/question-bank/src/exam-html.ts
packages/question-bank/src/solutions.ts
```

## Main generation CLI

```text
packages/cli/src/index.ts
```

## Development viewer shell/server

```text
packages/cli/src/viewer-server.ts
packages/cli/src/visualize-bin.ts
packages/cli/src/visualize.ts
```

## Portable study output

```text
packages/cli/src/portable-bin.ts
packages/cli/src/portable-viewer.ts
packages/cli/src/study-exam.ts
```

## Runtime Three.js controls/scenes

```text
packages/renderer-three/src/index.ts
packages/renderer-three/src/question-viewer.ts
packages/renderer-three/src/runtime-viewer.ts
packages/renderer-three/src/scene.ts
packages/renderer-three/src/cameras.ts
packages/renderer-three/src/materials.ts
packages/renderer-three/src/mesh-adapter.ts
packages/renderer-three/src/runtime-payload.ts
```

## Semantic Color Code

```text
packages/renderer-three/src/semantic-patches.ts
```

## Cube runtime rendering

```text
packages/renderer-three/src/voxels.ts
```

## Runtime model reconstruction

```text
packages/question-bank/src/runtime-models.ts
packages/pat-aperture/src/runtime.ts
packages/pat-view-recognition/src/runtime.ts
```

## Paper animation/overview

```text
packages/pat-paper-folding/src/render.ts
packages/cli/src/visualize.ts
packages/cli/src/viewer-server.ts
packages/cli/src/viewer-payload.ts
```

## Batch / workers / difficulty quota

```text
packages/question-bank/src/batch.ts
packages/question-bank/src/semantic-dedup.ts
packages/question-bank/src/workers.ts
packages/question-bank/src/batch-worker.ts
packages/question-bank/src/assets.ts
packages/question-bank/src/errors.ts
```

---

# 28. Design Decisions That Should Not Be Accidentally Reversed

1. **Hybrid stack is intentional.** Paper/Angles/Cubes/Form semantics do not need to become Manifold problems.
2. **Canonical printable exam stays static.** Do not inject Three.js into scored `generate` output.
3. **Portable study exam is the original exam plus optional learning controls.** Do not revert it to viewer-only output.
4. **Interactive hint starts collapsed.** Immediate 3D assistance can give away part of the PAT task.
5. **One reusable WebGL viewer.** Do not instantiate 90 viewers.
6. **Angle has no 3D hint.** It is intrinsically a 2D perceptual task.
7. **Paper uses one combined workspace.** Do not restore separate All Steps / Step-by-step / Animate tabs without an explicit redesign decision.
8. **Paper speed options are only `0.5× / 1× / 2×`.**
9. **Paper auto playback rewinds after solving.**
10. **Reverse Paper caption belongs below its reverse diagrams.**
11. **Color Code protrusions are provenance-driven, not guessed from curvature.**
12. **Cube visible seams matter.** Do not collapse the edge network into only the outer union shell.
13. **`--solutions none` remains default — and it is stripped, not just appendix-free.** The student file embeds only `{ id, type, choiceCount }` per question, withholds the seed, and scrubs answer-bearing SVG `data-*` attributes; default filenames never contain the seed.
14. **Portable Study Tools, the dev viewer, inspect, and full validation require a canonical `--solutions key|full` source.** A stripped `none` file deliberately contains no answer truth to reveal and is rejected by those workflows; regenerate the same seed with `key|full` instead. (An earlier version of this decision stated the opposite; it was wrong.)
15. **Standard ≤90 Answer Sheet should print as one Letter page.**
16. **Portable output must not require a local server after generation.**
17. **Do not merge PRs without explicit user instruction.**

---

# 29. Suggested Next-Session Orientation Checklist

Before implementing a new large task, the next AI should answer these internally from the live repo:

```text
[ ] What is current main HEAD?
[ ] Are there open PRs touching the target subsystem?
[ ] Does current CI pass?
[ ] Which canonical model owns truth for this category?
[ ] Is this change generator/solver/validator, printable rendering, runtime learning UI, or portable packaging?
[ ] Which existing regression tests protect the behavior?
[ ] Does this require fixed-seed visual review?
[ ] Does portable output need additional module-graph support?
[ ] Does this affect print layout or the one-page Answer Sheet?
[ ] Does this affect deterministic serialized question data?
```

If the task crosses several layers, keep them separate conceptually even if implemented in one PR.

---

# 30. Definition of Done for Major Features

A major feature is not done merely because TypeScript compiles.

Expected completion criteria, where applicable:

```text
[ ] implementation uses canonical truth rather than rendered pixels
[ ] deterministic behavior preserved
[ ] solver/validator invariants preserved or strengthened
[ ] unit/regression tests added
[ ] pnpm build passes
[ ] pnpm lint passes with zero warnings
[ ] pnpm test passes
[ ] representative generation smoke passes
[ ] full 90-question smoke passes when appropriate
[ ] dev viewer tested when runtime changed
[ ] portable viewer tested when runtime/packaging changed
[ ] print preview checked when layout changed
[ ] docs updated when user-facing behavior changed
[ ] draft PR clearly explains architecture/user impact
[ ] PR left unmerged pending explicit user instruction
```

---

# 31. Final Rule

The most important project principle remains:

> **Generate a model that can be solved exactly, validate it independently, and only then make it look like an exam question.**

When a new feature or refactor creates tension between convenience and this rule, preserve the rule and redesign the convenience layer.
