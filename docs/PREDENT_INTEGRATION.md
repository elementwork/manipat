# Predent Integration Runtime

ManipAT is consumed by Predent as a **local, pinned library**, not as an online service.

## Boundary

The supported application-integration surface is `runtime/`, whose package identity is `@manipat/runtime`. The runtime wraps the canonical `packages/question-bank` engine and deliberately separates active-client presentation data from trusted scoring data.

```text
Predent repository
  vendor/manipat/            pinned Git submodule commit
    runtime/                 @manipat/runtime
    packages/...             canonical ManipAT engine internals

Predent server
  -> imports vendor/manipat/runtime/dist/index.js
  -> generates and validates locally
  -> persists trusted private record server-side
  -> returns only PublicPatQuestion to the browser
```

There is no ManipAT HTTP endpoint, hosted generation service, or runtime network dependency.

## Upgrade model

Predent pins one exact ManipAT Git commit through its submodule. Updating ManipAT does not change a deployed Predent build until Predent deliberately updates that pointer and passes its integration/regression tests.

Recommended upgrade sequence:

1. Change and validate ManipAT independently.
2. Merge/release the desired ManipAT revision.
3. Update Predent's `vendor/manipat` submodule pointer to that exact revision.
4. Rebuild the ManipAT runtime inside Predent's build.
5. Run Predent type checks, server tests, PAT integration tests, production build, and visual regression corpus.
6. Deploy only after those gates pass.

## Runtime API

```ts
const runtime = await createPatRuntime();

const generated = await runtime.generateQuestion({
  type: "angle",
  seed: "server-owned-seed",
  difficulty: 4,
});
```

> **Known limitation (code, not docs — annotated, not fixed here):** `PatRuntime` currently validates each generated question with the synchronous `PatEngine.validate()`. For Aperture that validation is solver-incomplete and returns `status: "incomplete"` with `passed: false` for an otherwise-passing question (it cannot detect a zero-solution Aperture question; `validateAsync()` is the complete verdict). Because the runtime treats `passed: false` as rejection, `generateQuestion` / `generateCandidateGroup` / `generateBatch` / `regenerate` currently **throw for Aperture** instead of returning a question. Do not rely on runtime Aperture generation until the runtime switches to `validateAsync()`; the other five categories are unaffected. (This is also why the example above uses `angle`, not `aperture`.)

Synchronous-validation contract for direct engine users: `validate()` returns `status: "incomplete"` + `passed: false` for solver-incomplete Aperture results — never a silent pass. Treat `incomplete` as not-validated and use `validateAsync()` (CLI `validate` and batch generation already do).

The important split is:

- `generated.publicQuestion`: safe active-question payload for a browser.
- `generated.privateRecord`: server-only provenance, answer, and solution data.

`PublicPatQuestion` excludes:

- canonical seed
- canonical question id
- correct choice index
- solution/explanation
- solver result
- validator internals
- fingerprints/provenance

Predent should assign its own opaque `instanceId` and persist the private record before issuing the public payload.

## Geometry startup

`createPatEngine()` no longer initializes Manifold eagerly. Aperture and View Recognition lazily initialize the memoized Manifold kernel on first use. Angle Ranking, Paper Folding, Cube Counting, and Form Development can start without paying the 3D kernel initialization cost.

## Versioning

Current actual values:

- `MANIPAT_RUNTIME_VERSION = "0.2.0"` — API/runtime version.
- `MANIPAT_QUESTION_SCHEMA_VERSION = 2` — persisted public/private question record schema.
- Canonical `engineVersion = "0.2.0"` and `schemaVersion = 2` on every question.

> **Known inconsistency:** `runtime/package.json` still declares `"version": "0.1.0"`, while `MANIPAT_RUNTIME_VERSION` and every `packages/*/package.json` are `0.2.0`. Trust the exported constants / `getEngineInfo()`, not the runtime package.json version, until that file is bumped.

Predent should persist all three relevant values with immutable question instances so historical attempts remain attributable after future upgrades.

**Legacy questions are rejected, not migrated:** questions stamped with any other engine/schema version (e.g. engine `0.1.0` / schema 1, or missing `metadata.difficultyComponents`) fail validation in all six categories with a readable "regenerate with the current engine" reason. Stored banks from older engines must be regenerated; do not serve or re-validate them as current.

Note on exam files (if Predent ever exchanges them): `--solutions none` files are stripped student artifacts (only `{ id, type, choiceCount }` embedded, seed withheld) and cannot be validated, inspected, or opened in the viewers; only `--solutions key|full` files embed canonical questions. The runtime API above does not depend on exam files.

## Security invariant

Never send `PrivatePatQuestionRecord` to an active testing client. Scoring is server-authoritative. Explanations and the correct answer may be returned only after the product mode allows answer disclosure.
