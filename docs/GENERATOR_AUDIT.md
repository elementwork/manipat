# PAT generator audit · engine 0.2.0

The acceptance target is an original 90-item practice form with six blocks of 15, a 60-minute time budget and one keyed choice per item. Difficulty bands control the task geometry and alternatives. No equating study or student response data is available.

## Findings and corrections

| Family | Failure or shortcut | Current control |
| --- | --- | --- |
| Keyhole | Scalar extrusion taper collapsed one axis. An edge could span a notch while every vertex remained inside. | Pass two explicit scale components to Manifold. Split containment checks at boundary intersections. Include close proportion errors from level 3, with a 6.5% axis change in the expert candidate pool. |
| Top–front–end | Front visibility was computed from the back. A tiny edge could be the only dashed-line difference. | With +Y pointing back, cast front rays along +Y from −Y. Match the 3D camera and print scale. Use internal coordinate shifts of 9, 7 and 5 normalized units at levels 3–5. At levels 4–5 combine a position error and a visibility error when both are available. Require 10 units for visibility toggles. |
| Angle ranking | The most common sequence of pairwise comparisons exposed the key. Rays could cross labels. | Cross the two adjacent pair comparisons and fit each drawing into a separate cell by uniform scaling. Minimum gap floors in degrees are 9, 6, 3.5, 2.2 and 1.35. Orientations cover a full turn. |
| Hole punching | The solver trusted stored fingerprints. A diagonal crease could move under a later punch. | Invert each punch through all folds and compare the resulting set with the forward layer simulation. Reject crease hits. Hard sets use two punches and five equal-count alternatives. Expert items combine diagonal and axial folds. |
| Cube counting | A rear column could disappear. The median choice often gave away the answer. | Build from front to rear. Check both triangular halves of each top along the isometric ray. Keep at least one half visible. Randomize the position of the correct count in a five-number interval. Retain groups of up to three questions per figure. |
| Form development | Every choice tested dimensions alone. Some crown profiles could overhang their side walls. | Bound the crown and use three shaded panels on expert nets and a seeded share of hard nets. Include a dimensionally correct distractor with two visible panels exchanged. Check face distances and shading. |

## Reproduce the review

Run from the repository root after installing the locked dependencies.

```bash
pnpm build
pnpm lint
pnpm test
for band in 1 2 3 4 5; do
  pnpm dat generate set --workers 3 --difficulty "$band" --offline --seed qa-expert --output "./output/set$band.html"
  pnpm dat validate "./output/set$band.html"
done
pnpm dat generate set --difficulty 5 --offline --seed qa-expert --output ./output/serial.html
cmp ./output/set5.html ./output/serial.html
pnpm dat generate set --difficulty 5 --offline --seed qa-expert --solutions full --output ./output/review.html
```

At print scale, inspect the first aperture for a solid upper face, check TFE line visibility, compare the four angle cells, follow both punches, trace the rear column tops and match shaded panels to the end profiles. Check answer letters and page heights in Letter portrait.

## Scope and compatibility

- Preserve the previous engine revision for exact regeneration of old records. The CLI replays embedded records tagged with the current engine version. A structural check on other versions reports `replay: false` and may flag legacy defects. This check does not authenticate the surrounding HTML.
- Keyhole scoring uses exact principal outer contours. The containment helper tests a fixed placement. Free rotation, translation and arbitrary insertion paths are outside this model.
- TFE uses sampled occlusion and a known source solid. The solver checks that solid's target view. It does not enumerate every possible solid consistent with two views.
- Paper uses the 4×4 center grid with up to three folds. Cube figures use supported columns. Top visibility reduces occlusion ambiguity without proving unique reconstruction of every possible voxel assembly.
- Shaded questions use convex profile prisms with uniform face fills. Directional graphics and general non-convex folding remain outside this generator.
- To calibrate difficulty, collect blinded first-attempt times, accuracy and distractor selections per category and band. Review items with high omission rates and non-functioning distractors before changing thresholds.

## Reference material

[Research reference](dev/pat_research_reference.md) · [Engineering specification](dev/implementation_spec.md) · [Erudition PAT overview](https://eruditionprep.com/dat/pat/test-structure) · [Public question-type guides](dev/links.md). The generated items use local geometry and seeded inputs.
