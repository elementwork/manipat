# Printable Answers and Explanations

`pnpm dat generate` has three solution modes, selected with
`--solutions none|key|full`. The mode controls both what is printed and
what question data is embedded in the file — the two are not separable.

| Mode | Printed pages | Embedded data | Intended holder |
|---|---|---|---|
| `none` (**default**) | questions, choices, blank Answer Sheet | stripped: only `{id, type, choiceCount}` per question | students |
| `key` | exam + compact Answer Key | full canonical questions | teacher / grader |
| `full` | exam + Answer Key + explanations | full canonical questions | teacher / grader |

## `none` (default): stripped student file

`none` is the student-facing export, and it is stripped in the file
itself, not merely unprinted:

- the embedded `manipat-exam-data` holds only `{id, type, choiceCount}`
  per question — no `correctChoiceIndex`, explanations,
  mutation/distractor reasons, fingerprints, recipes/geometry, or
  per-question seeds;
- the seed is withheld from the manifest and cover page (shown as
  `withheld (solutions=none)`), because seed + difficulty is the whole
  recipe: anyone holding the seed could regenerate the answer key;
- answer-bearing SVG `data-*` attributes are scrubbed from the printed
  artwork.

Printed questions and choices are unchanged. But because the answers
were withheld, a `none` file **cannot** be fully validated (`validate`
runs only a structural check, reports `passed: false`, and exits with
the validation error code), inspected, opened in the development
viewer, or used as the source for the portable study exam — those
workflows reject it with `StrippedExamDataError`. Keep a `key` or
`full` export of the same seed/configuration for them.

## `key` / `full`: canonical teacher files

Only `key` and `full` embed the canonical questions (answers,
explanations, recipes, fingerprints, seeds), which is what makes them
validatable, inspectable, and usable in the viewer/portable workflows.
`key` appends a compact Answer Key after the blank Answer Sheet;
`full` additionally appends detailed category-specific explanations.
Because they disclose the answers and the seed, treat both as teacher
files: do not hand them to students.

```bash
# Default: stripped student exam (no answer key, no embedded answers)
pnpm dat generate set --seed exam-001 --offline \
  --solutions none --output ./output/student.html

# Append a compact Answer Key (canonical, validatable)
pnpm dat generate set --seed exam-001 --offline \
  --solutions key --output ./output/exam-001-key.html

# Append Answer Key plus detailed category-specific explanations
pnpm dat generate set --seed exam-001 --offline \
  --solutions full --output ./output/exam-001-solutions.html
```

> **Warning: never name a `none` file after its seed.** An explicit
> `--output ./output/exam-001.html` for a student file leaks the seed
> in the filename and defeats the stripping. Use a seed-free name such
> as `student.html` or `exam.html`. `key`/`full` files may keep the
> seed in their names — they already embed the seed and the answers.
> Without `--output` (and no config `output`), generation writes
> `./output/exam.html` — never named after the seed, and never
> overwriting an existing file (`exam-2.html`, `exam-3.html`, …).

`--include-explanations` is a backward-compatible alias for `--solutions full`.

The same setting can be supplied in a JSON config as:

```json
{
  "solutions": "full"
}
```

The legacy config field `"includeExplanations": true` also maps to full solutions.

## Solution truth

Solution pages do not infer answers from rendered pixels. They consume the already-validated canonical question fields:

- `correctChoiceIndex`;
- structured category `explanation` data;
- correct choice SVG when the category has a visual answer.

The renderer formats those fields into human-readable explanations for all six PAT categories.

## Portable study exam

The portable study exam **requires a canonical source**: generate the
source exam with `--solutions key` or `--solutions full` first. A
stripped `--solutions none` source is rejected
(`StrippedExamDataError`), because the Study Tools drawer needs the
withheld answers:

```bash
pnpm dat generate set --seed exam-001 --offline \
  --solutions key --output ./output/exam-001-key.html
pnpm dat:view:portable ./output/exam-001-key.html
```

The portable Study Tools drawer reads the embedded canonical question data and can reveal **Check Answer** and **Show Explanation** interactively while keeping the original exam pages intact — so the portable file is a study/teacher artifact, not a student exam.

## Older files

Stored questions and exam files from older engines (0.1.0-era, without
`schemaVersion` / `difficultyComponents`) must be regenerated with the
current engine rather than reused; in particular, `--solutions none`
files produced before stripped export existed still embed canonical
answers, so regenerate them before handing anything to students.
