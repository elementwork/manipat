# Repository Guidelines

## Project Structure & Module Organization

This project is a pnpm TypeScript monorepo for generating deterministic DAT Perceptual Ability Test content. Shared foundations belong in `packages/core`, `packages/geometry`, `packages/svg`, and `packages/renderer-three`. Keep question-family logic isolated in `packages/pat-*`; place storage and command-line functionality in `packages/question-bank` and `packages/cli`. Interactive viewer code lives in `packages/renderer-three`, `packages/cli` (viewer/portable entry points), and `runtime/`; reusable geometry fixtures and the readable-golden expectations live in `fixtures/` (`fixtures/readable-golden.json`). There is no `apps/` directory and no golden-SVG store (the provenance-unknown `test/golden/*.svg` files were removed in batch 6). Treat `docs/dev/implementation_spec.md` as the engineering authority and `docs/dev/pat_research_reference.md` as the domain reference.

## Build, Test, and Development Commands

- `pnpm install` installs all workspace dependencies.
- `pnpm build` compiles every package.
- `pnpm lint` runs the repository ESLint rules.
- `pnpm test` builds first, then runs the Vitest suites (the script is `pnpm build && vitest run`, so no separate `pnpm build` is needed before it).
- `pnpm dat generate set --seed exam-001 --difficulty 3 --offline --solutions key --output ./output/exam-001.html` creates a reproducible, validatable exam (the default `--solutions none` is a stripped student file that cannot be validated or inspected; without `--output` it lands in `./output/exam.html`, never named after the seed).
- `pnpm dat generate category tfe --count 10 --difficulty 4 --seed tfe-001 --offline --solutions key --output ./output/tfe-001.html` generates one category.
- `pnpm dat validate ./output/exam-001.html` validates a canonical exam HTML / JSONL / batch directory.
- `pnpm dat inspect ./output/exam-001.html --output ./output/inspect.html` produces a local diagnostic page.
- `pnpm dat benchmark` runs the generation benchmark; `pnpm dat doctor` checks the environment; `pnpm dat list categories|difficulties|profiles` lists options.

## Coding Style & Naming Conventions

Use strict TypeScript, ESM, two-space indentation, and ESLint-clean code. Name packages and directories in kebab-case, values and functions in camelCase, and types/classes in PascalCase. Avoid `any`, global mutable RNGs, and magic tolerances. Prefer pure math functions, immutable vector tuples, and exhaustive discriminated unions. Explicitly dispose of WASM and Three.js resources. Solvers must never call renderers.

## Testing Guidelines

Place `*.test.ts` files in each package's `test/` directory; the exceptions are the root `test/` directory (cross-package integration, e.g. `test/phase0.integration.test.ts`) and `runtime/runtime.test.ts` beside the runtime sources. Cover math with unit and property tests, generators with independent solver/validator checks (solvers never read `targetFingerprint`/`correctChoiceIndex`; Aperture needs `PatEngine.validateAsync` — synchronous validation cannot detect a zero-solution Aperture question), readable-golden expectations in `fixtures/readable-golden.json`, and procedural behavior with seeded fuzz tests. A generator returning output is not sufficient: accepted questions must be deterministic, renderable, unambiguous, and have exactly one valid answer.

## Commit & Pull Request Guidelines

Use short imperative commit subjects and group related changes logically. Pull requests should explain behavior, list verification commands, link relevant issues, and include screenshots or generated artifacts for visual changes.

## Agent Workflow & Safety

Before coding, read the specification, follow its implementation order, identify acceptance criteria, and test math-heavy changes first. Inspect generated artifacts before finishing. Derive correctness from geometry, topology, or discrete state—never pixels. Bound untrusted recipe complexity, review dependency licenses, and generate only original DAT-style content.
