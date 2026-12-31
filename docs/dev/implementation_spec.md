# DAT Perceptual Ability Test Procedural Generation Engine
## Implementation Specification for AI Coding Agents

**Version:** 1.0  
**Date:** 2026-08-14  
**Primary geometry kernel:** Manifold (`manifold-3d`, WebAssembly/TypeScript)  
**Interactive renderer:** Three.js  
**Static/vector output:** Custom SVG renderer  
**Primary goal:** Generate original, deterministic, automatically solvable and automatically validated DAT Perceptual Ability Test (PAT) questions with explanations.

---

# 1. Executive Summary

Build a procedural DAT PAT generation engine centered on **Manifold as the single 2D/3D geometry foundation**, with **Three.js used for interactive/pictorial rendering** and a **small custom SVG layer** used for exact exam-style line art.

The engine must support all six PAT question families:

1. Apertures / Keyhole
2. View Recognition / TFE
3. Angle Discrimination
4. Paper Folding
5. Cube Counting
6. 3D Form Development

Manifold is the common geometric kernel. Each PAT family has a dedicated semantic solver and validator because the exam rules differ materially across question types.

The architecture must follow this invariant:

```text
Generation
    ↓
Canonical Ground-Truth Model
    ↓
Mathematical Solver
    ↓
Correct Answer
    ↓
Controlled Distractor Generator
    ↓
Automatic Validator
    ↓
Difficulty Scorer
    ↓
Renderer
    ↓
Persist Question Recipe + Metadata + Assets
```

**Never derive ground truth from rendered pixels.** Rendering is the last stage.

The system must be:

- deterministic by seed;
- geometry-first;
- automatically validated;
- modular by PAT question type;
- able to produce SVG;
- capable of interactive Three.js explanations;
- suitable for large-scale batch generation;
- designed to reject ambiguous or degenerate questions automatically;
- capable of retaining semantic provenance from source features to projected lines/silhouettes;
- independent from JSCAD.

---

# 2. Scope

## 2.1 In scope

Implement:

- Manifold initialization and TypeScript wrappers.
- Canonical 2D and 3D geometry types.
- Primitive library.
- Feature/composition library.
- Procedural object grammar.
- Seeded random generation.
- Geometry validation.
- 3D object normalization.
- Projection utilities.
- SVG utilities.
- Three.js conversion/render utilities.
- Question generators.
- Solvers.
- Distractor generators.
- Validators.
- Difficulty metrics.
- Question serialization.
- Batch generation.
- Automated tests.
- Snapshot/golden tests.
- Benchmark tools.
- CLI examples.
- Browser-compatible APIs where practical.

## 2.2 Out of scope for initial implementation

Do not prioritize:

- authentication;
- payments;
- full student LMS;
- production website UX;
- adaptive-learning recommendation algorithms;
- AI-written free-form explanations;
- OCR;
- import of copyrighted DAT question banks;
- matching any proprietary question exactly.

The engine should emit structured explanation facts that an LLM can verbalize later.

---

# 3. Authoritative Technical Choices

## 3.1 Geometry

Use **Manifold** as the single external geometry kernel.

Manifold provides:

- oriented 2-manifold triangle meshes;
- robust Boolean solid operations;
- primitives;
- transforms;
- extrusion;
- revolution;
- slicing;
- 3D-to-2D projection;
- mesh extraction;
- 2D `CrossSection`;
- polygon Boolean operations;
- offsets;
- hull operations;
- browser-capable WASM.

Manifold's `project()` returns a `CrossSection` representing the projected outline of a solid on the XY plane.

## 3.2 Rendering

Use **Three.js** for:

- interactive 3D;
- camera placement;
- orthographic views;
- isometric/pictorial object display;
- WebGL rendering;
- explanations involving rotation/highlighting;
- optional raycaster utilities.

Use a **custom SVG renderer** for canonical test assets:

- polygon silhouettes;
- paths;
- visible edges;
- hidden edges;
- fold lines;
- hole punches;
- angle rays;
- cube diagrams where appropriate;
- 3D nets.

Do not make Three.js `SVGRenderer` the source of mathematical truth.

## 3.3 Language/runtime

Preferred:

```text
TypeScript
Node.js 22+
ESM
pnpm workspace
Vitest
```

Browser builds should be supported for interactive modules, but batch generation should run under Node workers.

---

# 4. Repository Structure

Actual repository layout (tracked files; `dist/` and `node_modules/` are
build/install artifacts and are omitted):

```text
manipat/
├── .github/workflows/pr-verify.yml
├── .gitignore
├── AGENTS.md
├── CHANGELOG.md
├── README.md
├── package.json
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── tsconfig.json
├── tsconfig.base.json
├── eslint.config.js
├── docs/
│   ├── AI_PROJECT_CONTEXT.md
│   ├── DESIGN.md
│   ├── INTERACTIVE_LEARNING.md
│   ├── PORTABLE_VIEWER.md
│   ├── PREDENT_INTEGRATION.md
│   ├── SOLUTIONS.md
│   ├── THREE_RUNTIME.md
│   ├── USER_GUIDE.md
│   └── dev/
│       ├── implementation_spec.md          (this file; engineering authority)
│       ├── pat_research_reference.md       (domain reference)
│       ├── DAT_PAT_90Q_Format_Layout_AI_Agent_Spec.md
│       ├── links.md
│       └── Perceptual_Ability_Test_Section_Instructions.pdf
├── profiles/
│   └── default-full-set.json               (15 questions × 6 categories)
├── fixtures/
│   ├── geometry/tfe-golden.json
│   └── readable-golden.json                (no golden-SVG store; removed batch 6)
├── runtime/                                (interactive runtime; no apps/ directory)
│   ├── package.json
│   ├── tsconfig.json
│   ├── runtime.test.ts
│   └── src/index.ts
├── test/phase0.integration.test.ts
└── packages/
    ├── core/               src/{difficulty,tolerances,types,version,index}.ts
    │                       src/math/vector.ts
    │                       src/random/{random-source,xoshiro128-star-star}.ts
    │                       src/serialization/{canonical-json,fingerprint}.ts, test/
    ├── geometry/           src/{index}.ts, src/kernel/{types,manifold-kernel}.ts
    │                       src/projection/{frames,orthographic-view,pictorial}.ts
    │                       src/topology/logical-edges.ts, src/transforms/normalize.ts
    │                       src/cross-section/canonicalize.ts, src/validation/quality.ts, test/
    ├── object-generator/   src/{index,registry,types}.ts, src/templates/*.ts, test/
    ├── svg/                src/{document,nodes,index}.ts, test/
    ├── renderer-three/     src/{cameras,materials,mesh-adapter,question-viewer,
    │                           runtime-payload,runtime-viewer,scene,
    │                           semantic-patches,voxels,index}.ts, test/
    ├── pat-aperture/       src/{difficulty,distractors,generator,render,runtime,
    │                           solver,types,validator,index}.ts, test/
    ├── pat-view-recognition/
    │                       src/{cell-sat,difficulty,distractors,features,generator,
    │                           render,runtime,solver,types,validator,index}.ts, test/
    ├── pat-angle/          src/{difficulty,generator,render,solver,types,
    │                           validator,index}.ts, test/
    ├── pat-paper-folding/  src/{difficulty,fold,generator,render,solver,types,
    │                           validator,index}.ts, test/
    ├── pat-cube-counting/  src/{ablation,difficulty,generator,render,solver,types,
    │                           validator,voxel-grid,index}.ts, test/
    ├── pat-form-development/
    │                       src/{adjacency,difficulty,generator,nets,patterns,
    │                           polyhedra,render,solver,three-preview,types,
    │                           validator,index}.ts, test/
    ├── question-bank/      src/{assets,batch,batch-worker,engine,errors,exam-html,
    │                           fingerprints,runtime-models,semantic-dedup,
    │                           serialization,solutions,storage,types,workers,
    │                           index}.ts, test/
    └── cli/                src/{index,portable-bin,portable-viewer,study-exam,
                                viewer-payload,viewer-server,visualize-bin,
                                visualize}.ts, test/
```

Every package also carries its own `package.json` and `tsconfig.json`.

---

# 5. Global Geometry Conventions

Define conventions once. Never allow question modules to improvise axes.

## 5.1 World axes

Use a right-handed coordinate system:

```text
+X = right
+Y = depth/back
+Z = up
```

Canonical orthographic views. `viewDirection` is the direction the camera
looks (from the camera toward the object); the camera sits at
`-viewDirection`. Every frame must be right-handed:
`imageRight x imageUp = -viewDirection`.

```text
FRONT: camera at -Y (front side), viewDirection = [0,+1,0] (toward back);
       imageRight = +X; imageUp = +Z
TOP:   camera at +Z, viewDirection = [0,0,-1];
       imageRight = +X; imageUp = +Y
END:   camera at +X (right side), viewDirection = [-1,0,0];
       imageRight = +Y; imageUp = +Z
```

END is the right-side view. Keep this convention immutable and identical in
the geometry frames, the Three.js camera presets, and all documentation.

> Correction (2026-12-30, audit P0-2): FRONT previously read "view along -Y"
> with image horizontal +X, which is left-handed — visibility was computed
> from the back (+Y) while +X was drawn to the right, a hybrid image no real
> viewpoint produces, and the Three.js front camera mirrored the printed
> view. The table above is the corrected convention, locked by the
> asymmetric front/back pocket oracle test in
> `packages/geometry/test/front-frame.test.ts`.

## 5.2 Units

Use dimensionless model units.

Recommended canonical object envelope:

```text
target longest dimension = 100 units
```

Avoid mixing millimeters, pixels and model units.

SVG normalization later maps model units to a viewBox.

## 5.3 Tolerances

Centralize:

```ts
export const EPS = {
  point: 1e-7,
  length: 1e-6,
  angleRad: 1e-6,
  coplanar: 1e-6,
  collinear: 1e-6,
  area: 1e-8,
  projection: 1e-5,
};
```

Never use arbitrary tolerances scattered throughout question modules.

---

# 6. Determinism

Every generated artifact must be reproducible from:

```text
engineVersion
questionType
templateVersion
templateId
seed
parameters
```

Use a seeded PRNG such as `xoshiro128**`, `xoroshiro`, or an equivalent deterministic implementation owned by the project.

Do not use `Math.random()` in generation code.

Define:

```ts
interface RandomSource {
  next(): number;
  int(minInclusive: number, maxInclusive: number): number;
  float(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
  chance(probability: number): boolean;
  fork(namespace: string): RandomSource;
}
```

Forked random streams prevent unrelated generator changes from perturbing all downstream outputs.

Example:

```text
root seed
├── shape
├── orientation
├── distractors
├── style
└── difficulty
```

---

# 7. Canonical Data Contracts

## 7.1 Vectors

```ts
export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];

export interface Segment2 {
  a: Vec2;
  b: Vec2;
}

export interface Segment3 {
  a: Vec3;
  b: Vec3;
}
```

## 7.2 Semantic feature provenance

Every object-generation operation should have an ID.

```ts
export interface FeatureProvenance {
  id: string;
  kind:
    | "base"
    | "union"
    | "subtract"
    | "intersect"
    | "hull"
    | "extrude"
    | "revolve"
    | "transform";
  semanticType?: string;
  parentIds: string[];
  params: Record<string, unknown>;
}
```

Examples of `semanticType`:

```text
body
boss
notch
slot
hole
groove
step
wedge
rib
recess
cylindrical-cut
```

## 7.3 Procedural solid recipe

```ts
export interface SolidRecipe {
  id: string;
  version: number;
  seed: string;
  templateId: string;
  operations: GeometryOperation[];
}
```

Use recipes as source of truth rather than storing only triangle meshes.

## 7.4 Generic question

```ts
export type PatQuestionType =
  | "aperture"
  | "view-recognition"
  | "angle"
  | "paper-folding"
  | "cube-counting"
  | "form-development";

export interface PatQuestion<TPrompt, TAnswer, TExplanation> {
  id: string;
  engineVersion: string; // current "0.2.0" (ENGINE_VERSION in @manipat/core)
  schemaVersion: number; // current 2 (QUESTION_SCHEMA_VERSION)
  type: PatQuestionType;
  seed: string;
  templateId: string;
  templateVersion: number;

  prompt: TPrompt;
  choices: TAnswer[];
  correctChoiceIndex: number;

  explanation: TExplanation;

  difficulty: {
    raw: number;
    normalized: number;
    band: 1 | 2 | 3 | 4 | 5;
    components: Record<string, number>;
  };

  validation: {
    passed: boolean;
    checks: ValidationCheck[];
  };

  fingerprints: Record<string, string>;
  metadata: Record<string, unknown>;
}
```

---

# 8. Manifold Wrapper

Create a project-owned wrapper instead of importing Manifold directly throughout the codebase.

Goals:

- isolate API differences;
- simplify initialization;
- centralize disposal/lifecycle rules;
- normalize TypeScript types;
- make testing easier;
- make future kernel replacement technically possible.

Proposed interface:

```ts
export interface GeometryKernel {
  cube(size: Vec3, center?: boolean): SolidHandle;
  cylinder(
    height: number,
    radiusLow: number,
    radiusHigh?: number,
    circularSegments?: number,
    center?: boolean
  ): SolidHandle;

  sphere(radius: number, circularSegments?: number): SolidHandle;

  extrude(
    section: SectionHandle,
    height: number,
    options?: ExtrudeOptions
  ): SolidHandle;

  revolve(
    section: SectionHandle,
    options?: RevolveOptions
  ): SolidHandle;

  union(solids: readonly SolidHandle[]): SolidHandle;
  difference(a: SolidHandle, b: SolidHandle): SolidHandle;
  intersection(a: SolidHandle, b: SolidHandle): SolidHandle;

  translate(solid: SolidHandle, v: Vec3): SolidHandle;
  rotate(solid: SolidHandle, degreesXYZ: Vec3): SolidHandle;
  scale(solid: SolidHandle, scaleXYZ: Vec3): SolidHandle;

  projectXY(solid: SolidHandle): SectionHandle;
  sliceXY(solid: SolidHandle, z: number): SectionHandle;

  getMesh(solid: SolidHandle): CanonicalMesh;
  validate(solid: SolidHandle): GeometryValidationResult;
}
```

Add Manifold-specific operations behind an extension interface where useful.

---

# 9. Primitive Library

## 9.1 Tier 1

Implement first:

- cube;
- cuboid;
- cylinder;
- cone;
- frustum;
- sphere;
- ellipsoid;
- triangular prism;
- regular polygon prism;
- pyramid;
- wedge;
- extruded polygon.

## 9.2 Tier 2

Add:

- half-cylinder;
- quarter-cylinder;
- truncated prism;
- oblique prism;
- chamfer-like block;
- rounded/segmented block where useful;
- T profile;
- L profile;
- U profile;
- stepped block;
- slotted block;
- block with through-hole;
- block with blind recess;
- cylinder with axial/radial cut.

## 9.3 Tier 3

Only after validation:

- polyhedra;
- icosahedron;
- dodecahedron;
- geodesic-like sphere;
- capsule;
- torus sections;
- swept-like constructs;
- compound convex hull shapes.

Curved/high-segment geometry should be used sparingly for exam generation because it increases mesh complexity and often contributes less perceptual value than asymmetric planar/cylindrical features.

---

# 10. Feature Library

Build reusable features applied to base bodies.

```ts
interface FeatureDefinition {
  id: string;
  kind: string;
  operation: "union" | "subtract" | "intersect";
  create(context: FeatureContext): SolidHandle;
  provenance: FeatureProvenance;
}
```

Required features:

### Additive

- rectangular boss;
- cylindrical boss;
- wedge boss;
- rib;
- step;
- secondary cuboid;
- secondary prism;
- secondary cylinder.

### Subtractive

- through-hole;
- blind hole;
- rectangular slot;
- channel;
- notch;
- rectangular pocket;
- cylindrical pocket;
- corner cut;
- wedge cut;
- stepped recess;
- half-cylinder groove.

Feature generators need constraints preventing:

- zero-volume interactions;
- accidental complete removal;
- tangent-only contact;
- microscopic slivers;
- tiny details below render thresholds;
- unintended disconnected solids unless explicitly allowed.

---

# 11. Object Grammar

Use constrained grammar-based procedural generation.

Example:

```text
Object
  := BaseBody
     AdditiveFeature{0..3}
     SubtractiveFeature{0..3}
     OptionalAsymmetryFeature
```

Avoid unconstrained random CSG trees.

Each template specifies:

```ts
interface ObjectTemplate {
  id: string;
  version: number;
  allowedQuestionTypes: PatQuestionType[];
  parameterSchema: ParameterSchema;
  build(ctx: TemplateContext): GeneratedSolid;
  validateLocal?(solid: GeneratedSolid): TemplateValidationResult;
}
```

Initial template families:

1. cuboid + notch;
2. cuboid + wedge;
3. cuboid + cylinder;
4. cuboid − cylindrical hole;
5. cuboid − slot;
6. stepped block;
7. L-shaped extruded solid;
8. T-shaped extruded solid;
9. prism + boss;
10. cuboid + wedge − slot.

Target Phase-1 template count:

```text
10–20 high-quality templates
```

Do not begin with hundreds.

---

# 12. Geometry Validation Pipeline

Run after every generated solid.

Reject if any check fails.

Required checks:

```text
isFiniteGeometry
hasPositiveVolume
hasReasonableBoundingBox
hasNoDimensionBelowThreshold
hasExpectedConnectedComponentCount
hasAcceptableTriangleCount
hasAcceptableAspectRatio
hasNoTinyFeatureRatio
hasProjectionDiversity
hasNoForbiddenSymmetry
```

Example thresholds must be configuration-driven.

```ts
interface GeometryQualityConfig {
  minVolume: number;
  minDimension: number;
  maxDimensionRatio: number;
  maxTriangles: number;
  minFeatureToObjectRatio: number;
}
```

---

# 13. Canonical Object Normalization

Before question generation:

1. compute bounding box;
2. translate geometric center to origin;
3. uniformly scale to target longest dimension;
4. store normalization transform;
5. recalculate quality metrics.

Never normalize independently inside renderers.

---

# 14. Projection System

Implement arbitrary orthographic projection by transforming the object so that the view direction aligns with the XY projection convention, then call Manifold `project()` where silhouette geometry is needed.

General API:

```ts
interface ProjectionFrame {
  viewDirection: Vec3;
  imageRight: Vec3;
  imageUp: Vec3;
}

function projectSilhouette(
  solid: SolidHandle,
  frame: ProjectionFrame
): CanonicalSection2D;
```

Canonical frames (values per §5.1; right-handed,
`imageRight x imageUp = -viewDirection`):

```ts
FRONT_FRAME     = { viewDirection: [0, 1, 0],  imageRight: [1, 0, 0], imageUp: [0, 0, 1] }
TOP_FRAME       = { viewDirection: [0, 0, -1], imageRight: [1, 0, 0], imageUp: [0, 1, 0] }
RIGHT_END_FRAME = { viewDirection: [-1, 0, 0], imageRight: [0, 1, 0], imageUp: [0, 0, 1] }
```

For arbitrary aperture orientation, derive an orthonormal projection frame from a seeded orientation.

---

# 15. SVG Layer

Implement a minimal deterministic SVG writer.

Required primitives:

```ts
svgDocument()
svgGroup()
svgPath()
svgPolygon()
svgPolyline()
svgLine()
svgCircle()
svgText()
```

Every renderer must emit consistent:

- `viewBox`;
- padding;
- stroke width;
- line joins;
- caps;
- fill policy;
- accessibility metadata;
- semantic IDs/data attributes.

Example:

```html
<line
  data-edge-id="edge-17"
  data-source-feature="slot-2"
  class="visible-edge"
  x1="..."
  y1="..."
  x2="..."
  y2="..."
/>
```

Explanation mode should be able to highlight a semantic feature without recomputing geometry.

---

# 16. Apertures / Keyhole

## 16.1 Ground truth

Input:

```text
canonical solid
+
insertion/view orientation
```

Procedure:

1. orient solid;
2. project to XY with Manifold `project()`;
3. normalize CrossSection;
4. canonicalize polygon orientation, **preserving every disjoint outer
   component** (a fork/bridge projection can be two separate blocks; all of
   them belong to the opening). Interior hole contours are dropped — they do
   not affect fit — but an island inside a void is material and is kept as
   its own component. Classification is by containment depth (even = outer,
   odd = hole);
5. remove insignificant micro-segments;
6. compute fingerprint over all components;
7. treat resulting section as correct aperture geometry.

## 16.2 Question rendering

Question object:

- Three.js orthographic camera;
- isometric/pictorial orientation;
- parallel projection;
- minimal shading: front-facing faces are filled with Lambertian gray
  shading under the visible-edge line art (no pure-wireframe Necker
  ambiguity);
- high-contrast edges;
- neutral background;
- consistent object scale (see shared display scale below);
- pictorial azimuth drawn randomly from spins {0, 90, 180, 270} about +Z
  whose decisive-edge visibility is within 0.15 of the best (not always the
  maximal spin; the pictorial may also be inverted); reject the seed
  when even the best spin hides too much of the decisive outline (current
  floor: 30% length-weighted decisive-edge visibility). This is an
  edge-level proxy — semantic features have no triangle-level identity yet,
  so per-feature visible-area checks await that mapping.

Answers:

- SVG silhouettes (one outline per disjoint component);
- equal display envelopes;
- equal apparent stroke;
- randomized answer position.

### Shared display scale (Aperture, TFE, Form Development)

Within one question, prompt/given and all choices share a single
model-unit-to-display scale — per-figure renormalization is forbidden,
because size itself is part of the task (Research §3.1 rule 3 and §5.2 for Aperture scale; §6.1 for TFE given/choice shared scale — §6.3 is the positional-correspondence invariant, not the scale rule):

- SVG user units are model units: every figure carries
  `data-display-scale="1"` (1 SVG unit = 1 model unit).
- Aperture and TFE: every SVG in the question shares the identical square
  viewBox (same origin and size), computed from prompt/given plus all
  choices. Form Development: net and choices share the identical square
  viewBox *size*; origins may differ by translation only.
- Question metadata records `displayScale` and the shared viewBox (or its
  size for Form).
- Validators must verify the scale from the rendered SVGs themselves
  (declared scale, viewBox equality, and serialized geometry extent equal
  to the model-unit extent), not from metadata alone.
- Layout contract for exam HTML: render all SVGs of a question at the same
  CSS width (height follows from the shared aspect ratio). Rendering the
  prompt larger than the choices reintroduces the scale mismatch.

## 16.3 Physical fit model

**Decision (2026-12-30): rotation/mirror equivalence.** The object may be
rotated arbitrarily before entering and may enter from either direction, so
in-plane rotation and mirror/inverse variants of the correct silhouette are
equivalent correct openings. The correct aperture may be presented rotated;
a rotated or mirrored copy of the correct silhouette must never be used as a
distractor. Batch 2 implemented the full equivalence check
(`silhouetteEquivalent` with rotation + reflection over all 6 principal
projections). This resolves the Research §3.1 vs §5.3 tension in favor of
§3.1.

**Implemented solver semantics (batch 2, 2026-12-30).** The independent
solver (`packages/pat-aperture/src/solver.ts`) sees only model parameters
(template id + seed) and the choice silhouettes — never
`targetFingerprint`/`correctChoiceIndex`. It rebuilds the object,
recomputes all 6 principal projections, and reports per choice:
*exact* (congruent to a principal projection under translation, arbitrary
in-plane rotation and reflection; scale is part of identity) and
*containing* (some principal projection fits inside the choice under the
same motions). A larger-than-projection opening is not the exact aperture,
but if the object physically fits through it, it is a second defensible
answer, so a valid question has exactly one exact choice and exactly one
containing choice, the same index. Containment is a true region test
(vertices inside the union plus edge subdivision at boundary crossings),
not vertex-only; the motion search is bounded candidate placement
(edge-aligned rotations, centroid/bbox/vertex-contact translations), not a
complete motion-planning proof. Non-principal insertion axes are out of
scope. The synchronous validator without a solver result cannot detect a
zero-solution question, so synchronous `PatEngine.validate` returns
`status: "incomplete"` / `passed: false` for Aperture instead of passing;
`PatEngine.validateAsync` (used by CLI validate and batch generation)
always runs the solver and returns a complete verdict.

Implement two modes explicitly.

### Mode A: exact projection silhouette

An opening matches the exact orthographic silhouette of the target orientation, up to in-plane rotation and mirror equivalence per the decision above.

### Mode B: physical containment

An object projection must be contained inside the aperture.

For initial DAT-style generation, implement **exact/controlled silhouette matching first**.

Containment solver:

```ts
function apertureContains(
  opening: CanonicalSection2D,
  projectedObject: CanonicalSection2D,
  tolerance: number
): boolean;
```

For advanced rotation-about-insertion-axis validation, perform constrained angular search.

## 16.4 Distractors

Distractors must be mutations of the correct silhouette.

Mutation families:

- local width increase/decrease;
- height change;
- notch depth error;
- remove concavity;
- add concavity;
- shift feature;
- mirror feature (a local feature mirrored within the outline — **not** a
  whole-silhouette mirror, which is equivalent to the correct opening per
  the 2026-12-30 decision in §16.3 and must never be a distractor);
- round/straight substitution;
- incorrect cylindrical projection width;
- wrong projection axis;
- feature omission;
- feature exaggeration.

Single-parameter proportion near misses are bounded per band by
`minSingleParameterDistractors` / `maxSingleParameterDistractors` in
`packages/pat-aperture/src/difficulty.ts`: bands 4–5 have floor 2 and
ceiling 4 of the four distractors (all four may be single-parameter near
misses); band 1 ceiling is 1, bands 2–3 floor 1 / ceiling 2. The validator
rejects a set above the ceiling (`single-parameter-ceiling`).

Each distractor must include structured error metadata.

```ts
interface ApertureDistractorReason {
  type:
    | "too-narrow"
    | "too-wide"
    | "missing-feature"
    | "extra-feature"
    | "wrong-concavity"
    | "wrong-position"
    | "wrong-projection";
  featureId?: string;
}
```

## 16.5 Validator

Reject unless:

- correct opening matches;
- each distractor fails matching/containment, where matching is up to
  rotation/mirror equivalence (§16.3; implemented in batch 2 — the solver's
  exact and containing sets must both be exactly the correct index);
- no two choices are equivalent within tolerance;
- silhouette is visually meaningful;
- silhouette complexity is within configured range;
- prompt and choices share one display scale, verified from the SVGs
  (§16.2 shared display scale);
- the pictorial is shaded and its recorded decisive-edge visibility is at
  or above the floor (§16.2).

## 16.6 Difficulty

Candidate metrics:

```text
concavityCount
vertexCount
silhouetteSymmetry
projectionDepthAmbiguity
featureOcclusion
distractorHausdorffSimilarity
orientationComplexity
smallFeatureRatio
```

---

# 17. View Recognition / TFE

This module is the highest technical risk.

## 17.1 Requirement

Generate exact orthographic line drawings for:

- front;
- top;
- end/right-side;

including line visibility according to the selected DAT rendering convention.

## 17.2 Logical feature edges

Do not use raw triangle edges as drawing edges.

Build logical edges by:

1. retrieving mesh;
2. building triangle adjacency;
3. computing triangle normals;
4. grouping coplanar adjacent triangles into logical faces;
5. extracting boundaries between logical faces;
6. suppressing triangulation diagonals;
7. preserving semantic/provenance information where possible.

Define:

```ts
interface LogicalFace {
  id: string;
  triangleIds: number[];
  normal: Vec3;
  sourceFeatureIds: string[];
}

interface LogicalEdge {
  id: string;
  vertices: Segment3;
  adjacentFaceIds: string[];
  sourceFeatureIds: string[];
  kind: "boundary" | "crease" | "silhouette-candidate";
}
```

## 17.3 Orthographic projection

For each logical 3D edge:

1. transform to view frame;
2. retain depth;
3. project `(x, y, depth)` to 2D;
4. remove zero-length projections.

## 17.4 Hidden-line classification

Implemented batch 3 (2026-12-30): exact visible intervals, no sampling.
For each logical edge parameterized by `t in [0,1]`, every candidate
occluding triangle contributes the exact `t` interval where the projected
point lies inside the triangle (barycentric half-planes, affine in `t`) and
the triangle depth is strictly in front of the edge depth (affine depth
difference). The union of occluded intervals complements to the visible
intervals, so an occluder narrower than any fixed subdivision still splits
the edge at its true endpoints. Classification is exact up to a
scale-relative tolerance (`tol = model scale * 1e-7`, matching Float32 mesh
quantization); depth differences within `tol` (coplanar/adjacent faces) do
not occlude. `subdivisions`/`visibilityRule` options remain for call-site
compatibility and no longer affect correctness.

Crease suppression order: the topology layer never deletes shallow edges
(it only suppresses coplanar triangulation diagonals); the display layer
first exempts true view silhouettes (adjacent face normals facing opposite
sides of the view direction), then suppresses creases below
`displayCreaseAngleDegrees` (default 32°). Curved surfaces are polygonized
with at least 32 segments, bounding chord deviation by
`r(1-cos(pi/32)) ≈ 0.48%r ≤ 0.5%r`; cylinder side silhouettes are retained.

## 17.5 Segment merge

Implemented batch 3 (2026-12-30): canonical segment arrangement.

- split every segment at crossings, T junctions and collinear-overlap
  endpoints, sharing snapped intersection points;
- merge overlapping collinear coverage; pure degree-2 collinear split
  points disappear, event points (crossings/branches) stay split;
- solid-wins interval subtraction: hidden coverage under visible segments
  (including piecewise coverage by several visible segments) is removed;
- the same drawing under any segmentation yields the same visible/hidden
  sets; canonicalization is idempotent and emits no micro-segments below
  the scale-relative length floor;
- view fingerprints are normalized by bounds centre/extent, so they are
  translation- and scale-invariant; segment coordinates stay in model
  units.

## 17.6 Canonical view representation

```ts
interface OrthographicView {
  frame: ProjectionFrame;
  visible: Segment2[];
  hidden: Segment2[];
  bounds: Bounds2;
  fingerprint: string;
}
```

## 17.7 TFE distractor generation

Prefer structural mutations:

- remove one visible line;
- add one plausible visible line;
- convert visible ↔ hidden;
- move feature projection;
- alter line length;
- use one view from nearby incorrect object variant;
- swap projection of a feature;
- omit hole/recess evidence.

**Implemented mutation set (batch 5 + re-audit leftover 2, 2026-12-30):**
twelve kinds — wrong-projection, move-line, shorten-line,
visibility-flip (single line, one wall of a pair, a quarter circle
chain, or a whole rectangle), mirror-view, dimension-change,
add-edge, delete-edge, and the semantic feature family operating on
detected feature groups (hole/boss circle, wall pair, box rectangle;
`packages/pat-view-recognition/src/features.ts`): feature-kind-swap
(hole drawn as boss / boss as hole), feature-swap (two features
exchange positions), feature-duplicate (two bosses and no hole, or
vice versa), feature-flip-side (boss above the plate instead of
below). Band weights make the semantic family plus visibility flips
dominate band 5 (measured: semantic ≈39% of band-5 distractors,
≈37% in cylinder questions, visibility-flip ≈15%, no family above
40%), so the composition cannot be learned as mostly
move/mirror/dimension line surgery. Every distractor's logical line
count stays within ±1 of the correct view and no width/height/line
count value occurs exactly 3 times among the 4 choices.

Every choice must pass uniqueness checks.

## 17.8 TFE validation

**Implemented solver semantics (batch 2, 2026-12-30).** The independent
solver (`packages/pat-view-recognition/src/solver.ts`) sees only presented
information (given two views' segments, missing view, choice segments) —
never `targetFingerprint`/`correctChoiceIndex`/mutation metadata. Each
choice must be *proved* consistent or inconsistent with the given views:
structure (frames), shared-axis extent alignment in absolute coordinates
(top–front width X, front–end height Z, top–end depth Y), segment
correspondence in both directions (every choice segment, and every given
segment, must be explainable by a depth assignment whose projections are
covered by the other views' segment unions, hidden lines included), and —
when all three views are axis-aligned — an exact orthogonal-solid SAT
check (`cell-sat.ts`) that a solid exists whose three views match the
presented visible/hidden line semantics — and a feature-status check
(re-audit leftover 2) deciding whole feature groups' solid/dashed
status in curved drawings from both given views' wall-pair evidence
(circle hidden exactly when a covering surface level nearer than the
feature covers/brackets its centre in both given views at the same
depth level; wall-pair status equal in both side views), with
conservative guards that skip ambiguous evidence or groups another
line crosses. The validator requires exactly
one consistent choice, equal to the labelled answer, with every distractor
carrying a named inconsistency reason. Boundaries: slanted/curved views
get correspondence + feature-status checks (necessary, not
sufficient; single flipped chords/lines and slanted-surface occlusion
remain outside); SAT
timeout/oversize returns unknown and counts as consistent (conservative:
distractors are never admitted on unknown, and a resulting multi-solution
fails validation); atomic intervals under 1 model unit do not constrain
visible/hidden state. Distractor admission uses the solver, so emitted
questions have provable uniqueness; seeds whose correct view carries a
visibility-sampling artifact are rejected instead of emitted.

Mandatory:

```text
front/top/end independently canonicalized
no zero-length lines
no duplicate lines
no unexplained triangulation lines
view fingerprints unique where expected
answer uniqueness
render-size threshold
hidden/visible line consistency
```

## 17.9 TFE acceptance benchmark

Create manually verified golden objects:

- cube;
- stepped block;
- through-hole block;
- slotted block;
- wedge;
- cylinder-on-block;
- blind recess;
- compound notch.

For each, store approved front/top/end SVG.

Automated implementation cannot proceed to mass generation until all golden views pass.

---

# 18. Angle Discrimination

No heavy geometry operation is needed, but retain Manifold as the project's sole geometry dependency.

## 18.1 Data model

```ts
interface AngleItem {
  vertex: Vec2;
  rayA: Vec2;
  rayB: Vec2;
  angleDegrees: number;
  rotationDegrees: number;
  rayLengths: readonly [number, number];
}
```

## 18.2 Solver

Compute exact angle using vectors:

```text
θ = acos((a·b)/(|a||b|))
```

Use internal numeric angle as ground truth.

## 18.3 Generation constraints

Vary:

- absolute angle;
- orientation;
- ray length;
- position;
- small angular separation.

Do not accidentally create secondary visual cues strongly correlated with correct ranking.

Avoid:

- consistently longer rays on larger angles;
- identical base orientation across choices;
- systematic ordering.

## 18.4 Difficulty

Use minimum pairwise angular difference.

Bands (batch 5, aligned to the Research Reference: real adjacent gaps are
commonly ~3–5°, 2° is already harder-than-real hard mode; do not compress
gaps further — difficulty comes from full-circle rotation and angle-stratum
layering instead; arm lengths are independent of measure at every
band — systematic anti-correlation proved to be a learnable signal
(longest arm = smallest angle 61% at d5) and was removed):

```text
band 1: 8–12°
band 2: 5.5–8°
band 3: 4–5.5°
band 4: 3–4.35°
band 5: 2.5–3.5°
```

Every adjacent gap must land in band; the validator checks `gap-band`,
arm-independence (correlation target 0, no conditioning cap),
rotation range and stratum allowance, and
`metadata.difficultyComponents` records the actuals.

---

# 19. Paper Folding

Represent paper as 2D polygon regions plus explicit layer transformations.

## 19.1 Core state

```ts
interface PaperLayer {
  id: string;
  polygon: Polygon2;
  transformHistory: FoldTransform[];
  depthOrder: number;
  sourceLayerId: string;
}

interface FoldState {
  layers: PaperLayer[];
  punches: Punch[];
  folds: FoldInstruction[];
}
```

## 19.2 Fold

A fold is reflection across a line.

```ts
interface FoldLine {
  point: Vec2;
  unitDirection: Vec2;
}
```

Point reflection:

1. project point onto fold line;
2. compute perpendicular displacement;
3. negate perpendicular displacement.

Implement and heavily property-test.

## 19.3 Splitting

Before reflecting:

- split affected layer polygon at fold line;
- choose moving side;
- reflect moving polygon;
- update layer stack;
- retain transform history.

Use Manifold `CrossSection` operations for polygon Boolean/intersection support where appropriate.

## 19.4 Punch

Punch types initially:

- circular hole;
- optional triangular/square advanced punch later.

A punch affects every layer present under the punch coordinate.

Persist which layer instances were punched.

**Decision (2026-12-30): half-holes are supported, with precise semantics.**
A punch may sit exactly on a fold line / folded edge (including partial
folds), so while folded only a half-circle is punched; unfolding
mirror-completes it into a **complete round hole**. The final answer pattern
contains complete holes only — never half-holes. Batch 4 implements punch
positions on fold lines/edges with this completion rule (folded diagram
shows the half-circle; unfolded pattern shows the full circle, exactly one
hole from that punch position, not a mirrored pair). Until batch 4, punches
remain at grid centers and this decision is documentation only.

## 19.5 Unfold

Reverse fold transformations in reverse order.

Each punch image propagates through reflection history.

Ground truth final pattern is computed exactly.

**Implemented solver semantics (batch 2, 2026-12-30).** The independent
solver (`packages/pat-paper-folding/src/solver.ts`) sees only the presented
fold sequence and punch positions plus choice hole sets — never
fingerprints/`correctChoiceIndex`/explanation. It derives each stage's
paper footprint from the folds alone, then computes punch preimages in
reverse fold order: a point's preimages are itself (stationary layer) and
its mirror across the fold line (folded layer), each kept only where paper
actually covers that stage — so a punch in a single-layer region does not
invent mirrored holes. A punch exactly on a fold line mirrors to itself
(one completed hole, the §19.4 half-hole semantics at point level; punch
placement on fold lines lands in batch 4). The validator requires exactly
one choice whose hole set equals the solver's, equal to the labelled
answer; multi-solution, zero-solution and label mismatch all fail.

## 19.6 Distractors

Mutation families:

- miss one reflected hole;
- add extra reflection;
- mirror across wrong fold;
- wrong quadrant;
- wrong fold order;
- wrong number of holes;
- wrong symmetry;
- shifted punch.

## 19.7 Validation

Reject if:

- punches lie on ambiguous boundaries (a punch exactly on a fold line /
  folded edge is **not** ambiguous — it is the supported half-hole case of
  §19.4, completed to a full round hole on unfolding; ambiguity means
  positions that are neither cleanly interior nor exactly on a fold
  line/edge);
- hole copies overlap closer than threshold unless intended;
- final answer has symmetry causing duplicate choices;
- fold leaves degenerate layer;
- punch intersects a fold line without being centered on it (partial
  overlap that is neither a clean interior punch nor the §19.4 half-hole);
- multiple choices canonicalize to same result.

---

# 20. Cube Counting

Use a discrete voxel model for truth.

## 20.1 Core model

```ts
type CubeKey = `${number},${number},${number}`;

interface VoxelStructure {
  cubes: Set<CubeKey>;
}
```

Provide:

```ts
has(x, y, z)
add(x, y, z)
remove(x, y, z)
neighbors(x, y, z)
exposedFaceCount(x, y, z)
```

## 20.2 Generation

Generate connected structures.

Potential families:

- stepped tower;
- terraced pyramid;
- bridge;
- asymmetric stack;
- hollow-ish exterior arrangement;
- occluded columns.

Constraint: all cubes must be part of one intended structure. One shared
figure carries at most 4 consecutive questions (the batch engine caps a
candidate group at 4, and at the band's remaining quota); if the figure
offers fewer non-zero painted-face categories inside the band contract the
group steps down (4 → 3) with the reason recorded in
`metadata.sharedFigureDowngradeReason`, never by asking a zero-count
category. A 15-question block therefore normally groups as 4+4+4+3.

## 20.3 Solver

For each cube:

```text
painted faces = 6 - occupied orthogonal neighbors - (1 if z = 0 else 0)
```

DAT convention (Research §9.3, owner decision 2026-12-30): every exposed
face is painted except the ground-resting bottom; a floating cube's
exposed underside IS painted. Edge-only or corner-only contact is not a
cemented connection and is rejected. The persisted
`paintingConvention` value is `"exposed-except-ground-bottom"`; the
superseded `"exposed-except-bottom"` fails validation, so stored cube
questions from before this change must be regenerated.

Count cubes by:

```text
0 painted faces
1 painted face
2 painted faces
3 painted faces
...
```

## 20.4 3D render geometry

Do not union cubes for truth.

For rendering:

- build one box per voxel;
- preferably Three.js `InstancedMesh`;
- use Manifold only if a derived solid is useful for another operation.

## 20.5 Visibility quality

A generated cube-counting question must be visually inspectable.

Reject structures with:

- excessive hidden cubes;
- projections where stack heights are impossible to infer;
- accidental identical silhouettes from multiple voxel arrangements under the prompt convention.

## 20.6 Explanation

Output structured facts:

```json
{
  "targetPaintedFaces": 2,
  "matchingCubes": [
    {"x": 0, "y": 1, "z": 2},
    {"x": 1, "y": 1, "z": 2}
  ],
  "count": 2
}
```

Three.js explanation can highlight matching cubes.

---

# 21. 3D Form Development

Treat this as a logical polyhedron/topology problem.

## 21.1 Preserve logical faces

Avoid deriving face semantics from arbitrary triangulation whenever possible.

```ts
interface LogicalPolyhedron {
  vertices: Vec3[];
  faces: PolyFace[];
}

interface PolyFace {
  id: string;
  vertexIds: number[];
  label?: string;
  pattern?: FacePattern;
}
```

## 21.2 Build adjacency

Two faces are adjacent when they share a logical edge.

```ts
interface FaceAdjacency {
  faceA: string;
  faceB: string;
  sharedVertexIds: readonly [number, number];
}
```

## 21.3 Net generation

Algorithm:

1. choose root face;
2. build spanning tree over face adjacency graph;
3. place root face in 2D;
4. recursively rotate adjacent faces around shared edges into plane;
5. detect 2D face overlap;
6. reject overlapping nets;
7. canonicalize net.

Generate multiple valid nets if desired.

## 21.4 Fold verification

Given a 2D net:

1. reconstruct adjacency;
2. propagate 3D rotations;
3. verify closure;
4. compare folded logical polyhedron topology;
5. verify face pattern orientation.

**Implemented solver semantics and fold convention (batch 2, 2026-12-30).**
The independent solver (`packages/pat-form-development/src/solver.ts`) sees
only presented information (net geometry, choice presented vertices) —
never `targetFingerprint`/`correctChoiceIndex`/the generator's polyhedron.
**Fold convention: fold into the screen, printed side out** — the viewer
sees the printed side of the net (x right, y down), the solid interior is
on the unprinted side, and the mirror solid obtained by folding outward
(printed side in) is rejected. A choice is foldable iff net faces can be
assigned to ordered vertex rings of the choice such that face distance
matrices match with orientation preserved, every hinge maps to one shared
edge traversed in opposite directions, the result is a closed oriented
surface (each edge twice, opposite directions; V−E+F=2; positive signed
volume), and disjoint faces do not interpenetrate. The solver reports
adjacency, opposite (anti-parallel normal) and nonadjacent face pairs.
Pattern-free boundary: patterns are not solver input yet (batch 4), so
choices differing only in pattern position/orientation are undecidable and
the validator fails closed on patterned questions; achiral solids' mirrors
genuinely fold and are judged foldable — mirror distractors therefore
require patterns first, and generator admission filters any candidate the
solver judges foldable.

## 21.5 Distractors

Create subtle invalid options:

- wrong face adjacency;
- mirrored face pattern;
- rotated face marking;
- net that overlaps when folded;
- correct shape but incorrect marked-face relationship;
- one branch attached to wrong edge.

## 21.6 Validator

Correct answer must uniquely fold to intended target including face markings.
Implemented (batch 2): exactly one choice foldable under §21.4, equal to the
labelled answer, every distractor proved not foldable; rendered-choice
uniqueness compares SVGs with title letters stripped.

---

# 22. Three.js Rendering

## 22.1 Manifold → Three.js adapter

Implement one converter:

```ts
function manifoldMeshToBufferGeometry(
  mesh: CanonicalMesh
): THREE.BufferGeometry;
```

Responsibilities:

- positions;
- indices;
- normals;
- optional semantic groups;
- bounding box;
- disposal policy.

## 22.2 Cameras

Provide named camera constructors:

```ts
createFrontCamera()
createTopCamera()
createRightEndCamera()
createIsometricOrthographicCamera()
```

Use orthographic projection for exam-like pictorial views unless a specific design decision explicitly requires perspective.

## 22.3 Isometric view

Recommended default view direction:

```text
(1, -1, 1)
```

Normalize and tune after comparing to desired visual style.

No foreshortening due to perspective.

## 22.4 Explanation rendering

Support:

- feature highlighting;
- selected face highlighting;
- edge highlighting;
- cube highlighting;
- rotation animation;
- transparent/ghosted objects;
- overlay of projection plane;
- display of corresponding SVG view.

---

# 23. Projection Fingerprints and Duplicate Detection

Every generated object/question must receive fingerprints.

## 23.1 Canonicalization

For a 2D polygon/segment representation:

1. normalize center;
2. normalize scale;
3. snap coordinates to controlled tolerance;
4. canonicalize polygon direction;
5. canonicalize starting vertex;
6. sort components;
7. serialize deterministically;
8. hash.

## 23.2 Object fingerprints

Compute:

```text
front
top
end
selected oblique silhouettes
mesh/topology signature
feature recipe signature
```

## 23.3 Duplicate rejection

Detect:

- exact duplicates;
- mirror-equivalent items where mirror provides no meaningful distinction;
- rotational equivalents where applicable;
- choices within a question that are effectively identical;
- different seeds producing identical relevant views.

Implemented (batch 6, 2026-12-30): semantic canonical keys with
translation/rotation/scale normalization per category (Cube 24-rotation
voxel canonical form + target; Aperture silhouette under
translation/scale/rotation/mirror; Form solid+pattern independent of net
layout and relabelling, chirality preserved; Paper fold/punch/hole sets
under dihedral transforms; Angle sorted angle multiset; TFE given+missing
segment sets under translation/scale), plus near-duplicate distances with
per-category thresholds (`NEAR_DUPLICATE_THRESHOLDS` in
`packages/question-bank/src/semantic-dedup.ts`). Mirror semantics: Aperture/
Paper/Angle mirror is exact-equivalent; Cube/Form mirror is near (too
similar for one paper, not semantically identical). The detector buckets
by discrete invariants so queries are not O(n^2). Cross-batch dedup:
`BatchConfig.existingQuestions` (CLI `--existing <path>`, repeatable) seeds
the detector and the id-uniqueness guard. Question ids embed seed+difficulty
so the same seed at different bands cannot collide. Batch accounting is
two-ledger (candidates vs attempts, `generated === accepted +
rejectedTotal`), group generation is transactional (mid-group failure rolls
the whole group back), and `validateBatchConfig` rejects invalid configs
before generation. Duplicate handling defaults to `dedup: "near"` (CLI `--dedup near`, the
default): exact and near duplicates are both rejected. `--dedup exact`
admits near duplicates; `--dedup off` admits repeats (duplicate ids are
still rejected). Near thresholds are the calibrated per-type values in
`NEAR_DUPLICATE_THRESHOLDS` (angle 0.05°, aperture 0.01, cube symmetric
difference 2, form 0.005, paper 0.01, TFE 0.005, in the distance units of
`semantic-dedup.ts`). `--near-threshold <0..1>` / config
`nearThresholdScale` is a multiplier (scale) on every one of those
thresholds: 1 = calibrated radius (default), 0 = exact-only; it only
applies with `--dedup near`, and combining it with `exact`/`off` is a
configuration error. Relaxing is for large low-difficulty batches whose
unique-question space saturates; mixing difficulty bands is the preferred
first step, and the batch stats/progress output record the mode and scale
whenever rejection was relaxed.

Legacy-question rejection is uniform across all six categories: every
category validator applies `questionVersionCheck` (`@manipat/core`), which
fails a question whose `engineVersion` is not the current
`ENGINE_VERSION` (0.2.0), whose `schemaVersion` is not
`QUESTION_SCHEMA_VERSION` (2), or which lacks
`metadata.difficultyComponents`. Such stored questions (e.g. 0.1.0 banks)
must be regenerated with the current engine; CLI `validate` reports the
legacy count and fails. There is no per-category grandfathering.

Readable goldens with hand derivations live in
`fixtures/readable-golden.json`; the unreferenced, provenance-unknown
`test/golden/*.svg` files were removed in batch 6.

---

# 24. Difficulty Model

Difficulty must be recorded as components, not a single opaque label.

General:

```ts
interface DifficultyScore {
  raw: number;
  normalized: number;
  band: 1 | 2 | 3 | 4 | 5;
  components: Record<string, number>;
}
```

Initial component sets:

### Aperture

- silhouette vertices;
- concavities;
- object depth complexity;
- symmetry;
- distractor similarity;
- feature size;
- orientation complexity.

### TFE

- logical edge count;
- hidden edge count;
- overlapping projected edges;
- occluded feature count;
- line-density;
- cross-view ambiguity;
- distractor edit distance.

### Angle

- minimum angular separation;
- ray-length distractor effect;
- orientation dispersion.

### Paper folding

- fold count;
- layer count;
- punch count;
- reflection count;
- symmetry;
- overlap density.

### Cube counting

- cube count;
- occlusion;
- stack depth;
- hidden supports;
- target class rarity.

### Form development

- face count;
- adjacency branching;
- net compactness;
- pattern orientation complexity;
- distractor topology similarity.

Later calibrate weights using response-time and correctness telemetry.

### Batch 5 difficulty semantics (implemented)

Difficulty enters template parameters and distractor generation, not only
template-pool selection. Each category owns a spec table
(`packages/pat-*/src/difficulty.ts`) shared by generator and validator;
`metadata.difficultyComponents` records the band targets and measured
actuals, and the validator recomputes actuals from the question and checks
band consistency. There is no silent fallback: construction guarantees the
band or bounded rejection sampling throws; any recorded fallback/distractor
substitution is explicit in components and batch stats
(`difficultyFallbacks`, transitions). D4 and D5 differ measurably in every
category (e.g. Angle gap median and obtuse-stratum share, Paper distractor
distance median, Form deformation %, Aperture distractor similarity, TFE
perturbation % and cylinder rate, Cube count/hidden-essential means).

Per-category knobs: Aperture single-parameter perturbation % and silhouette
IoU similarity band tighten with band (near-miss selection, no maximin
"least similar"); TFE distractor logical-line difference ∈ {−1,0,1} with a
no-majority-value rule (width/height/line-count never appear exactly 3 times
among 4 choices, so dimension distractors cannot be cracked by majority
size); Paper distractor hole-set distance bands (d5 centred on distance 2
with real distance-1 distractors) from folding-semantic error mutations;
Form deformation % descends to 5–8% at d5 with a distractor-kind ladder and
randomised (not always 0/1/2/3) view orientations; Angle gap bands per
§18.4 with arm lengths independent of measure, full-circle
rotation and stratum layering; Cube scale rises with band toward a hard cap of 32 cubes
(owner decision 2026-12-30; validator asserts cubeCount <= 32, d5 median
~24) with difficulty primarily in structure (hidden-essential, floating,
depth), compact-block entry questions at d1.

Batch generation balances answer letters within each consecutive 15-question
block per category (4-choice: 4/4/4/3; 5-choice: 3 each) by quota-feasible
rejection sampling — options are never reordered, preserving seed
regeneration — and plans difficulty sequences with near-uniform range quotas
and seed-shuffled order (range and mix), reported in generation stats.

---

# 25. Automatic Question Validation

Validation is a hard requirement.

A generated question enters the bank only if:

```text
geometry valid
AND solver succeeds
AND exactly one answer is correct
AND distractors are unique
AND render is non-degenerate
AND difficulty is within requested range
AND duplicate check passes
```

Model validators as pure functions where possible.

```ts
interface ValidationCheck {
  id: string;
  passed: boolean;
  severity: "error" | "warning";
  details?: Record<string, unknown>;
}
```

Batch jobs should return rejection reasons for later analysis.

---

# 26. Structured Explanations

Do not hardcode only prose.

Store geometric facts.

Example Aperture:

```json
{
  "type": "aperture",
  "correctChoice": 2,
  "facts": [
    {
      "featureId": "slot-1",
      "effect": "creates-lower-concavity"
    },
    {
      "featureId": "boss-2",
      "effect": "extends-right-boundary"
    }
  ],
  "wrongChoices": {
    "0": {
      "reason": "missing-feature",
      "featureId": "boss-2"
    }
  }
}
```

Example TFE:

```json
{
  "view": "front",
  "edgeId": "edge-21",
  "sourceFeatureId": "cylindrical-cut-1",
  "visibility": "visible"
}
```

This allows future LLM explanations without making the LLM responsible for correctness.

---

# 27. Question Storage

Store recipes and metadata as primary records.

Suggested schema:

```text
question
--------
id
type
engine_version
template_id
template_version
seed
parameters_json
correct_choice
difficulty_raw
difficulty_band
validation_json
fingerprints_json
explanation_json
created_at
```

Assets:

```text
question_asset
--------------
question_id
kind
content_hash
format
storage_uri
```

Possible asset kinds:

```text
prompt-svg
choice-svg
thumbnail
three-mesh
explanation-svg
```

Avoid storing large redundant meshes where regeneration is cheap and deterministic.

---

# 28. CLI

Implemented in `packages/cli/src/index.ts` (bin `dat-pat`, development
alias `pnpm dat`). `dat-pat --help`, `dat-pat help`, or `--help` anywhere
on the command line prints the built-in USAGE text and exits 0. Commands:

```text
dat-pat generate [set|category|categories|config] [options]
dat-pat validate <path>
dat-pat inspect <path|question-id> [--input <path>] [--output <file.html>]
dat-pat regenerate --seed <seed> --type <category>
                   [--difficulty <1-5|name>] [--question-id <id>]
                   [--template <id>] [--output <file>]
dat-pat benchmark
dat-pat doctor
dat-pat list <categories|difficulties|profiles>
```

Two further bins ship in the same package (§29A.9):
`dat-pat-viewer` (local interactive viewer server) and
`dat-pat-portable-viewer` (self-contained interactive HTML).

`generate` writes one standalone HTML document (inline SVG assets, answer
controls, answer sheet; answer key/explanations only per `--solutions`,
§29A.6). The default `--solutions none` file is the stripped,
student-facing exam: answers, canonical question data and the seed are
withheld from the file itself, so it cannot be fully validated or
inspected. `--solutions key|full` embeds the canonical questions and
stays validatable/inspectable. Without `--output` (and no config
`output`) the file lands in `output/exam.html` — never named after the
seed (§29A.6).

`inspect` writes a local HTML diagnostic page for one canonical question
(recipe/metadata JSON, answer, validation, fingerprints, difficulty,
explanation, SVG assets). The target is a canonical exam HTML / JSONL /
batch directory, or a bare question id together with
`--input <directory-or-file>` holding the questions; an id alone, with no
`--input`, is an argument error. Stripped (`--solutions none`) exams are
rejected with an explanation.

`benchmark` takes no options (there is no `--suite` flag): it generates
100 difficulty-3 questions per category (10 for view-recognition) and
prints mean milliseconds per question as JSON.

---

# 29. Batch Generation

Generation must support large candidate pools because rejection is expected.

Pipeline:

```text
requested 10,000 accepted questions
        ↓
generate candidate
        ↓
validate
   ┌────┴────┐
 reject    accept
   │          │
metrics     dedupe
              ↓
            persist
```

Track rejection statistics by reason.

Example:

```json
{
  "generated": 50000,
  "accepted": 12300,
  "rejected": {
    "duplicate_projection": 8200,
    "degenerate_feature": 5100,
    "ambiguous_choices": 6100,
    "difficulty_out_of_range": 18300
  }
}
```

This telemetry should guide template tuning.

---

# 29A. Offline CLI Generation Tool

The CLI is a fully **offline generator**: a complete PAT set, one or more
selected categories, or a specific difficulty band, with no browser,
cloud API, network connection, or external service. All geometry
generation, solving, validation, SVG creation, and local persistence
execute on the user's machine. This section describes the implemented
command surface (`packages/cli/src/index.ts` USAGE + argument parsing);
where this section and the code disagree, the code wins and this section
is the bug.

## 29A.1 Primary CLI goals

The CLI supports:

- generation of a complete six-category PAT set;
- generation of a single category (positional mode or `--type`);
- generation of multiple selected categories, with per-category counts
  and per-category difficulty overrides;
- a JSON configuration file (`generate config` / `--config`);
- global difficulty as a band, a range, or a weighted mix;
- deterministic seeds;
- output as one self-contained HTML document with inline SVG assets,
  with answer disclosure controlled by `--solutions none|key|full`;
- semantic duplicate control (`--dedup`, `--near-threshold`, `--existing`);
- parallel batch generation (`--workers`) and an exam time limit
  (`--time-limit-minutes`);
- validation-only, inspect, and regenerate-by-seed modes;
- interactive viewing via the `dat-pat-viewer` and
  `dat-pat-portable-viewer` bins;
- readable progress and rejection statistics, plus `--quiet` /
  `--json-progress` for scripts;
- machine-readable exit codes for automation.

Executables (from `packages/cli/package.json` `bin`):

```bash
dat-pat                    # generate/validate/inspect/regenerate/benchmark/doctor/list
dat-pat-viewer             # local interactive viewer server
dat-pat-portable-viewer    # self-contained interactive HTML file
```

Development aliases: `pnpm dat`, `pnpm dat:view`, `pnpm dat:view:portable`.

`dat-pat --help` (or `dat-pat help`, or `--help` anywhere) prints USAGE
and exits 0 without running a command.

## 29A.2 Category identifiers

Stable identifiers:

```text
aperture
view-recognition
angle
paper-folding
cube-counting
form-development
```

Aliases accepted wherever a category is named (`--type`, `--categories`,
`--category-count`, `--category-difficulty`, config `categories` keys,
`regenerate --type`):

```text
keyhole            -> aperture
tfe                -> view-recognition
angles             -> angle
paper              -> paper-folding
cubes              -> cube-counting
form                -> form-development
```

(`aperture`, `view-recognition`, `angle`, `paper-folding`,
`cube-counting`, `form-development` themselves are of course accepted.)

## 29A.3 Difficulty levels

Five stable difficulty levels:

```text
1 = beginner
2 = easy
3 = medium
4 = hard
5 = expert
```

`--difficulty` accepts a numeric band, a named band, or an inclusive
range of either:

```bash
--difficulty 3
--difficulty medium
--difficulty 2-4
```

Weighted mixed generation:

```bash
--difficulty-mix "1:10,2:20,3:40,4:20,5:10"
```

Per-category overrides (repeatable; value is a band or range):

```bash
--category-difficulty aperture=4
--category-difficulty tfe=3-5
```

Internally retain the continuous difficulty score and component metrics. The score (`difficulty.raw` 0–100, `difficulty.normalized` 0–1) is derived from the measured difficulty components via `deriveDifficultyScore` in `@manipat/core` — a weighted mean of per-category subscores mapped from actual component values — never from the band label alone (re-audit P2-15). The CLI band is a target filter and the authoritative difficulty contract, not the complete difficulty model.

The batch engine keeps generating/rejecting candidates until the
requested accepted distribution is achieved or the attempt limit is
reached, in which case it fails atomically (no partial batch) with exit
code 4 and a message naming the levers that would help (mix bands,
relax dedup).

## 29A.4 Generation modes

`generate` takes an optional mode word. Mode resolution, in order:

1. an explicit mode word: `set`, `category`, `categories`, or `config`
   (anything else is an argument error);
2. otherwise `category` when `--type <category>` is given;
3. otherwise `config` when the `--config` file defines `categories`;
4. otherwise `set`.

### Whole-set generation (`set`, the default)

```bash
dat-pat generate set \
  --seed exam-001 \
  --difficulty 3 \
  --solutions key \
  --output ./output/exam-001.html
```

Category counts come from a profile file, default
`profiles/default-full-set.json` (15 per category, 90 total); alternate
profiles with `--profile`:

```bash
dat-pat generate set --profile ./profiles/practice-60.json
```

A profile is JSON with a `categories` object mapping category
identifiers/aliases to counts.

### Single-category generation (`category` / `--type`)

```bash
dat-pat generate category aperture --count 100 --difficulty 2
dat-pat generate --type view-recognition --count 50 --difficulty 4 --seed tfe-hard-01
dat-pat generate category paper-folding --count 200 --difficulty 3-5
```

`--count` defaults to 15 (or the config-file count for that category,
when a config supplies one).

### Multiple-category generation (`categories`)

```bash
dat-pat generate categories \
  --categories aperture,view-recognition,cube-counting \
  --count 50 \
  --difficulty 3
```

`--count` applies to every listed category (default 15 each).
Per-category counts (repeatable, applied in every mode, overriding the
mode/profile/config count for that category):

```bash
dat-pat generate categories \
  --category-count aperture=30 \
  --category-count view-recognition=30 \
  --category-count cube-counting=20
```

### Config-file generation (`config`)

```bash
dat-pat generate config --config ./dat-pat.config.json
dat-pat generate --config ./dat-pat.config.json   # config mode implied
                                                  # when the file has categories
```

See §29A.8 for the config schema. `generate config` with no config
categories and no `--category-count` is an error ("At least one category
is required"), as is any mode resolving to zero categories or a
non-positive/non-integer count.

### Seed

`--seed <string>`; fallback order is `--seed`, then the
`DEBUG_PAT_SEED` environment variable, then config `seed`, then the
literal default `manipat-default`.

## 29A.5 Generate options

```text
--solutions none|key|full   answer disclosure (default: none; §29A.6)
--include-explanations      legacy alias for --solutions full (only when
                            neither --solutions nor config solutions is set)
--include-meshes            NOT enabled: requesting it (flag or config
                            includeMeshes: true) is a configuration error
                            ("Mesh persistence is not enabled; use the
                            Three.js-compatible runtime render API")
--formats html              only "html" is supported; any other value or
                            list is a configuration error
--dedup near|exact|off      duplicate handling (default: near; §23.3)
--near-threshold <0..1>     scale on the calibrated near-duplicate radius
                            (1 = default radius, 0 = exact-only; only
                            with --dedup near)
--existing <path>           repeatable; load a persisted batch directory /
                            questions.jsonl / canonical exam HTML and seed
                            the duplicate detector + id guard, so the new
                            batch never repeats bank questions
--workers <n>               positive integer, default 1; >1 generates via
                            worker threads (generateBatchWithWorkers)
--time-limit-minutes <n>    positive integer; exam time limit written to
                            the manifest/cover (default: derived from the
                            question count)
--output <file.html>        explicit output path, used verbatim; must end
                            in .html (default: output/exam.html, §29A.6)
--offline                   strict offline enforcement (§29A.7)
--quiet                     suppress progress and the Output/Solutions lines
--json-progress             print batch stats as one canonical-JSON line
                            instead of the human progress report
--config <file.json>        configuration file (§29A.8)
--profile <file.json>       set-mode profile (default
                            profiles/default-full-set.json)
--seed / --difficulty / --difficulty-mix / --type / --count /
--categories / --category-count / --category-difficulty
                            see §29A.2–29A.4
--help                      print USAGE and exit 0
```

Duplicate handling in detail: the default `--dedup near` rejects exact
and near duplicates (semantic fingerprints, §23.3). `--dedup exact`
admits near duplicates; `--dedup off` admits repeats (duplicate ids are
still rejected). `--near-threshold` scales every per-type near threshold:
1 is the calibrated radius, 0 is exact-only, and it only applies with
`--dedup near` (combining it with `exact`/`off` via config is a
configuration error). Relax these for large low-difficulty batches
(e.g. hundreds of Paper/Cube difficulty-1 questions) whose
unique-question space saturates; mixing difficulty bands
(`--difficulty 1-2`) is usually the better first step. When rejection
was relaxed, the progress report says so explicitly.

## 29A.6 Output layout and `--solutions`

Default output artifact, when neither `--output` nor config `output` is
given:

```text
output/exam.html        (then output/exam-2.html, exam-3.html, … —
                         an existing file is never overwritten)
```

The default name **never contains the seed**, in any solutions mode: a
`--solutions none` file is the student-facing artifact, and a seed in
its filename would let anyone regenerate the full answer key (seed +
difficulty is the whole recipe). An explicit `--output`/config `output`
is used verbatim (resolved against the working directory) and must end
in `.html`.

`--solutions` controls what the file itself discloses:

```text
none (default)  Student-facing exam. Answers are stripped from the file
                itself: embedded data holds only {id, type, choiceCount}
                per question, the seed is withheld, and answer-bearing
                SVG data-* attributes are removed. Such a file cannot be
                fully validated or inspected (validate runs only a
                structural check, reports passed: false, exits 5).
key             Answer key appended; canonical questions embedded, so
                the file can be validated/inspected.
full            Answer key + explanations appended; canonical questions
                embedded. (--include-explanations is a legacy alias.)
```

The embedded manifest contains:

```text
engine version
schema version
CLI version
seed            EXCEPT in --solutions none files, where the manifest
                (and cover) seed is replaced by the withheld placeholder
                — the one manifest field that is not the real value
profile         (profile filename in set mode; otherwise the mode word)
requested category counts
accepted category counts
difficulty request
difficulty distribution
time limit minutes (only when --time-limit-minutes was given)
```

The embedded data envelope is `format: "manipat-exam-html-v1"` with
`dataKind: "stripped"` (none) or `"canonical"` (key/full).

## 29A.7 Offline-only guarantee

```bash
dat-pat generate set --offline
```

The generator already operates offline; `--offline` (or config
`offline: true`) is a strict enforcement switch that replaces the global
`fetch` with a rejecting stub, so any module attempting network access
fails. Only locally installed dependencies and local files are used, and
all output is written locally. Integration tests run generation with
`--offline`.

## 29A.8 CLI configuration file

```bash
dat-pat generate --config ./dat-pat.config.json
```

Config fields (all optional; unknown fields are ignored by the CLI
reader, but category/difficulty/dedup values are validated before
generation):

```json
{
  "seed": "practice-bank-v1",
  "output": "./generated/practice-bank-v1.html",
  "difficulty": 3,
  "categories": {
    "aperture": { "count": 100, "difficulty": 3 },
    "view-recognition": { "count": 100, "difficulty": 4 },
    "angle": { "count": 100, "difficulty": 3 },
    "paper-folding": { "count": 100, "difficulty": 3 },
    "cube-counting": { "count": 100, "difficulty": 2 },
    "form-development": { "count": 100, "difficulty": 4 }
  },
  "formats": ["html"],
  "solutions": "key",
  "includeExplanations": false,
  "includeMeshes": false,
  "offline": true,
  "dedup": "near",
  "nearThresholdScale": 1
}
```

Field notes:

- `difficulty`: number or string (band, name, or range, as
  `--difficulty`); a category entry is either a bare count or
  `{count, difficulty}` with the same difficulty forms.
- `formats`: only `["html"]` is accepted.
- `solutions`: `none|key|full`; `includeExplanations: true` is the
  legacy alias for `solutions: "full"` and only takes effect when
  neither `--solutions` nor `solutions` is set.
- `includeMeshes: true` is a configuration error (mesh persistence is
  not enabled), exactly like `--include-meshes`.
- `dedup` / `nearThresholdScale`: as `--dedup` / `--near-threshold`;
  `nearThresholdScale` outside 0–1, or combined with `dedup` other than
  `"near"`, is a configuration error.
- There are no config fields for workers, time limit, profile, count, or
  existing-bank paths; those are CLI flags only.

Precedence: command-line flags override config values (`--seed`,
`--output`, `--difficulty`, `--formats`, `--solutions`, `--dedup`,
`--near-threshold`). Boolean switches combine by OR (`--offline`,
`--include-explanations`, `--include-meshes` with their config fields).

## 29A.9 Additional commands

```bash
dat-pat validate <path>
dat-pat inspect <path|question-id> [--input <path>] [--output <file.html>]
dat-pat regenerate --seed <seed> --type <category> [--difficulty <band>]
                   [--question-id <id>] [--template <id>] [--output <file>]
dat-pat benchmark
dat-pat doctor
dat-pat list categories|difficulties|profiles
dat-pat --help
```

- `validate <path>`: full validation of a canonical exam HTML / JSONL /
  batch directory (Aperture via `validateAsync`, so zero-solution items
  are caught). Prints canonical JSON `{passed, questionCount, results}`;
  questions from an older engine/schema are counted, noted, and fail
  validation (§23.3 legacy rule) — regenerate them. A stripped
  (`--solutions none`) exam gets only a structural check, is reported
  `passed: false` with `mode: "stripped"`, and exits with the validation
  error code (5); validate the `--solutions key|full` export instead.
- `inspect`: diagnostic HTML page for one canonical question (assets,
  answer, validation, recipe/metadata/fingerprints/difficulty/
  explanation JSON). Target is a file/directory path, or a question id
  with `--input <directory-or-file>`; a bare id without `--input` is an
  argument error. `--output` defaults to `<question-id>.html` in the
  working directory. Stripped exams are rejected.
- `regenerate`: requires `--seed` and `--type`; `--difficulty` is a
  single band (numeric or named, default 3 — ranges are not accepted
  here). `--question-id` / `--template` select among the candidates the
  seed produces; no match is a configuration error. Prints the
  serialized question JSON to stdout, or writes it to `--output`.
- `benchmark`: no options. Mean generation milliseconds per category at
  difficulty 3 (100 questions each, 10 for view-recognition), as JSON.
- `doctor`: verifies Node ≥ 22, Manifold WASM initialization, Three.js
  voxel rendering, local write permissions, deterministic PRNG, SVG
  generation, and offline fetch blocking; prints `{checks, passed}`.
- `list`: `categories` (the six identifiers), `difficulties`
  (1 beginner … 5 expert), or `profiles` (`default-full-set`).

Viewer bins (canonical input only — a stripped `--solutions none` file
is rejected):

```bash
dat-pat-viewer <generated-question-file> \
  [--category <3d-category>] [--question-id <id>] \
  [--host 127.0.0.1] [--port 4173] [--dry-run]

dat-pat-portable-viewer <generated-question-file> \
  [--output <interactive.html>] [--category <interactive-category>] \
  [--question-id <id>]
```

- `dat-pat-viewer` serves the interactive viewer locally
  (`--host` default `127.0.0.1`, `--port` default 4173, valid 1–65535;
  `--dry-run` builds the payload and prints a summary without serving).
  `--category` / `--question-id` select which question(s) to show.
- `dat-pat-portable-viewer` writes one self-contained interactive HTML
  (runtime embedded, no server needed). `--output` defaults to
  `<input-basename>.interactive.html` beside the input file.
- Unknown options to either viewer bin are an error (exit 1).

## 29A.10 Progress output

Human progress report, as printed by the code (category lines only for
requested categories; answer-letter distribution, difficulty-fallback
and Aperture similarity-band-fallback lines appear only when non-zero;
the dedup line only when rejection was relaxed). Illustrative values:

```text
DAT PAT Generator

aperture           15 accepted; answers A:3 B:3 C:3 D:3 E:3
view-recognition   15 accepted; answers A:4 B:4 C:4 D:3
angle              15 accepted; answers A:4 B:4 C:4 D:3
paper-folding      15 accepted; answers A:3 B:3 C:3 D:3 E:3
cube-counting      15 accepted; answers A:3 B:3 C:3 D:3 E:3
form-development   15 accepted; answers A:4 B:4 C:4 D:3

90 questions accepted of 124 generated candidates; 34 rejected (2 exact duplicates, 5 near duplicates, 20 validation, 7 group rollback); 3/97 attempts failed
Output: /path/to/output/exam.html
Solutions: none (answers stripped from the file; not validatable — use --solutions key|full for a canonical copy)
```

With `--solutions key|full` the last line reads
`Solutions: key (canonical questions embedded; file can be validated)`.
There is no profile/seed/difficulty header and no per-category rejected
count in the report; do not add them back without changing the code.

Also provide:

```bash
--quiet          suppress the progress report and Output/Solutions lines
--json-progress  print the batch stats object as one canonical-JSON line
                 (the Output/Solutions lines still follow, unless --quiet)
```

for scripts/agents.

## 29A.11 Exit codes

```text
0 success (including --help)
1 invalid CLI arguments
2 configuration error
3 initialization/runtime dependency failure
4 requested generation target not achieved
5 validation failure
6 output/write failure
7 determinism check failure
```

## 29A.12 Acceptance criteria

The offline CLI is complete when all of the following work (note
`--solutions key` wherever the result must be validated — the default
`none` file is stripped and only structurally checkable):

```bash
dat-pat generate set --seed demo --difficulty 3 --offline --solutions key --output ./output/demo.html
dat-pat validate ./output/demo.html

dat-pat generate category aperture --count 100 --difficulty 1 --solutions key
dat-pat generate category tfe --count 100 --difficulty 5 --solutions key
dat-pat generate categories --categories aperture,angle,cubes --count 20 --difficulty 2-4 --solutions key
dat-pat generate --type angle --count 15 --difficulty 3
dat-pat generate --config ./dat-pat.config.json
dat-pat inspect ./output/demo.html --output ./output/inspect.html
dat-pat regenerate --seed demo --type angle --difficulty 3
dat-pat benchmark
dat-pat doctor
dat-pat list categories
dat-pat --help
```

Additional requirements:

- repeated execution with identical version/config/seed produces identical canonical question data and hashes;
- all six categories can be generated without network connectivity;
- difficulty bands are enforced by each category's validator/scorer;
- full-set generation can use one global difficulty or category-specific difficulties;
- CLI can generate tens of thousands of candidates in batch mode;
- rejected candidates never enter the final standalone document;
- generation statistics include accepted/rejected counts by category, difficulty, and rejection reason.


# 30. Performance Strategy

## 30.1 First optimize correctness

Do not prematurely optimize TFE or Boolean operations.

## 30.2 Use workers

Batch generation should use worker threads/processes with separate Manifold WASM contexts where required.

## 30.3 Cache deterministic intermediates

Cache by content hash:

- generated canonical solid recipe;
- canonical mesh;
- projection;
- edge model;
- fingerprints.

## 30.4 Limit mesh complexity

Primitive segmentation should be sufficient for clean display without excessive triangles.

Use configuration by question type.

---

# 31. Testing Strategy

## 31.1 Unit tests

Core:

- vector math;
- matrices;
- reflection;
- projection frames;
- coordinate snapping;
- segment intersection;
- collinearity;
- canonical hashing.

Geometry:

- primitive dimensions;
- Boolean expected volume;
- projection bounds;
- cross-section validity.

## 31.2 Property-based tests

Especially important for procedural systems.

Examples:

```text
same seed ⇒ same question
different fork namespace doesn't perturb sibling stream
reflection twice ⇒ original point
normalize twice ⇒ same normalized geometry
projected silhouette invariant to translation along view axis
cube exposedFaces ∈ [0,6]
fold then exact unfold ⇒ original punch coordinates
```

Use a property-testing library if desired.

## 31.3 Readable golden tests

(Updated batch 6, 2026-12-30: the provenance-unknown golden SVGs were
removed.) Store hand-derived readable expectations in
`fixtures/readable-golden.json` — segment tables, face adjacency, hole sets,
painted-face tallies, answers with reasons — at production parameters, and
assert generated output against them. Fingerprint goldens are secondary.

## 31.4 Solver tests

Every generator test must independently run its validator.

Avoid tests that merely assert "generator returned something."

## 31.5 Fuzzing

Run random seeds continuously:

```text
100k Aperture candidates
100k TFE candidates
100k fold sequences
...
```

Crash, timeout, invalid geometry and ambiguity rates must be recorded.

---

# 32. Benchmarks

Create benchmark suites.

## 32.1 Manifold CSG

Test:

- union;
- difference;
- intersection;
- projection;
- mesh extraction.

Datasets:

- 10 primitives;
- 100 compound templates;
- nested subtraction;
- near-coplanar cases;
- cylinder/block interactions.

Metrics:

```text
ops/sec
P50/P95/P99 latency
peak memory
triangle count
invalid output count
```

## 32.2 TFE

Measure:

```text
mesh→logical faces
edge extraction
visibility classification
segment merge
SVG generation
```

## 32.3 Batch throughput

Target after correctness:

```text
>= tens of accepted simple questions/second/core
```

Do not make a hard SLA until real measurements exist.

---

# 33. Error Handling

Use typed errors.

```ts
class GeometryGenerationError extends Error {}
class DegenerateGeometryError extends Error {}
class AmbiguousQuestionError extends Error {}
class ProjectionError extends Error {}
class ValidationError extends Error {}
```

Candidate-generation errors should normally reject a candidate rather than crash an entire batch.

Systemic errors should stop the worker.

---

# 34. Logging and Diagnostics

Each candidate should optionally emit trace information:

```text
candidateId
seed
templateId
parameters
generation duration
mesh triangles
validation failures
difficulty
fingerprints
```

Support:

```text
DEBUG_PAT_SEED=<seed>
```

to reproduce one failure.

---

# 35. Implementation Phases

## Phase 0 — Foundation

Deliver:

- monorepo;
- TypeScript;
- pnpm;
- Vitest;
- Manifold initialization;
- core vectors;
- seeded PRNG;
- SVG writer;
- Three.js adapter shell.

Acceptance:

```text
Manifold cube renders in Three.js
cube projects to CrossSection
CrossSection exports through custom SVG
same seed produces same serialized output
```

---

## Phase 1 — Aperture MVP

Implement primitives:

- cuboid;
- cylinder;
- wedge;
- prism;
- extruded polygon.

Features:

- union boss;
- notch;
- slot;
- cylindrical hole.

Templates: at least 10.

Implement:

- arbitrary orientation;
- `project()` silhouette;
- SVG answer rendering;
- 4 distractors;
- uniqueness validator;
- difficulty prototype.

Acceptance:

```text
>= 1,000 deterministic candidate generations without crash
>= 95% of accepted questions reproduce byte-equivalent canonical geometry metadata
100% accepted questions have exactly one valid answer
manual review sample demonstrates useful visual variety
```

---

## Phase 2 — Three.js Pictorial Renderer

Implement:

- object adapter;
- orthographic camera;
- isometric view;
- edge overlay;
- fixed framing;
- explanation highlight.

Acceptance:

```text
all Phase-1 objects render consistently
no clipping
consistent apparent scale
rotation/highlighting demo works
```

---

## Phase 3 — TFE MVP

Implement:

- mesh adjacency;
- logical face grouping;
- logical edges;
- front/top/end frames;
- hidden-line classification;
- collinear merging;
- SVG render;
- golden fixtures.

Acceptance:

```text
100% golden objects match expected views
no raw triangle diagonals
no duplicate projected segments
stable output across runs
```

Do not proceed to large-scale TFE generation before this phase is trustworthy.

---

## Phase 4 — TFE Question Generation

Implement:

- TFE templates;
- distractor mutations;
- answer uniqueness;
- view fingerprinting;
- difficulty metrics;
- structured explanation.

Acceptance:

```text
>= 1,000 accepted questions
0 known ambiguous items in automated validation
manual review confirms distractor plausibility
```

---

## Phase 5 — Angle Discrimination

Implement:

- vector generator;
- exact solver;
- SVG;
- randomized ray lengths/orientations;
- difficulty by angular separation;
- anti-cue validator.

Acceptance:

```text
ranking mathematically unique
same-seed determinism
no systematic visual cues in generated distribution
```

---

## Phase 6 — Paper Folding

Implement:

- polygon paper;
- fold lines;
- reflection;
- polygon split;
- layer states;
- punches;
- exact unfolding;
- SVG fold-step rendering;
- distractors.

Acceptance:

```text
reflection property tests pass
fold/unfold round-trip fixtures pass
unique answer validator required
no ambiguous punch boundary positions (a punch centered exactly on a fold
line/edge is the supported half-hole case, §19.4, completed to a full round
hole on unfolding — batch 4)
```

---

## Phase 7 — Cube Counting

Implement:

- voxel model;
- structure templates;
- exposure solver;
- Three.js instanced renderer;
- answer generation;
- visual-quality validator.

Acceptance:

```text
solver verified exhaustively on small grids
all generated structures connected
manual visibility sample acceptable
```

---

## Phase 8 — Form Development

Implement:

- logical polyhedron;
- face adjacency;
- net unfolding;
- overlap detection;
- fold verification;
- markings/patterns;
- distractors.

Acceptance:

```text
cube/prism/pyramid fixtures unfold and refold exactly
invalid nets rejected
answer uniqueness enforced
```

---

## Phase 9 — Unified Question Bank

Implement:

- common schema;
- content hashes;
- fingerprints;
- duplicate detector;
- JSONL export;
- batch workers;
- metrics;
- CLI inspector.

Acceptance:

```text
mixed six-type batch generation works
questions fully reproducible from stored recipe
duplicate checks operate across batches
```

---

# 36. AI Coding Agent Work Rules

The implementation agent must follow these rules.

## 36.1 Before coding

For each phase:

1. inspect current repository;
2. read this specification;
3. identify exact acceptance criteria;
4. write/update tests first for math-heavy components;
5. implement smallest correct vertical slice;
6. run tests;
7. inspect generated artifacts;
8. commit logically grouped changes.

## 36.2 Never invent hidden assumptions

Place ambiguous domain choices into explicit configuration constants.

Examples:

```text
right-side vs left-side END view
hidden-line convention
aperture exact-match vs containment
paper-fold punch boundary policy
cube painting convention
```

Decisions already made (2026-12-30) — do not reopen without the user:

```text
END view = right-side (camera at +X), FRONT camera at -Y looking toward +Y (§5.1)
Aperture rotation/mirror variants of the correct silhouette are equivalent
  correct openings, never distractors (§16.3; full equivalence check implemented in batch 2)
Paper half-holes supported: punch may sit on a fold line/edge, half-circle
  while folded, mirror-completed to a complete round hole when unfolded;
  final pattern never contains half-holes (§19.4; implemented in batch 4,
  with partial folds and peel-back layer-stack folds)
```

Batch 4 question-type completion (implemented 2026-12-30): Form face
patterns in face-local anchor coordinates with solver-judged identity/
orientation/chirality, mirror/swap/orientation distractors, seven solid
families, spanning-tree nets, planarity-checked deformations; TFE cylinder
boss/through-hole, wedge and rounded-edge vocabulary with admission-filtered
distractors; Paper partial folds, peel-back layer-stack folds and half-hole
placement; Cube floating cubes per Research §9.2 (single side-face anchor,
nothing beneath; edge/corner contact alone is not a connection) with the
§9.3 bottom-face rule as originally implemented (never painted,
grounded/stacked/floating — superseded 2026-12-30: only the
ground-resting bottom is unpainted, a floating underside is painted;
see §20.3) and
single-cube picture-signature ablation; Aperture base+1-3-feature keyhole
vocabulary, semantic near-miss distractors proven non-equivalent and
non-containing, 6-direction entry including inversion, distractor quality
floors. The difficulty-system rebuild followed in batch 5 (implemented 2026-12-30; see §24).

## 36.3 No pixel-based correctness

Pixels may be used for visual regression only.

Ground truth must use:

```text
geometry
topology
vectors
polygons
visibility
discrete voxel state
```

## 36.4 Preserve provenance

Whenever feasible, retain source feature IDs through:

```text
recipe
→ solid
→ logical face
→ logical edge
→ projected edge
→ SVG element
→ explanation
```

## 36.5 Reject aggressively

A smaller high-quality accepted bank is preferred over keeping marginal candidates.

## 36.6 Do not silently repair ambiguous questions

If validation detects ambiguity:

```text
reject
record reason
```

Generate a new candidate.

---

# 37. Coding Standards

Use:

- strict TypeScript;
- no `any` except isolated third-party boundary with explanation;
- immutable tuples for vectors where practical;
- pure math functions;
- explicit ownership/disposal of WASM/Three.js objects;
- exhaustive discriminated unions;
- no global mutable RNG;
- no magic tolerances;
- no rendering calls inside solvers.

Each public function should have:

- clear input units/conventions;
- deterministic behavior statement;
- error behavior;
- tests.

---

# 38. Core Invariants

These invariants must remain true.

```text
I1. same recipe + same version = same canonical question

I2. every accepted question has exactly one mathematically valid answer

I3. every accepted question passes geometry and renderability validation

I4. renderer output never determines answer truth

I5. question-type semantics remain isolated from generic geometry kernel

I6. geometric tolerances are centralized

I7. projection axes are globally consistent

I8. raw triangulation edges never appear as semantic TFE edges by default

I9. provenance survives far enough to support structured explanations

I10. duplicate/equivalent choices are rejected
```

---

# 39. Initial API Targets

Example high-level API (signatures as implemented in
`packages/question-bank/src/engine.ts`):

```ts
const engine = await createPatEngine(); // defaults to ENGINE_VERSION (0.2.0)

const question = await engine.generate({
  type: "aperture",
  seed: "example-001",
  difficulty: 3,
});

// Synchronous validation. For Aperture this cannot run the independent
// solver, so a structurally-passing Aperture question returns
// status: "incomplete" / passed: false — never a silent pass.
const syncResult = engine.validate(question);

// Complete verdict, including the Aperture solver (CLI validate and
// batch generation use this path).
const result = await engine.validateAsync(question);

// render takes no options argument; it returns the question's assets.
const assets = engine.render(question); // readonly QuestionAsset[]
```

Batch (one category, one difficulty band — there is no
`difficultyRange` option; ranges/mixes are a `generateBatch`/
`BatchConfig` concern, §29):

```ts
for await (const question of engine.generateBatch({
  type: "view-recognition",
  count: 1000,
  seed: "batch-2026-01",
  difficulty: 3, // optional single band 1-5; seeds are `${seed}:${index}`
})) {
  // persist
}
```

---

# 40. First Vertical Slice

The AI agent should begin with this exact implementation target:

```text
Template:
cuboid + rectangular notch + cylindrical boss

Input:
seed

Output:
1. serialized procedural recipe
2. Manifold solid
3. canonical mesh statistics
4. isometric Three.js preview
5. arbitrary orthographic silhouette
6. correct aperture SVG
7. four controlled distractor SVGs
8. automatic uniqueness validation
9. structured explanation JSON
10. deterministic fingerprint
```

This vertical slice validates:

- Manifold;
- 3D primitives;
- Boolean composition;
- seeded randomness;
- projection;
- CrossSection;
- SVG;
- distractors;
- validator;
- provenance;
- Three.js integration.

Do this before implementing the full primitive catalog.

---

# 41. Recommended Initial Object Templates

Implement in this order:

```text
T01 cuboid-notch
T02 cuboid-wedge
T03 cuboid-cylinder-boss
T04 cuboid-through-hole
T05 cuboid-slot
T06 stepped-block
T07 L-prism
T08 T-prism
T09 cuboid-wedge-slot
T10 prism-cylinder-cut
T11 block-half-cylinder-groove
T12 block-two-level-step
```

Each template should specify:

- valid parameter ranges;
- minimum feature sizes;
- allowed feature locations;
- allowed question types;
- known symmetry hazards;
- preferred camera/orientation ranges;
- difficulty tendencies.

---

# 42. Security and Robustness

Although this is geometry generation, treat external recipe input as untrusted.

Apply limits:

```text
max operations
max triangles
max polygon vertices
max recursion depth
max fold count
max voxel grid dimension
max net face count
generation timeout
```

Batch workers should terminate pathological candidates.

---

# 43. Licensing and Content Policy

Generate **original procedural DAT-style material**.

Do not ingest, reproduce or derive questions directly from active/proprietary exam items.

Use official materials to understand:

- question taxonomy;
- test concepts;
- terminology;
- high-level format.

Keep generated object recipes and questions independently authored by the engine.

Review dependency licenses before production distribution.

---

# 44. Source References

Primary technical references to consult during implementation:

- ManifoldCAD JavaScript/WASM User Guide  
  https://manifoldcad.org/docs/jsuser/

- Manifold class documentation (`project`, `slice`, `extrude`, mesh operations)  
  https://manifoldcad.org/docs/jsuser/classes/Manifold.html

- Three.js documentation  
  https://threejs.org/docs/

- Three.js OrthographicCamera  
  https://threejs.org/docs/pages/OrthographicCamera.html

- Three.js EdgesGeometry  
  https://threejs.org/docs/pages/EdgesGeometry.html

- Three.js SVGRenderer  
  https://threejs.org/docs/pages/SVGRenderer.html

- Canadian Dental Association DAT information / candidate guides  
  https://www.cda-adc.ca/en/becoming/dat/

Important implementation principle from the technical references:

```text
Manifold supplies robust 2D/3D geometry.
Three.js supplies interactive visualization.
The PAT engine supplies exam semantics and mathematical correctness.
```

---

# 45. Definition of Done for Version 1

Version 1 is complete when:

- all six PAT generators exist;
- every question is deterministic;
- all generators have automated solvers;
- all generators have automatic uniqueness validators;
- all question types emit SVG;
- 3D-relevant types have Three.js visualization;
- TFE views use logical/visibility-aware edges;
- Paper Folding tracks layers exactly;
- Cube Counting uses discrete voxel truth;
- Form Development verifies folding topology;
- projection/answer fingerprints are stored;
- duplicate detection exists;
- difficulty components are recorded;
- structured explanations exist;
- CLI batch generation works;
- accepted questions can be regenerated exactly;
- test suites and golden fixtures pass;
- batch fuzz tests produce no uncaught geometry crashes;
- candidate rejection telemetry is available.

---

# 46. Recommended Implementation Order

Use this order exactly unless testing reveals a blocking Manifold limitation:

```text
1. Core + Manifold wrapper
2. Deterministic RNG
3. Primitive/feature grammar
4. SVG
5. Aperture vertical slice
6. Three.js visualization
7. Aperture production generator
8. TFE geometry/hidden-line engine
9. TFE production generator
10. Angle
11. Paper Folding
12. Cube Counting
13. Form Development
14. Unified difficulty model
15. Question bank / fingerprints
16. Batch workers
17. Inspector/playground
18. Large-scale fuzzing/benchmarking
```

Aperture is the proof that Manifold can serve as the geometric foundation.  
TFE is the proof that the architecture can support the hardest line-drawing requirement.  
Only after both are correct should the project expand aggressively across the remaining PAT families.
