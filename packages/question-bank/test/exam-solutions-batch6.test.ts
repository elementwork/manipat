import { describe, expect, it } from "vitest";
import {
  ConfigurationError,
  EXAM_SEED_WITHHELD,
  PAT_CATEGORIES,
  augmentExamHtmlWithSolutions,
  createPatEngine,
  examTimeLimitMinutes,
  renderExamHtml,
  renderQuestionExplanationHtml,
  type AnyPatQuestion,
} from "../src/index.js";

const buildQuestions = async (): Promise<readonly AnyPatQuestion[]> => {
  const engine = await createPatEngine();
  const questions: AnyPatQuestion[] = [];
  for (const type of PAT_CATEGORIES) {
    questions.push(await engine.generate({
      type,
      seed: `batch6-test:${type}`,
      difficulty: 3,
    }));
  }
  return questions;
};

const examOptions = (questions: readonly AnyPatQuestion[]) => ({
  seed: "batch6-test",
  profile: "test",
  difficulty: "3",
  engineVersion: "test",
  cliVersion: "test",
  requestedCategoryCounts: {},
  acceptedCategoryCounts: {},
  difficultyDistribution: { "3": questions.length },
});

const answerItems = (html: string): readonly string[] =>
  [...html.matchAll(/<div class="answer-item" style="--answer-choices:(\d+)">/gu)]
    .map((match) => match[1] ?? "");

describe("exam cover and answer sheet follow the actual set", () => {
  it("derives minutes and section count from the questions present", async () => {
    const questions = await buildQuestions();

    const mixed = renderExamHtml(questions, examOptions(questions));
    expect(mixed).toContain("6 questions · 4 minutes · 6 sections");
    expect(mixed).toContain("Work through all 6 sections in order.");
    expect(mixed).not.toContain("60 minutes");
    expect(mixed).not.toContain("six sections");

    const angleOnly = questions.filter(({ type }) => type === "angle");
    const single = renderExamHtml(angleOnly, examOptions(angleOnly));
    expect(single).toContain("1 question · 1 minute · 1 section");
    expect(single).toContain("Work through the section in order.");

    const fifteen = Array.from({ length: 15 }, () => angleOnly[0] as AnyPatQuestion);
    expect(renderExamHtml(fifteen, examOptions(fifteen)))
      .toContain("15 questions · 10 minutes · 1 section");

    const ninety = Array.from({ length: 15 }, () => questions).flat();
    expect(renderExamHtml(ninety, examOptions(ninety)))
      .toContain("90 questions · 60 minutes · 6 sections");
  }, 60_000);

  it("honours an explicit time limit and rejects invalid ones", async () => {
    const questions = await buildQuestions();
    expect(renderExamHtml(questions, { ...examOptions(questions), timeLimitMinutes: 45 }))
      .toContain("6 questions · 45 minutes · 6 sections");
    expect(examTimeLimitMinutes(90)).toBe(60);
    expect(examTimeLimitMinutes(15)).toBe(10);
    for (const bad of [0, -5, 1.5, Number.NaN]) {
      expect(() => renderExamHtml(questions, { ...examOptions(questions), timeLimitMinutes: bad }))
        .toThrow(ConfigurationError);
    }
  }, 60_000);

  it("answer-sheet columns follow each question's choice count, even mixed", async () => {
    const questions = await buildQuestions();
    const mixed = renderExamHtml(questions, examOptions(questions));
    expect(answerItems(mixed)).toEqual(questions.map((question) => String(question.choices.length)));
    expect(new Set(answerItems(mixed))).toEqual(new Set(["4", "5"]));

    const fourChoice = questions.filter((question) => question.choices.length === 4);
    expect(fourChoice.length).toBeGreaterThan(0);
    const fourOnly = renderExamHtml(fourChoice, examOptions(fourChoice));
    expect(answerItems(fourOnly)).toEqual(fourChoice.map(() => "4"));
    expect(fourOnly).not.toContain("--answer-choices:5\">");
  }, 60_000);

  it("--solutions none still strips answers and seed after cover changes", async () => {
    const questions = await buildQuestions();
    const base = renderExamHtml(questions, examOptions(questions));
    const none = augmentExamHtmlWithSolutions(base, questions, "none");
    expect(none).toContain("6 questions · 4 minutes · 6 sections");
    expect(none).toContain(EXAM_SEED_WITHHELD);
    expect(none).not.toContain("correctChoiceIndex");
    expect(none).not.toContain('"seed":"batch6-test"');
    expect(none).not.toContain("Answer Key");
  }, 60_000);
});

describe("solutions explanations match the actual question", () => {
  it("form explanation cites real marked-face patterns and per-distractor mutations", async () => {
    const questions = await buildQuestions();
    const form = questions.find((question) => question.type === "form-development");
    if (form?.type !== "form-development") throw new Error("form question missing");
    const html = renderQuestionExplanationHtml(form);

    expect(form.explanation.markedFaces.length).toBeGreaterThan(0);
    for (const faceId of form.explanation.markedFaces) {
      const pattern = form.prompt.net.faces.find((face) => face.faceId === faceId)?.pattern;
      expect(pattern, faceId).toBeDefined();
      // Re-audit P2-10: faces are described by pattern/shape/net position;
      // the internal face id itself must not appear.
      expect(html).not.toContain(faceId);
      // The pattern kind is described, not just the face id listed.
      const kindWord = (pattern?.kind ?? "").split("-")[0] ?? "";
      expect(html.toLowerCase()).toContain(kindWord === "half" ? "half-shaded" : kindWord);
    }
    // Every distractor gets a lettered reason; raw mutation strings and
    // the old template-only wording do not leak through.
    form.choices.forEach((choice, index) => {
      if (index === form.correctChoiceIndex) return;
      expect(html).toContain(`<strong>${String.fromCharCode(65 + index)}</strong>:`);
      if (choice.mutation !== undefined) expect(html).not.toContain(choice.mutation);
    });
    expect(html).toContain("Why the distractors fail");
  }, 60_000);

  it("aperture/TFE distractor reasons are lettered and human-readable", async () => {
    const questions = await buildQuestions();
    for (const type of ["aperture", "view-recognition"] as const) {
      const question = questions.find((candidate) => candidate.type === type);
      if (question === undefined) throw new Error(`${type} question missing`);
      const html = renderQuestionExplanationHtml(question);
      // Regression: wrongChoices keys are stringified indices; they used to
      // render as "<strong>0</strong>" instead of the choice letter.
      expect(html, type).not.toMatch(/<strong>\d<\/strong>:/u);
      question.choices.forEach((_choice, index) => {
        if (index === question.correctChoiceIndex) return;
        expect(html, `${type} choice ${index}`)
          .toContain(`<strong>${String.fromCharCode(65 + index)}</strong>:`);
      });
      expect(html, type).not.toContain("&quot;mutation&quot;");
      expect(html, type).not.toContain("changes-silhouette:");
    }
  }, 60_000);

  it("paper and cube explanations cite the actual layers and figure size", async () => {
    const questions = await buildQuestions();
    const paper = questions.find((question) => question.type === "paper-folding");
    if (paper?.type !== "paper-folding") throw new Error("paper question missing");
    const paperHtml = renderQuestionExplanationHtml(paper);
    // Re-audit P2-10: layer ids are internal; the explanation cites the
    // pierced-layer count per punch instead.
    for (const layers of Object.values(paper.explanation.punchLayers)) {
      for (const layer of layers) expect(paperHtml).not.toContain(layer);
      expect(paperHtml).toContain(`penetrates ${layers.length} layer`);
    }
    expect(paperHtml).toContain("Why the distractors fail");
    expect(paperHtml).toContain(`${paper.explanation.finalHoles.length} hole`);

    const cube = questions.find((question) => question.type === "cube-counting");
    if (cube?.type !== "cube-counting") throw new Error("cube question missing");
    const cubeHtml = renderQuestionExplanationHtml(cube);
    expect(cubeHtml).toContain(`contains ${cube.prompt.figure.cubes.length} cubes`);
    expect(cubeHtml).toContain(`exactly ${cube.explanation.targetPaintedFaces} painted`);
  }, 60_000);
});

describe("cube shared-figure groups of four", () => {
  it("renders four rows without clipping the fourth", async () => {
    const engine = await createPatEngine();
    const group = await engine.generateCandidateGroup(
      { type: "cube-counting", seed: "exam-four", difficulty: 3 },
      4,
    );
    expect(group).toHaveLength(4);
    const html = renderExamHtml(group, examOptions(group));
    expect(html).toContain('viewBox="0 0 1225 374"');
    expect(html.match(/How many cubes have exactly/gu)).toHaveLength(4);
  }, 60_000);
});
