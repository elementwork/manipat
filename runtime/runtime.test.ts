import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MANIPAT_QUESTION_SCHEMA_VERSION,
  MANIPAT_RUNTIME_VERSION,
  createPatRuntime,
} from "./dist/index.js";

describe("@manipat/runtime", () => {
  it("generates a validated 2D question without exposing scoring truth", async () => {
    const runtime = await createPatRuntime();
    const generated = await runtime.generateQuestion({
      type: "angle",
      seed: "runtime-public-dto-angle",
      difficulty: 3,
    });

    expect(runtime.getEngineInfo()).toMatchObject({
      runtimeVersion: MANIPAT_RUNTIME_VERSION,
      questionSchemaVersion: MANIPAT_QUESTION_SCHEMA_VERSION,
      engineVersion: "0.2.0",
    });
    expect(generated.publicQuestion.category).toBe("angle");
    expect(generated.publicQuestion.choiceCount).toBe(4);
    expect(generated.publicQuestion.choices).toHaveLength(4);

    const activePayload = JSON.stringify(generated.publicQuestion);
    expect(activePayload).not.toContain("runtime-public-dto-angle");
    expect(activePayload).not.toContain("correctChoiceIndex");
    expect(activePayload).not.toContain("canonicalQuestionId");
    expect(activePayload).not.toContain("explanation");
    expect(activePayload).not.toContain("fingerprints");
    expect(activePayload).not.toContain("validation");

    expect(generated.privateRecord.seed).toBe("runtime-public-dto-angle");
    expect(generated.privateRecord.correctChoiceIndex).toBeGreaterThanOrEqual(0);
    expect(generated.privateRecord.correctChoiceIndex).toBeLessThan(4);
    expect(generated.privateRecord.solution.explanationHtml.length).toBeGreaterThan(0);
  });

  it("generates an Aperture question with the complete async validation", async () => {
    const runtime = await createPatRuntime();
    const generated = await runtime.generateQuestion({
      type: "aperture",
      seed: "runtime-aperture-async-validation",
      difficulty: 3,
    });

    expect(generated.publicQuestion.category).toBe("aperture");
    expect(generated.publicQuestion.choiceCount).toBeGreaterThan(0);
    expect(generated.privateRecord.correctChoiceIndex).toBeGreaterThanOrEqual(0);
    expect(generated.privateRecord.correctChoiceIndex).toBeLessThan(
      generated.publicQuestion.choiceCount,
    );
  });

  it("keeps every workspace package.json version aligned with the runtime version", () => {
    const runtimeDir = dirname(fileURLToPath(import.meta.url));
    const repoRoot = join(runtimeDir, "..");
    const packageJsonPaths = [
      join(repoRoot, "package.json"),
      join(runtimeDir, "package.json"),
      ...readdirSync(join(repoRoot, "packages"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(repoRoot, "packages", entry.name, "package.json")),
    ];

    for (const path of packageJsonPaths) {
      const pkg = JSON.parse(readFileSync(path, "utf8")) as { version?: string };
      expect(pkg.version, path).toBe(MANIPAT_RUNTIME_VERSION);
    }
  });

  it("reproduces a generated question from the trusted private record", async () => {
    const runtime = await createPatRuntime();
    const generated = await runtime.generateQuestion({
      type: "paper-folding",
      seed: "runtime-regeneration-paper",
      difficulty: 4,
    });
    const regenerated = await runtime.regenerate(generated.privateRecord);

    expect(regenerated.privateRecord.canonicalQuestionId).toBe(
      generated.privateRecord.canonicalQuestionId,
    );
    expect(regenerated.publicQuestion).toEqual(generated.publicQuestion);
    expect(regenerated.privateRecord.solution).toEqual(generated.privateRecord.solution);
  });
});
