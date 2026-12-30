import type { ValidationCheck, Vec3 } from "@manipat/core";
import { verifyNet } from "./nets.js";
import { solveFormDevelopmentQuestion } from "./solver.js";
import type {
  FormDevelopmentQuestion,
  FormDevelopmentValidationResult,
} from "./types.js";

const check = (id: string, passed: boolean): ValidationCheck => ({ id, passed, severity: "error" });
const distance = (a: Vec3, b: Vec3): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const geometrySeparation = (
  source: readonly Vec3[],
  candidate: readonly Vec3[],
): number => {
  if (source.length !== candidate.length || source.length === 0) return Number.POSITIVE_INFINITY;
  const xs = source.map(([x]) => x);
  const ys = source.map(([, y]) => y);
  const zs = source.map(([, , z]) => z);
  const span = Math.max(
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
    Math.max(...zs) - Math.min(...zs),
    1e-9,
  );
  return Math.max(...source.map((vertex, index) =>
    distance(vertex, candidate[index] ?? vertex) / span));
};

const usesDimensionalGeometry = (question: FormDevelopmentQuestion): boolean =>
  question.metadata.choiceModel === "dimensional-geometry-v2"
  || question.metadata.choiceModel === "dimensional-geometry-v3";

export const validateFormDevelopmentQuestion = (
  question: FormDevelopmentQuestion,
): FormDevelopmentValidationResult => {
  const net = verifyNet(question.prompt.polyhedron, question.prompt.net);
  const matches = solveFormDevelopmentQuestion(question);
  const sourceVertices = question.prompt.polyhedron.vertices;
  const shaded = question.metadata.choiceModel === "shaded-geometry-v4";
  const geometricModel = shaded || usesDimensionalGeometry(question);
  const choiceVertices = question.choices.map(({ vertices }) => vertices ?? sourceVertices);
  const separations = choiceVertices.map((vertices) => geometrySeparation(sourceVertices, vertices));
  let pairwiseSeparated = true;
  if (geometricModel) {
    for (let first = 0; first < choiceVertices.length; first += 1) {
      for (let second = first + 1; second < choiceVertices.length; second += 1) {
        if (shaded && question.prompt.net.faces.some(({ faceId }) =>
          question.choices[first]!.patterns[faceId]?.kind !== question.choices[second]!.patterns[faceId]?.kind)) continue;
        if (geometrySeparation(choiceVertices[first]!, choiceVertices[second]!) < 0.04) pairwiseSeparated = false;
      }
    }
  }
  const checks = [
    check("valid-net", net.valid),
    check("consistent-shading", !shaded || (question.prompt.net.faces.filter(f => f.pattern?.kind === "shade").length === 3
      && question.choices.every(c => Object.keys(c.patterns).length === 3 && Object.entries(c.patterns).every(
        ([id, pattern]) => pattern.kind === "shade" && question.prompt.net.faces.some(f => f.faceId === id))))),
    check("four-choices", question.choices.length === 4),
    check("choice-geometry", !geometricModel || question.choices.every(
      ({ vertices }) => vertices !== undefined && vertices.length === sourceVertices.length)),
    check("unique-choices", new Set(question.choices.map(({ fingerprint }) => fingerprint)).size === 4),
    check("unique-rendered-choices", new Set(question.choices.map(({ svg }) => svg.replace(/<title>.*?<\/title>| data-face-id="[^"]*"/gu, ""))).size === question.choices.length),
    check("meaningful-geometric-separation", !geometricModel || question.choices.every((_, index) =>
      index === question.correctChoiceIndex || (separations[index] ?? 0) >= 0.055 ||
      (shaded && question.prompt.net.faces.some(({ faceId, pattern }) =>
        pattern?.kind !== question.choices[index]!.patterns[faceId]?.kind)))),
    check("pairwise-geometric-separation", !geometricModel || pairwiseSeparated),
    check("exactly-one-answer", matches.length === 1),
    check("correct-index", matches[0] === question.correctChoiceIndex),
    check("renderable", question.prompt.svg.startsWith("<svg") && question.choices.every(({ svg }) => svg.startsWith("<svg"))),
  ];
  return { passed: checks.every(({ passed }) => passed), checks, matchingChoiceIndices: matches };
};
