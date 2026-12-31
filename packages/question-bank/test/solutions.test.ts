import { describe, expect, it } from "vitest";
import {
  EXAM_SEED_WITHHELD,
  PAT_CATEGORIES,
  StrippedExamDataError,
  augmentExamHtmlWithSolutions,
  correctAnswerDisplay,
  createPatEngine,
  extractExamQuestions,
  parseExamHtmlData,
  renderExamHtml,
  renderQuestionExplanationHtml,
  serializeQuestion,
  stripExamHtmlAnswers,
  type AnyPatQuestion,
} from "../src/index.js";

const buildQuestions = async (): Promise<readonly AnyPatQuestion[]> => {
  const engine = await createPatEngine();
  const questions: AnyPatQuestion[] = [];
  for (const type of PAT_CATEGORIES) {
    questions.push(await engine.generate({
      type,
      seed: `solutions-test:${type}`,
      difficulty: 1,
    }));
  }
  return questions;
};

const examOptions = (questions: readonly AnyPatQuestion[]) => ({
  seed: "solutions-test",
  profile: "test",
  difficulty: "1",
  engineVersion: "test",
  cliVersion: "test",
  requestedCategoryCounts: Object.fromEntries(PAT_CATEGORIES.map((type) => [type, 1])),
  acceptedCategoryCounts: Object.fromEntries(PAT_CATEGORIES.map((type) => [type, 1])),
  difficultyDistribution: { "1": questions.length },
});

/** Fields/attributes from which an answer can be read or regenerated directly. */
const ANSWER_BEARING_MARKERS = [
  "correctChoiceIndex",
  "correctChoice",
  "mutation",
  "distractorReason",
  "wrongChoices",
  "explanation",
  "fingerprint",
  "targetFingerprint",
  "targetSilhouetteFingerprint",
  "data-face-id",
  "data-edge-id",
  "data-paper-panel",
  "data-original-position",
  // Per-category answer geometry / truth fields:
  "angleDegrees", // angle
  "orderSmallestToLargest", // angle
  "measuredDegrees", // angle
  "finalHoles", // paper-folding
  "punchLayers", // paper-folding
  "matchingCubes", // cube-counting
  "chirality", // form-development
  "recipe", // aperture / view-recognition solid recipe
  "solutions-test:", // per-question seeds (regeneration = answers)
] as const;

const expectStripped = (html: string, questions: readonly AnyPatQuestion[]): void => {
  expect(html).not.toContain("Answer Key");
  for (const marker of ANSWER_BEARING_MARKERS) {
    expect(html, `stripped exam must not contain ${marker}`).not.toContain(marker);
  }
  // Batch seed withheld on the cover and in the embedded manifest.
  expect(html).toContain(EXAM_SEED_WITHHELD);
  expect(html).not.toContain(">solutions-test<");
  expect(html).not.toContain('"seed":"solutions-test"');
  const data = parseExamHtmlData(html);
  expect(data.kind).toBe("stripped");
  if (data.kind === "stripped") {
    expect(data.questions).toEqual(questions.map((question) => ({
      id: question.id,
      type: question.type,
      choiceCount: question.choices.length,
    })));
  }
  // Extracting canonical questions must fail loudly, never fake a pass.
  expect(() => extractExamQuestions(html)).toThrow(StrippedExamDataError);
  expect(() => extractExamQuestions(html)).toThrow(/--solutions none/u);
};

describe("printable answer keys and explanations", () => {
  it("strips answers for none and renders key/full appendices from canonical explanation data", async () => {
    const questions = await buildQuestions();
    const base = renderExamHtml(questions, examOptions(questions));

    // Regression: "none" used to return the canonical HTML unchanged, so the
    // student file embedded correctChoiceIndex/mutation/fingerprints and
    // data-face-id artwork. It must now strip every answer-bearing field.
    const none = augmentExamHtmlWithSolutions(base, questions, "none");
    expect(none).not.toBe(base);
    expectStripped(none, questions);
    // Stripping is idempotent, and rendering stripped directly agrees.
    expect(stripExamHtmlAnswers(none, questions)).toBe(none);
    expectStripped(
      renderExamHtml(questions, { ...examOptions(questions), dataMode: "stripped" }),
      questions,
    );

    const key = augmentExamHtmlWithSolutions(base, questions, "key");
    expect(key).toContain("Answer Key");
    expect(key).not.toContain("Solutions &amp; Explanations");
    questions.forEach((question, index) => {
      expect(key).toContain(`<span>${index + 1}</span><strong>${correctAnswerDisplay(question)}</strong>`);
    });

    const full = augmentExamHtmlWithSolutions(base, questions, "full");
    expect(full).toContain("Answer Key");
    expect(full).toContain("Solutions &amp; Explanations");
    expect(full.match(/data-solution-question=/gu)).toHaveLength(questions.length);
    for (const question of questions) {
      const explanation = renderQuestionExplanationHtml(question);
      expect(explanation.length).toBeGreaterThan(40);
      expect(full).toContain(explanation);
    }

    // key/full embed canonical questions: extractable and fully validatable,
    // even when augmented from an already-stripped file.
    const engine = await createPatEngine();
    for (const html of [key, full, augmentExamHtmlWithSolutions(none, questions, "key")]) {
      const extracted = extractExamQuestions(html);
      expect(extracted.map(serializeQuestion)).toEqual(questions.map(serializeQuestion));
      for (const question of extracted) {
        expect(engine.validate(question), question.type).toMatchObject(
        question.type === "aperture"
          ? { passed: false, status: "incomplete" }
          : { passed: true, status: "passed" },
      );
      }
    }
  }, 60_000);

  it("lays out prompt/given and choices at one model-unit scale per question", async () => {
    const questions = await buildQuestions();
    const html = renderExamHtml(questions, examOptions(questions));

    // Nested artwork SVGs carry width/height (display units) + viewBox
    // (model units); their ratio is the model-unit → display scale.
    const artworkScales = (sectionClass: string): readonly (readonly [number, number])[] => {
      const section = html.split(`exam-page category-${sectionClass}`)[1] ?? "";
      const article = section.split("</article>")[0] ?? "";
      return [...article.matchAll(
        /<svg height="([\d.]+)" preserveAspectRatio="xMidYMid meet" width="([\d.]+)"[^>]*viewBox="([^"]+)"/gu,
      )].map((match) => {
        const viewBox = (match[3] ?? "").trim().split(/\s+/u).map(Number);
        return [Number(match[2]) / (viewBox[2] ?? 1), Number(match[1]) / (viewBox[3] ?? 1)] as const;
      });
    };

    // Aperture pictorial + 5 choices, TFE 2 given + 4 choices, form net + 4 choices.
    const groups = [
      ["aperture", 6],
      ["view-recognition", 6],
      ["form-development", 5],
    ] as const;
    for (const [type, expectedCount] of groups) {
      const scales = artworkScales(type);
      expect(scales, type).toHaveLength(expectedCount);
      const [first] = scales;
      for (const [scaleX, scaleY] of scales) {
        // No stretching: display aspect equals viewBox aspect.
        expect(Math.abs(scaleX - scaleY) / scaleX, `${type} aspect`).toBeLessThan(0.001);
        // One shared scale across prompt/given and every choice.
        expect(Math.abs(scaleX - (first?.[0] ?? 0)) / scaleX, `${type} shared scale`).toBeLessThan(0.001);
      }
    }
  }, 60_000);
});

describe("student-facing explanations (re-audit P2-10)", () => {
  const BARE_ID = /(layer-\d+|punch-\d+|side-\d+|end-(?:front|back)|side-(?:front|back|left|right)|quarter-[a-z-]+|center-[a-z-]+|(?:anti-)?diagonal-[a-z-]+|peel-back-[a-z-]+|\(\d+, \d+, \d+\))/u;

  it("contains no bare internal ids and explains every Paper distractor", async () => {
    const engine = await createPatEngine();
    for (const type of PAT_CATEGORIES) {
      for (const difficulty of [1, 3, 5] as const) {
        const question = await engine.generate({
          type,
          seed: `explanation-check:${type}:${difficulty}`,
          difficulty,
        });
        const html = renderQuestionExplanationHtml(question);
        expect(html, `${type} d${difficulty}`).not.toMatch(BARE_ID);
        if (question.type === "paper-folding") {
          expect(html).toContain("Why the distractors fail");
          const wrongSection = html.split("Why the distractors fail")[1] ?? "";
          expect(wrongSection.match(/<li>/gu)?.length).toBe(question.choices.length - 1);
          const hasHalfHole = question.prompt.punches.some((point) =>
            question.prompt.folds.some(({ line }) =>
              Math.abs((point[0] - line.point[0]) * line.unitDirection[1]
                - (point[1] - line.point[1]) * line.unitDirection[0]) < 1e-9));
          expect(html.includes("half-circle is punched")).toBe(hasHalfHole);
        }
        if (question.type === "view-recognition") {
          const factsSection = html.split("View correspondences")[1]?.split("</ul>")[0] ?? "";
          expect(factsSection.match(/<li>/gu)?.length).toBe(2);
          expect(factsSection).toContain(question.explanation.missingView);
        }
        if (question.type === "cube-counting") {
          expect(html).toContain("floating cube's exposed underside counts as painted");
          expect(html).not.toContain("except a cube's bottom face");
        }
      }
    }
  }, 120_000);
});
