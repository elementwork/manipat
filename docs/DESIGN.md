# ManipAT Design and Implementation

**Status:** current-state architecture and engineering record  
**Runtime:** TypeScript / Node.js 22+ / ESM / pnpm workspace  
**3D geometry:** Manifold (`manifold-3d`)  
**Canonical exam rendering:** deterministic custom SVG  
**Interactive rendering:** Three.js  
**Primary artifacts:** canonical printable exam, development/debug viewer, portable study exam

This document describes the **current executable architecture**. Historical planning material remains under [`docs/dev/`](dev/); operational instructions live in [`USER_GUIDE.md`](USER_GUIDE.md). If documentation and code disagree, code and tests are authoritative.

---

# 1. Core Principle

ManipAT is a deterministic, geometry-first generator for all six DAT Perceptual Ability Test families:

1. Apertures / Keyhole
2. View Recognition / TFE
3. Angle Discrimination
4. Paper Folding / Hole Punching
5. Cube Counting
6. Spatial Relations / Form Development

The central invariant is:

> **Rendered pixels never determine answer truth.**

Every accepted item follows this pipeline:

```text
seed + requested difficulty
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
structured explanation + metadata
            ↓
canonical SVG / optional interactive visualization
```

The same canonical question object feeds printing, validation, explanations, and interactive learning views. There is no separate answer database for the study UI.

---

# 2. Architectural Invariants

## 2.1 Ground truth precedes rendering

Bad architecture:

```text
render → inspect pixels → infer answer
```

ManipAT:

```text
model → solve → validate → render
```

This separation applies to silhouettes, TFE hidden lines, fold reflections, painted cube faces, and net/fold topology.

## 2.2 Exactly one correct answer

Generators construct candidate answers, but validators independently confirm uniqueness. A generator cannot make a bad question acceptable merely by assigning a `correctChoiceIndex`.

## 2.3 Deterministic randomness

All procedural choices originate from seeded random sources. `Math.random()` is not part of the generation contract. Subsystems use deterministic namespace forks so implementation changes in one branch of generation do not unnecessarily perturb unrelated choices.

## 2.4 Explicit resource ownership

Manifold objects own WebAssembly resources. Temporary geometry uses explicit disposal / `using`. Three.js runtime objects similarly dispose geometries, materials, overlays, and viewers when replaced.

## 2.5 Offline means no hidden network dependency

Generation supports `--offline`, which installs a rejecting `fetch` guard. Canonical HTML embeds its assets. Portable study output embeds the browser runtime, Three.js, OrbitControls, payloads, and study UI into one HTML file.

## 2.6 Mathematical validity and visual quality are separate acceptance layers

A question may validate mathematically yet still be poor practice material because of line clutter, clipped features, misleading fold grammar, nearly identical distractors, or print overflow. Fixed-seed visual review remains part of the engineering process.

---

# 3. Repository Architecture

```text
packages/core                  deterministic PRNG, math, serialization, shared types
packages/geometry              Manifold wrapper, topology, projection, silhouettes
packages/object-generator      procedural 3D template registry and provenance
packages/svg                   deterministic SVG primitives
packages/renderer-three        runtime Three.js scenes, cameras, overlays, browser viewer
packages/pat-aperture          Aperture generator/solver/validator/rendering/runtime rebuild
packages/pat-view-recognition  TFE generator/solver/validator/rendering/runtime rebuild
packages/pat-angle             Angle generator/solver/validator/rendering
packages/pat-paper-folding     fold-state truth, visual panels, solver, renderer, animation transitions
packages/pat-cube-counting     voxel structures (incl. floating cubes), solver, SVG and runtime data
packages/pat-form-development  polyhedra, nets, solver, SVG and runtime geometry
packages/question-bank         unified engine, batch/workers, persistence, exam HTML, solutions
packages/cli                   generation CLI, dev viewer, portable packer, study-exam augmentation
runtime/                       @manipat/runtime public API for application integration (Predent)
```

## 3.1 `@manipat/core`

Provides vector/math primitives, tolerance values, seeded Xoshiro128** randomness, deterministic `fork(namespace)`, canonical serialization, fingerprints, and shared question/validation envelopes.

## 3.2 `@manipat/geometry`

Owns Manifold-backed solids/sections and geometry-independent operations:

- primitives and CSG;
- transforms and normalization;
- canonical mesh extraction;
- logical topology;
- orthographic projection;
- cross-sections/silhouettes;
- geometry-quality validation.

## 3.3 `@manipat/object-generator`

Defines reusable procedural solid templates for Aperture/TFE. Templates return geometry plus recipe/provenance information so semantic features can survive into explanation and visualization layers.

## 3.4 `@manipat/renderer-three`

Provides the browser/runtime learning renderer, including:

- canonical mesh → `BufferGeometry` conversion;
- orthographic/isometric cameras aligned to ManipAT coordinates;
- OrbitControls;
- Surface / Edges / Ghost controls;
- hidden dashed edges where applicable;
- semantic Color Code overlays;
- voxel instancing and cube highlighting;
- runtime question viewer lifecycle/disposal.

Three.js never participates in answer determination.

## 3.5 `@manipat/question-bank`

Unifies all category packages and owns:

- `PatEngine` dispatch;
- batch scheduling and semantic duplicate rejection (`--dedup near|exact|off`, `--near-threshold`, `--existing` cross-batch seeding);
- exact difficulty quotas;
- worker orchestration;
- persistence and embedded exam JSON (canonical for `--solutions key|full`, stripped for `none`);
- canonical exam HTML;
- printable Answer Key / full solution augmentation;
- human-readable category explanation rendering.

## 3.6 `@manipat/cli`

Owns the user-facing workflows:

```text
generate
validate
inspect
regenerate
benchmark
doctor
list
```

and the two interactive delivery commands:

```text
dat:view / dat:view:dev
dat:view:portable
```

## 3.7 `@manipat/runtime` (`runtime/`)

The public programmatic API already exists; it is not future work. `runtime/src/index.ts` exports `createPatRuntime()` / `PatRuntime` (`generateQuestion`, `generateCandidateGroup`, `generateBatch`, `regenerate`, `getEngineInfo`), wrapping the question-bank engine and splitting each result into a browser-safe `PublicPatQuestion` and a server-only `PrivatePatQuestionRecord`. Current values: `MANIPAT_RUNTIME_VERSION = "0.2.0"`, `MANIPAT_QUESTION_SCHEMA_VERSION = 2`, engine `0.2.0`. See [`PREDENT_INTEGRATION.md`](PREDENT_INTEGRATION.md). Known inconsistency: `runtime/package.json` still declares version `0.1.0`.

---

# 4. Canonical Coordinate and Projection Model

Canonical 3D axes:

```text
+X right
+Y depth/back
+Z up
```

TFE frames are explicit data rather than ad-hoc camera rotations.

Front:

```text
viewDirection = [0,1,0]   (camera on the -Y/front side, looking toward +Y/back)
imageRight    = [1,0,0]
imageUp       = [0,0,1]
```

Top:

```text
viewDirection = [0,0,-1]
imageRight    = [1,0,0]
imageUp       = [0,1,0]
```

Right end:

```text
viewDirection = [-1,0,0]
imageRight    = [0,1,0]
imageUp       = [0,0,1]
```

The Three.js camera presets use the same frame convention so interactive views correspond to canonical SVG/TFE truth.

---

# 5. Logical Topology and Orthographic Rendering

Raw CSG meshes are triangulated and cannot be drawn directly as PAT engineering line art. ManipAT reconstructs logical topology before rendering.

Key steps:

1. extract valid nondegenerate triangles;
2. build adjacency and logical faces;
3. suppress nonsemantic triangulation/facet seams using crease/silhouette logic;
4. classify logical-edge visibility by exact visible intervals: per logical edge, affine half-plane/depth interval intersection against each occluding triangle yields the exact visible sub-intervals (no sampling);
5. canonicalize projected segments as an arrangement (split at crossings/T-junctions/collinear overlaps, solid-wins interval subtraction);
6. merge connected collinear fragments;
7. remove hidden duplicates already covered by visible strokes.

(Historical note: an earlier implementation sampled visibility by subdivision and refined transitions with binary search; batch 3 replaced that with the exact-interval method above. Binary search is not part of the current pipeline.)

For hard models, exact ray/triangle visibility is accelerated with a projected triangle AABB grid. The acceleration reduces candidate intersections without weakening the final visibility test.

---

# 6. Category Designs

## 6.1 Aperture / Keyhole

Truth is the exact 2D orthographic silhouette of a canonical 3D solid in the chosen target orientation.

The generator:

- instantiates a deterministic object template;
- validates and normalizes the solid;
- evaluates principal projections;
- chooses a projection according to requested complexity;
- renders a pictorial/isometric prompt whose azimuth spin is drawn from {0, 90, 180, 270} about +Z (recorded as `metadata.pictorialSpin`, drawn from the decisive-visible spins, not always the maximum) and which may be presented inverted (upside down, `metadata.pictorialInverted`); seeds whose best spin hides too much of the decisive outline are rejected;
- constructs plausible silhouette mutations;
- validates that exactly one choice matches the target.

In-plane rotation and mirror/inverse variants of the correct silhouette are **equivalent** correct openings (the object may rotate before entering and may enter from either direction) and must never appear as distractors. The independent solver rebuilds the object from template id + seed, recomputes all six principal projections, and judges each choice exact (congruent under rotation/reflection) and containing; a valid question has exactly one of each, at the same index. Solvers never read `targetFingerprint`/`correctChoiceIndex`. Synchronous validation cannot detect a zero-solution Aperture question: `PatEngine.validate()` returns `status: "incomplete"` with `passed: false` for an otherwise-passing Aperture question, and `validateAsync()` gives the complete verdict.

Template families are keyhole / legacy / rich / advanced; advanced composites are a controlled minority at every band (zero weight at d1/d2, 1 of 9 pool weight at d3–d5). Hard bands select richer multi-feature models rather than merely making distractors cosmetically harder.

Runtime learning can reconstruct the canonical mesh from stored recipe/template provenance. Semantic Color Code is educational only. Whole connected surface patches are classified so triangulation does not create half-triangle artifacts; protrusion coloring requires feature provenance rather than a broad geometric guess.

## 6.2 View Recognition / TFE

Truth consists of strict Front/Top/Right-End orthographic views of one solid. Visible edges are solid; occluded edges are dashed.

The generator computes all views first and then selects a missing view with sufficient information for the requested difficulty. Distractors are coherent whole-view misconceptions rather than arbitrary dangling line edits. Twelve mutation kinds are constructed: mirror-view, visibility-flip, dimension-change, move-line, shorten-line, add-edge, delete-edge, wrong-projection, and the semantic feature family — feature-kind-swap (hole drawn as boss or vice versa), feature-swap (two features exchange positions), feature-duplicate (two bosses/no hole or two holes/no boss), and feature-flip-side (feature reflected to the opposite side). Only distractors the independent solver proves inconsistent with the given views are admitted, each carrying a named inconsistency reason; set selection prevents majority-size / majority-line-count cracks.

Runtime learning reconstructs the same 3D object and provides 3D, Front, Top, End, Target View, Color Code, Ghost, Surface, and Edges controls where applicable.

## 6.3 Angle Discrimination

Truth is purely 2D mathematical angle magnitude. Four angles are rendered with randomized orientation/ray lengths; the solver ranks their measured magnitudes. Distractors are plausible neighboring-order mistakes.

Angle intentionally has no 3D interactive hint in the portable study exam.

## 6.4 Paper Folding / Hole Punching

Truth is a layered discrete fold state, not a 3D CSG solid.

The current model tracks a 4×4 source sheet, fold transforms, layer identity/order, punch penetration, and reverse-unfold propagation. Folds include horizontal, vertical, and diagonal families subject to effectiveness/bounds checks, plus partial folds (corner partial diagonals, extent-limited strip folds that fold only part of the sheet) and peel-back folds (only the topmost layer reflects, where a layer stays underneath). Half-holes are supported with precise semantics: a punch may sit on a fold line / folded edge so only a half-circle is punched while folded, and unfolding mirror-completes it into exactly one complete round hole — the final answer pattern contains complete holes only, never half-holes. The independent solver reverse-unfolds a layer-token stack from the presented fold sequence + punch positions, so peel-back does not invent mirror holes.

The scored SVG renderer keeps the original sheet as a dashed reference and preserves folded panel boundaries rather than collapsing the state into a convex hull.

The learning runtime is a unified Paper workspace:

```text
left:  All Steps overview
right: Interactive walkthrough
       Previous step / Next step
       Play / Pause
       0.5× / 1× / 2×
```

The canonical timeline is:

```text
original sheet
→ forward fold 1 … last fold
→ punch
→ reverse-unfold 1 … solved state
→ rewind to start
```

Forward/reverse motion uses fold-axis geometry derived from the canonical visual-panel transitions. The current `1×` rate is intentionally slower than the original prototype for teaching clarity.

## 6.5 Cube Counting

Truth is a sparse voxel structure. Floating cubes are a standard part of the item type: a cube with nothing beneath it, held by a side face. A cube connected to the structure only by an edge or a corner is illegal (cemented = face-to-face), as are detached cubes and cubes hanging only from above; additional edge/corner contacts of an otherwise face-attached floating cube hide no face and confer no support. The solver counts exposed painted faces under the convention that all exposed faces are painted except the ground-resting bottom — a floating cube's exposed underside **is** painted (`paintingConvention: "exposed-except-ground-bottom"`). Figures are capped at 32 cubes.

Each figure carries at most 4 questions. Batch scheduling caps a Cube group at the current difficulty band's remaining quota, so a quota-truncated group may carry 3 or fewer questions rather than overshooting the band; if no in-band structure offers 4 non-zero painted-face categories, generation steps down 4 → 3 with a recorded reason (0 is never an answer).

Cube explanations locate matching cubes by layer / column-from-left / row-from-front and state the floating-underside rule, never bare coordinates or internal ids (§7 contract). Runtime learning provides instanced cubes plus Surface, Edges and Ghost/hidden-line controls. Edge geometry represents exposed cube-face seams rather than a Boolean-union shell, preserving individual-cube readability.

## 6.6 Form Development / Spatial Relations

Truth combines an explicit logical polyhedron, a valid non-overlapping planar net, face patterns, chirality, and folded geometry. Face patterns (shaded, half/diagonal-shaded, stripes, dot, label) are defined in face-local anchor coordinates and rendered through the same local frame in net and choices, so pattern identity and orientation are part of the truth. The fold convention is **fold into the screen, printed side out** (interior on the unprinted side; the outward-fold mirror is rejected).

Net construction searches deterministic attachment alternatives and rejects overlap. Folded answer rendering uses winding-independent outward normals and depth along the `[1,1,1]` isometric view axis. Distractors use meaningful dimensional/geometry mutations — geometry deformation, mirror (chirality), pattern-swap, and pattern-orientation errors — each refuted by the independent solver, which reconstructs foldability from net geometry + presented choice vertices (face congruence with orientation, hinge gluing, closed oriented surface, chirality, pattern identity/orientation).

Runtime learning reconstructs the folded solid from indexed polygon data.

---

# 7. Unified Question, Explanation and Answer Model

Every accepted category-specific question is part of `AnyPatQuestion` and conceptually contains:

```text
id
engineVersion          (current: "0.2.0")
schemaVersion          (current: 2)
type
seed
templateId / templateVersion
prompt
choices
correctChoiceIndex
explanation
difficulty
validation
fingerprints
metadata
```

The `explanation` structure remains category-specific. The solution renderer converts these canonical structures into human-readable study material:

- Aperture: projection facts and distractor failure reasons;
- TFE: missing view, dimension correspondences, mutation reasons;
- Angle: measured degrees and ranking;
- Paper: reverse-unfold order, punch depth/layers, final hole positions;
- Cube: matching cube coordinates/count;
- Form Development: marked faces, adjacency and chirality/folding constraints.

Answers/explanations in both printable and portable-study output come from these fields. They are not inferred from SVG.

Current versions are engine `0.2.0` / question schema `2` (`ENGINE_VERSION` / `QUESTION_SCHEMA_VERSION` in `packages/core/src/version.ts`); every question carries both stamps plus mandatory `metadata.difficultyComponents`. Legacy 0.1.0 / schema-1 questions are rejected by all six validators with a readable regenerate reason — stored banks must be regenerated, not reused.

**Explanation contract — position descriptions, no bare internal ids:** student-facing explanation text must never print raw internal identifiers (feature ids, face ids, fold ids, cube coordinates as bare tuples). The renderer in `packages/question-bank/src/solutions.ts` translates them into positional descriptions: Aperture/TFE features by kind and effect, Paper folds by panel position and crease, Cube matching cubes by layer / column-from-left / row-from-front, and Form faces by shape, pattern, and position in the net (e.g. “the striped square in the upper-left of the net”). New explanation renderers must preserve this contract; internal ids stay in canonical data only.

---

# 8. Batch Generation, Difficulty and Workers

`generateBatch()` turns category requests into exact accepted counts.

For each category it:

1. resolves difficulty scheduling;
2. derives deterministic candidate seeds;
3. generates candidates/groups;
4. validates independently;
5. rejects duplicates;
6. records rejection telemetry;
7. stops only at the exact target or raises a target error.

Weighted mixes are converted to exact integer quotas with largest-remainder allocation. Cube groups (at most 4 questions per figure) are capped by the remaining quota of the selected difficulty band, so a truncated group may carry fewer questions.

Duplicate rejection is semantic, not just exact: canonical keys are normalized for translation/rotation/scale per category (Aperture mirror = exact; Cube/Form mirror = near), with near-duplicate distances, exported thresholds, and invariant bucketing. Controls: `--dedup near|exact|off` (default `near`; `exact` admits near duplicates, `off` admits repeats while duplicate ids are still rejected) and `--near-threshold <0..1>` (near-radius scale; 1 = calibrated default, 0 = exact-only; `near` mode only). `--existing <path>` (repeatable) seeds the detector from a persisted batch directory, `questions.jsonl`, or canonical `--solutions key|full` exam HTML for cross-batch dedup. Large low-difficulty batches can saturate the unique-question space (Paper/Cube d1): mix difficulty bands first, then shrink `--near-threshold`, then `--dedup exact`, then `--dedup off`; stats report the mode/scale and exact vs near rejection counts.

Worker mode runs category batches in independent worker threads, each with its own engine/Manifold context. A worker is considered successful only after both a result message and a clean exit; a clean exit without data is an error rather than a silent hang.

Difficulty bands remain engineering heuristics, not psychometric calibration. Each category changes actual source/problem parameters, and accepted questions retain component metrics for future empirical calibration.

---

# 9. Artifact Model

ManipAT deliberately has three complementary surfaces.

## 9.1 Canonical printable exam

Generated by:

```bash
pnpm dat generate ...
```

Contains:

- cover page;
- section directions;
- deterministic question layouts;
- canonical SVG prompt/choices;
- Cube shared figures;
- blank Answer Sheet;
- embedded `manipat-exam-data` JSON (canonical or stripped, per solution mode below);
- Letter portrait print CSS;
- no external web assets and no executable JavaScript (the only `<script>` element is the inert `application/json` data block).

The canonical exam is authoritative for scored presentation and printing/PDF.

### Printable solution modes

Generation supports:

```text
--solutions none   default; stripped student file (see below)
--solutions key    append compact Answer Key; canonical questions embedded
--solutions full   append Answer Key + detailed category explanations; canonical embedded
```

`--solutions none` (the default) is the **stripped student file**: the embedded per-question data is only `{ id, type, choiceCount }`, the seed is withheld (`withheld (solutions=none)` wherever the manifest/cover would show it), and answer-bearing SVG `data-*` attributes are scrubbed from the artwork. A stripped file cannot be fully validated, inspected, or opened in the development viewer or the portable study exam (`validate` runs only a structural check and reports `passed: false`; inspect/view/portable reject it with `StrippedExamDataError`). Only `--solutions key|full` embed the full canonical questions (correct answers, explanations, seeds, fingerprints, recipes) and therefore support validate/inspect/view/portable workflows. Any generate → validate/view/portable chain must generate with `--solutions key` or `--solutions full`.

The default output filename never contains the seed (`output/exam.html`, `exam-2.html`, …) — seed + difficulty would regenerate the answer key — for every solution mode; an explicit `--output` is used verbatim.

`--include-explanations` remains a backward-compatible alias for `--solutions full`. Config files may use `solutions: "none" | "key" | "full"`; legacy `includeExplanations: true` maps to full.

Solutions are appended after the blank Answer Sheet so the question section remains exam-like.

### Answer Sheet print contract

For normal PAT-size exams up to 90 questions, the Answer Sheet receives a print-only single-page class. Print CSS fixes it to one Letter page and uses tighter row/gap metrics than screen display to absorb browser print-layout rounding. Custom sets above 90 questions are not force-clipped; they are allowed to flow.

## 9.2 Development/debug viewer

Commands:

```bash
pnpm dat:view exam.html
pnpm dat:view:dev exam.html
```

This intentionally starts a localhost server and serves ordinary ES modules under `/runtime/*`, `/vendor/three/*`, and `/vendor/three/addons/*`. It is optimized for DevTools, source inspection, and rapid browser/runtime development. The source exam must be canonical (`--solutions key|full`); a stripped `none` file is rejected.

## 9.3 Portable study exam

Command:

```bash
pnpm dat:view:portable exam.html
```

Default output:

```text
exam.interactive.html
```

The portable artifact starts from a canonical (`--solutions key|full`) exam HTML—it does **not** replace it with a viewer-only page, and it cannot be built from a stripped `--solutions none` student file, whose answers/explanations were withheld by design. It preserves the entire exam and adds screen-only Study Tools.

Study Tools provide:

- global question selector;
- Previous/Next;
- Check Answer;
- Show Explanation;
- Interactive Hint / Explore in 3D;
- Explore folding for Paper Punching.

The interactive hint is collapsed by default because it can materially simplify the perceptual task.

Only one all-in-one interactive viewer is embedded and reused. The study shell sends the selected question ID to that viewer; it does not create one WebGL context per exam question.

`--category` and `--question-id` on `dat:view:portable` restrict which items receive interactive runtime payloads. They do not delete the original exam pages, answers, or explanations.

Angle retains answer/explanation support but intentionally has no 3D hint.

---

# 10. Portable Module Packaging

The portable packer embeds the same compiled runtime used by the development viewer; it does not maintain a second renderer implementation and does not add a separate bundler dependency.

Packaging steps:

1. locate compiled `@manipat/renderer-three`;
2. start at `question-viewer.js`;
3. recursively discover ES-module dependencies;
4. include Three.js and OrbitControls from the installed dependency;
5. rewrite relative imports to deterministic synthetic specifiers;
6. encode modules as `data:text/javascript;base64,...` URLs;
7. create an inline import map;
8. embed the all-in-one viewer HTML into the study exam as iframe `srcdoc` content.

Unexpected bare/external dependencies are rejected instead of falling back to the network.

This solves the `file://` problem without requiring a local server after generation. The output can be opened directly from Finder/Explorer while preserving the normal server-based dev workflow.

---

# 11. Printing and Screen/Print Separation

Canonical exam pages are fixed to Letter portrait with deterministic section page breaks. Browser screen layout uses shadows/margins for page visualization; `@media print` removes those decorations and applies exact physical dimensions.

Portable Study Tools are explicitly hidden under `@media print`, including:

- floating Study Tools launcher;
- side drawer/backdrop;
- interactive hint modal/iframe.

The original canonical exam remains preferred for authoritative printing. Portable output should nevertheless print the same underlying exam content without study controls.

The Answer Sheet uses a compact print-only layout for ≤90 questions so Chrome/Safari/Firefox print rounding does not spill the last rows onto a second page.

---

# 12. Security and Trust Boundaries

Generated ManipAT question IDs/data are controlled, but persisted/imported files may be untrusted.

Current protections include:

- embedded JSON is parsed, never executed;
- `<`, `>`, `&` are escaped before JSON is placed in script elements;
- visible HTML strings and attribute values are escaped;
- imported IDs are sanitized before filesystem use by `inspect`;
- portable module packaging accepts only known runtime-relative/Three module classes;
- unexpected external module specifiers fail closed;
- offline generation requires no HTTP access;
- the stripped `--solutions none` student file withholds answers, explanations, and the seed (only `{ id, type, choiceCount }` per question) and scrubs answer-bearing SVG `data-*` attributes, so the distributed file itself does not disclose the key;
- no `eval`/`Function` is needed for the study/runtime path.

---

# 13. Testing and CI Contract

The repository uses strict TypeScript and zero-warning ESLint plus deterministic unit/fuzz/regression tests. Exact test counts are intentionally not documented here because they change frequently.

High-value coverage includes:

- high-volume seeded generation across all six categories;
- projection/logical-topology regressions;
- solver/validator consistency;
- exact difficulty quotas/group scheduling;
- worker lifecycle behavior;
- serialization/persistence/determinism;
- Three.js runtime controls and reconstruction;
- Paper overview/fold transition/timeline behavior;
- semantic surface classification;
- portable ES-module graph closure;
- printable solution modes, including stripped-`none` rejection by validate/inspect/view/portable;
- portable Study Tools shell.

The permanent Verify workflow runs:

```text
frozen pnpm install
build
zero-warning lint
unit/fuzz tests
full 90-question offline generation
printable --solutions full smoke
portable 90-question study-exam smoke
hard-band smoke for all six categories
artifact upload
```

The portable smoke asserts that the study artifact retains the original Answer Sheet and embedded canonical question data, contains Study Tools, and no longer references development-server runtime imports.

CI cannot fully validate real browser WebGL or physical printer pagination, so manual browser/print review remains required for UI/print changes.

---

# 14. Engineering Lessons Preserved in the Current Design

Several implementation failures directly shaped current invariants:

- **Raw triangulation is not engineering line art.** Logical topology and semantic/crease filtering are required.
- **Exact visibility can be accelerated without approximation.** Projected broad-phase indexing was preferable to weakening ray tests.
- **Sampling needs transition refinement.** Shared binary-refined visibility boundaries eliminated small visible/hidden gaps. (Historical: batch 3 replaced subdivision sampling with exact visible intervals per logical edge; see AI_PROJECT_CONTEXT §16.2.)
- **Distractors should model coherent misconceptions.** Arbitrary local TFE line surgery produced invalid-looking drawings.
- **Paper visual layers matter.** Convex-hull rendering erased fold grammar even when the mathematical state was correct.
- **Painter depth and face winding cannot be assumed.** Form Development needed outward-normal reconstruction and correct `[1,1,1]` depth.
- **Grouped generators affect schedulers.** Exact difficulty quotas must understand Cube Counting groups.
- **A clean worker exit is not enough.** Parent orchestration requires returned data.
- **Canonical artifacts must exclude wall-clock identity.** Reproducibility metadata and job telemetry are separate concerns.
- **Interactive learning must not become answer truth.** Runtime cues, Ghost, Color Code and fold animation are explanatory overlays only.
- **Portable interactivity should augment the exam, not replace it.** The current study artifact keeps the real question/choice pages primary.

---

# 15. Current Limitations

- Difficulty bands are engineering heuristics, not empirically calibrated item-response difficulty.
- Printable PDF is produced through browser Print/Save as PDF; there is no native PDF command.
- Full browser screenshot/print visual regression is not yet automated.
- Persisted mesh output remains intentionally disabled.
- Paper truth uses a 4×4 discrete layer model rather than general origami geometry.
- Surface semantics are improving but some non-provenance decisions still rely on geometric heuristics.
- The portable study exam is an offline learning artifact, not an LMS/account/analytics system.
- Real WebGL behavior and printer pagination still require browser acceptance tests/manual inspection.

---

# 16. High-Value Next Work

## P0 — Browser/print visual regression

Use a deterministic Chromium/Playwright environment to:

- open fixed-seed canonical and portable artifacts;
- capture representative question pages;
- validate exact Letter page count/layout;
- verify the 90-question Answer Sheet remains one printed page;
- exercise Study Tools and interactive overlays;
- produce image/PDF diff artifacts.

## P0 — Expand hard-model diversity

Continue adding semantically distinct Aperture/TFE/Form templates while tracking template/projection/distractor distribution.

## P0 — Empirical difficulty calibration

Retain current component metrics but eventually fit geometry/state features to real response correctness/time.

## P1 — Stronger semantic surface provenance

Propagate planar/cylindrical/conical/chamfer/Boolean-boundary surface identity from procedural construction into both TFE line extraction and interactive Color Code.

## P1 — Richer Paper learning explanations

Extend layer-order and reverse-reflection explanations while keeping scored diagram grammar separate from instructional graphics.

## P1 — Public programmatic API contract (runtime already exists)

`runtime/` (`@manipat/runtime`, `createPatRuntime`) is the existing public API for application integration — see §3.7 and PREDENT_INTEGRATION.md. Remaining work is hardening its contract: version the supported surface (generation, batch, validation, persistence, solution rendering, runtime payload reconstruction), fix the `runtime/package.json` version (`0.1.0`) to match `MANIPAT_RUNTIME_VERSION` (`0.2.0`), and resolve the synchronous-validation limitation for Aperture (`status: "incomplete"`, `passed: false`; `validateAsync` is the complete verdict).

## P2 — Native PDF

Add only after browser print visual regression can prove layout equivalence.

## P2 — Study platform layer

Timed practice, answer recording, analytics, spaced review and adaptive scheduling belong above the deterministic generator rather than inside category solvers.

---

# 17. Rules for Future Changes

## Geometry / solver

- add a fixed failing seed before fixing a geometry bug;
- never change truth merely to simplify rendering;
- preserve explicit ownership/disposal;
- validate tolerance/degenerate cases.

## Distractors

- model coherent misconceptions;
- enforce uniqueness and set-level separation;
- do not make difficulty purely cosmetic.

## Rendering / print

- inspect at actual print size;
- preserve hidden-line semantics and closures;
- keep study/runtime aids outside answer truth;
- verify page fit, especially Answer Sheet and solution appendices;
- keep screen-only controls out of print.

## Portable runtime

- reuse the shared runtime rather than fork behavior;
- reject unexpected module dependencies instead of adding implicit network access;
- keep the canonical exam intact;
- keep interactive hints optional/collapsed by default.

## Persistence / security

- keep canonical content deterministic;
- version schemas;
- escape imported strings at HTML boundaries;
- sanitize filesystem-derived names.

---

# 18. Final Design Principle

ManipAT should continue to evolve by strengthening separate layers rather than allowing one layer to compensate for defects in another:

> **Generate a canonical model that can be solved exactly, validate it independently, render it faithfully, and add learning aids only after truth is fixed.**

That rule now applies not only to question generation, but also to printable answers, explanations, the development viewer, and the portable study exam.
