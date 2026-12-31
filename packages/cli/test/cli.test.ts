import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const cli = path.resolve("packages/cli/dist/index.js");
const viewerCli = path.resolve("packages/cli/dist/visualize-bin.js");

describe("offline CLI", () => {
  it("lists categories and passes doctor", async () => {
    const listed = await execFileAsync(process.execPath, [cli, "list", "categories"]);
    expect(listed.stdout).toContain("form-development");
    const doctor = await execFileAsync(process.execPath, [cli, "doctor"]);
    expect(JSON.parse(doctor.stdout)).toMatchObject({ passed: true });
  });

  it("generates, validates, and rebuilds runtime payloads for a six-category offline set", async () => {
    const first = path.join(await mkdtemp(path.join(tmpdir(), "manipat-cli-first-")), "exam.html");
    const second = path.join(await mkdtemp(path.join(tmpdir(), "manipat-cli-second-")), "exam.html");
    // --solutions full: validate/viewer below need the canonical embedded
    // questions; the default --solutions none file is stripped of answers.
    const argumentsFor = (output: string) => [
      cli, "generate", "categories", "--categories", "aperture,tfe,angle,paper,cubes,form",
      "--count", "1", "--seed", "cli-offline", "--difficulty", "2-4",
      "--solutions", "full",
      "--offline", "--workers", "2", "--quiet", "--output", output,
    ];
    await execFileAsync(process.execPath, argumentsFor(first));
    await execFileAsync(process.execPath, argumentsFor(second));
    const firstHtml = await readFile(first, "utf8");
    const secondHtml = await readFile(second, "utf8");
    expect(firstHtml).toBe(secondHtml);
    expect(firstHtml).toContain("manipat-exam-data");
    expect(firstHtml).not.toMatch(/<link|<script[^>]+src=/i);
    const validation = await execFileAsync(process.execPath, [cli, "validate", first]);
    expect(JSON.parse(validation.stdout)).toMatchObject({ passed: true, questionCount: 6 });

    const allRuntime = await execFileAsync(process.execPath, [viewerCli, first, "--dry-run"]);
    const allSummary = JSON.parse(allRuntime.stdout) as {
      questionCount: number;
      questions: Array<{ category: string; kind: string }>;
    };
    expect(allSummary.questionCount).toBe(5);
    expect(allSummary.questions.map(({ category }) => category)).toEqual([
      "aperture", "view-recognition", "paper-folding", "cube-counting", "form-development",
    ]);

    const runtimeCategories = [
      ["aperture", "aperture", "mesh"],
      ["tfe", "view-recognition", "mesh"],
      ["paper", "paper-folding", "paper-guide"],
      ["cubes", "cube-counting", "voxels"],
      ["form", "form-development", "mesh"],
    ] as const;
    for (const [requested, category, kind] of runtimeCategories) {
      const result = await execFileAsync(process.execPath, [
        viewerCli, first, "--category", requested, "--dry-run",
      ]);
      expect(JSON.parse(result.stdout)).toMatchObject({
        questionCount: 1,
        questions: [{ category, kind }],
      });
    }

    const paperRuntime = await execFileAsync(process.execPath, [
      viewerCli, first, "--category", "paper", "--dry-run",
    ]);
    const paperSummary = JSON.parse(paperRuntime.stdout) as {
      questions: Array<{
        category: string;
        kind: string;
        stepCount: number;
        animationCount: number;
        hasOverview: boolean;
        finalHoleCount: number;
      }>;
    };
    expect(paperSummary.questions[0]).toMatchObject({
      category: "paper-folding",
      kind: "paper-guide",
      hasOverview: true,
    });
    expect(paperSummary.questions[0]?.stepCount).toBeGreaterThanOrEqual(2);
    expect(paperSummary.questions[0]?.animationCount).toBeGreaterThan(0);
    expect(paperSummary.questions[0]?.finalHoleCount).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("sanitizes imported question IDs used by inspect HTML and default filenames", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "manipat-cli-inspect-"));
    const regenerated = await execFileAsync(process.execPath, [
      cli, "regenerate", "--seed", "inspect-hardening", "--type", "angle", "--difficulty", "2",
    ]);
    const question = JSON.parse(regenerated.stdout) as { id: string } & Record<string, unknown>;
    question.id = '../evil" onerror="alert(1)';
    const input = path.join(directory, "question.jsonl");
    await writeFile(input, `${JSON.stringify(question)}\n`, "utf8");

    const inspected = await execFileAsync(process.execPath, [cli, "inspect", input], { cwd: directory });
    const output = inspected.stdout.trim();
    expect(path.dirname(output)).toBe(directory);
    expect(path.basename(output)).toBe('_evil_onerror_alert_1_.html');
    const html = await readFile(output, "utf8");
    expect(html).toContain('&quot; onerror=&quot;alert(1)');
    expect(html).not.toContain('alt="../evil" onerror="alert(1)');
  });

  it("rejects invalid dedup flags and reports relaxed dedup in progress stats", async () => {
    const run = (args: string[]) => execFileAsync(process.execPath, [cli, ...args]).then(
      (result) => ({ code: 0, stdout: result.stdout, stderr: "" }),
      (error: unknown) => error as { code?: number; stdout?: string; stderr?: string },
    );
    for (const args of [
      ["generate", "category", "paper", "--dedup", "fuzzy"],
      ["generate", "category", "paper", "--near-threshold", "1.5"],
      ["generate", "category", "paper", "--near-threshold", "-0.5"],
      ["generate", "category", "paper", "--near-threshold", "abc"],
      ["generate", "category", "paper", "--dedup", "exact", "--near-threshold", "0.5"],
    ]) {
      const failure = await run(args);
      expect(failure.code, args.join(" ")).not.toBe(0);
      expect(failure.stderr ?? "", args.join(" ")).toMatch(/dedup|near/i);
    }

    const directory = await mkdtemp(path.join(tmpdir(), "manipat-cli-dedup-"));
    const relaxed = await run([
      "generate", "category", "paper", "--count", "3", "--difficulty", "1",
      "--seed", "cli-dedup", "--offline", "--dedup", "off",
      "--json-progress", "--output", path.join(directory, "off.html"),
    ]);
    expect(relaxed.code).toBe(0);
    expect(JSON.parse((relaxed.stdout ?? "{}").split("\n")[0] ?? "{}")).toMatchObject({
      accepted: 3, dedupMode: "off", nearThresholdScale: 1,
    });

    const scaled = await run([
      "generate", "category", "paper", "--count", "3", "--difficulty", "1",
      "--seed", "cli-dedup", "--offline", "--near-threshold", "0.25",
      "--output", path.join(directory, "scaled.html"),
    ]);
    expect(scaled.code).toBe(0);
    expect(scaled.stdout).toContain("Dedup: near (near-threshold scale 0.25)");
  }, 60_000);
});
