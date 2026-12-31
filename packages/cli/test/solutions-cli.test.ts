import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const cli = path.resolve("packages/cli/dist/index.js");

const generate = async (
  output: string,
  category: string,
  extra: readonly string[] = [],
): Promise<string> => {
  await execFileAsync(process.execPath, [
    cli,
    "generate",
    "category",
    category,
    "--count",
    "1",
    "--seed",
    "solutions-cli",
    "--difficulty",
    "1",
    "--offline",
    "--quiet",
    "--output",
    output,
    ...extra,
  ]);
  return readFile(output, "utf8");
};

const generateAngle = async (output: string, extra: readonly string[] = []): Promise<string> =>
  generate(output, "angle", extra);

describe("solution output CLI", () => {
  it("supports none, key, full, and the legacy include-explanations alias", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "manipat-solutions-cli-"));

    const defaultHtml = await generateAngle(path.join(directory, "default.html"));
    expect(defaultHtml).not.toContain("Answer Key");
    expect(defaultHtml).not.toContain("Solutions &amp; Explanations");

    const keyHtml = await generateAngle(path.join(directory, "key.html"), ["--solutions", "key"]);
    expect(keyHtml).toContain("Answer Key");
    expect(keyHtml).not.toContain("Solutions &amp; Explanations");

    const fullHtml = await generateAngle(path.join(directory, "full.html"), ["--solutions", "full"]);
    expect(fullHtml).toContain("Answer Key");
    expect(fullHtml).toContain("Solutions &amp; Explanations");
    expect(fullHtml).toContain("Measured angles");

    const legacyHtml = await generateAngle(path.join(directory, "legacy.html"), ["--include-explanations"]);
    expect(legacyHtml).toContain("Solutions &amp; Explanations");
  }, 30_000);

  it("strips answers from --solutions none files and refuses to fully validate them", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "manipat-solutions-stripped-"));
    // Form artwork carries data-face-id and choices carry mutation/fingerprints
    // in canonical form; none of that may survive into the student file.
    const nonePath = path.join(directory, "none.html");
    const noneHtml = await generate(nonePath, "form", ["--solutions", "none"]);
    for (const marker of [
      "correctChoiceIndex",
      "mutation",
      "data-face-id",
      "targetFingerprint",
      "fingerprint",
      "explanation",
      "chirality",
      ">solutions-cli<",
    ]) {
      expect(noneHtml, `stripped exam must not contain ${marker}`).not.toContain(marker);
    }
    expect(noneHtml).toContain('"dataKind":"stripped"');
    expect(noneHtml).toContain("withheld (solutions=none)");

    // Validate: structural check only, reported as not passed, non-zero exit.
    const validation = await execFileAsync(process.execPath, [cli, "validate", nonePath])
      .then(
        () => { throw new Error("validate unexpectedly passed a stripped exam"); },
        (error: unknown) => error as { code?: number; stdout?: string; stderr?: string },
      );
    expect(validation.code).toBe(5);
    expect(JSON.parse(validation.stdout ?? "{}")).toMatchObject({
      passed: false,
      mode: "stripped",
      structuralPassed: true,
      questionCount: 1,
    });
    expect(validation.stderr).toContain("--solutions none");

    // The key export of the same seed embeds canonical data and validates.
    const keyPath = path.join(directory, "key.html");
    await generate(keyPath, "form", ["--solutions", "key"]);
    const keyValidation = await execFileAsync(process.execPath, [cli, "validate", keyPath]);
    expect(JSON.parse(keyValidation.stdout)).toMatchObject({ passed: true, questionCount: 1 });
  }, 30_000);

  it("default output filename never contains the seed and never overwrites", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "manipat-default-output-"));
    const seed = "do-not-leak-this-seed";
    const run = async (extra: readonly string[]): Promise<string> => {
      const { stdout } = await execFileAsync(process.execPath, [
        cli, "generate", "category", "angle",
        "--count", "1", "--seed", seed, "--difficulty", "1", "--offline",
        ...extra,
      ], { cwd: directory });
      const match = /^Output: (.+)$/m.exec(stdout);
      expect(match).not.toBeNull();
      return match![1]!;
    };
    // --solutions none is the student file: its filename must not
    // carry the seed (seed + difficulty regenerates the answer key).
    const first = await run(["--solutions", "none"]);
    expect(path.basename(first)).toBe("exam.html");
    expect(first).not.toContain(seed);
    const firstContent = await readFile(first, "utf8");
    // A second default run picks the next free name instead of
    // overwriting; key mode uses the same seed-free default.
    const second = await run(["--solutions", "key"]);
    expect(path.basename(second)).toBe("exam-2.html");
    expect(second).not.toContain(seed);
    expect(await readFile(first, "utf8")).toBe(firstContent);
    const names = await readdir(path.join(directory, "output"));
    expect(names.sort()).toEqual(["exam-2.html", "exam.html"]);
    expect(names.join(" ")).not.toContain(seed);
  }, 30_000);

  it("rejects legacy-engine files with a regenerate note and exit 5", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "manipat-legacy-cli-"));
    const keyPath = path.join(directory, "key.html");
    const keyHtml = await generateAngle(keyPath, ["--solutions", "key"]);
    expect(keyHtml).toContain('"engineVersion":"0.2.0"');
    const legacyPath = path.join(directory, "legacy.html");
    await writeFile(legacyPath, keyHtml.replaceAll('"engineVersion":"0.2.0"', '"engineVersion":"0.1.0"'));
    const validation = await execFileAsync(process.execPath, [cli, "validate", legacyPath])
      .then(
        () => { throw new Error("validate unexpectedly passed a legacy exam"); },
        (error: unknown) => error as { code?: number; stdout?: string; stderr?: string },
      );
    expect(validation.code).toBe(5);
    const report = JSON.parse(validation.stdout ?? "{}") as {
      passed?: boolean;
      note?: string;
      results?: readonly { failures?: readonly string[] }[];
    };
    expect(report.passed).toBe(false);
    expect(report.note).toContain("regenerated");
    expect(report.results?.[0]?.failures).toContain("engine-version");
    expect(validation.stderr).toContain("must be regenerated");
  }, 30_000);

  it("documents the solution modes in help", async () => {
    const help = await execFileAsync(process.execPath, [cli, "help"]);
    expect(help.stdout).toContain("--solutions none|key|full");
    expect(help.stdout).toContain("stripped");
    expect(help.stdout).toContain("cannot be fully validated");
  });
});
