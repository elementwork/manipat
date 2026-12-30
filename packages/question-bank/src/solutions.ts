import { embedCanonicalExamData, stripExamHtmlAnswers } from "./exam-html.js";
import type { AnyPatQuestion } from "./types.js";

/**
 * - `"none"`: student-facing exam; answers are stripped from the file
 *   itself (embedded data, seed, SVG `data-*` attributes), not merely
 *   omitted from the printed pages.
 * - `"key"` / `"full"`: answer key (plus explanations for `"full"`) is
 *   appended and the full canonical questions are embedded, so the file
 *   remains validatable/inspectable.
 */
export type ExamSolutionMode = "none" | "key" | "full";

const escapeHtml = (value: string): string => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

const answerLetter = (index: number): string => String.fromCharCode(65 + index);
const formatNumber = (value: number): string => Number(value.toFixed(2)).toString();
const formatPoint2 = ([x, y]: readonly [number, number]): string =>
  `(${formatNumber(x)}, ${formatNumber(y)})`;
const formatPoint3 = ({ x, y, z }: { readonly x: number; readonly y: number; readonly z: number }): string =>
  `(${x}, ${y}, ${z})`;

const titleCase = (value: string): string => value
  .split("-")
  .map((part) => part.length === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1))
  .join(" ");

const list = (items: readonly string[]): string =>
  items.length === 0 ? "" : `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;

const choiceLetterForId = (question: AnyPatQuestion, choiceId: string): string => {
  // Aperture/TFE explanations key wrong choices by stringified index
  // ("0", "1", …), not by the choice's own id ("choice-0", …).
  if (/^\d+$/u.test(choiceId)) {
    const index = Number(choiceId);
    if (index < question.choices.length) return answerLetter(index);
  }
  const index = question.choices.findIndex((choice) =>
    typeof choice === "object" && choice !== null && "id" in choice && choice.id === choiceId);
  return index < 0 ? choiceId : answerLetter(index);
};

/** Sorted wrong-choice entries, in choice order rather than key order. */
const wrongChoiceEntries = <T>(question: AnyPatQuestion, wrongChoices: Readonly<Record<string, T>>): readonly (readonly [string, T])[] =>
  Object.entries(wrongChoices).sort(([first], [second]) =>
    choiceLetterForId(question, first).localeCompare(choiceLetterForId(question, second)));

export const correctAnswerDisplay = (question: AnyPatQuestion): string => {
  const letter = answerLetter(question.correctChoiceIndex);
  switch (question.type) {
    case "angle": {
      const choice = question.choices[question.correctChoiceIndex];
      return choice === undefined ? letter : `${letter} — ${choice.order.join(" – ")}`;
    }
    case "cube-counting": {
      const choice = question.choices[question.correctChoiceIndex];
      return choice === undefined ? letter : `${letter} — ${choice}`;
    }
    case "aperture":
    case "view-recognition":
    case "paper-folding":
    case "form-development":
      return letter;
    default:
      return question satisfies never;
  }
};

const correctChoiceArtwork = (question: AnyPatQuestion): string => {
  switch (question.type) {
    case "aperture": {
      const choice = question.choices[question.correctChoiceIndex];
      return choice === undefined ? "" : `<div class="solution-choice-art" aria-label="Correct choice artwork">${choice.svg}</div>`;
    }
    case "view-recognition": {
      const choice = question.choices[question.correctChoiceIndex];
      return choice === undefined ? "" : `<div class="solution-choice-art" aria-label="Correct choice artwork">${choice.svg}</div>`;
    }
    case "paper-folding": {
      const choice = question.choices[question.correctChoiceIndex];
      return choice === undefined ? "" : `<div class="solution-choice-art" aria-label="Correct choice artwork">${choice.svg}</div>`;
    }
    case "form-development": {
      const choice = question.choices[question.correctChoiceIndex];
      return choice === undefined ? "" : `<div class="solution-choice-art" aria-label="Correct choice artwork">${choice.svg}</div>`;
    }
    case "angle":
    case "cube-counting":
      return "";
    default:
      return question satisfies never;
  }
};

const APERTURE_REASON_TEXT: Readonly<Record<string, string>> = {
  "too-narrow": "too narrow for the object to pass",
  "too-wide": "wider than the object's silhouette",
  "missing-feature": "missing a feature of the silhouette",
  "extra-feature": "has a feature the silhouette does not",
  "wrong-concavity": "concavity in the wrong place or of the wrong shape",
  "wrong-position": "a feature is shifted from its true position",
  "wrong-projection": "silhouette of a different projection of the object",
  "non-principal-silhouette": "silhouette from a non-principal direction, not the target orientation",
};

const APERTURE_KIND_TEXT: Readonly<Record<string, string>> = {
  "protrusion-added": "an added protrusion/tab",
  "protrusion-removed": "a protrusion truncated away or a concavity filled in",
  "feature-shift": "a feature band shifted sideways",
  "single-parameter-proportion": "one proportion parameter perturbed",
  "non-principal-silhouette": "a non-principal-axis silhouette",
  "wrong-projection": "another principal projection at the wrong size",
  "concavity": "an added notch/concavity error",
};

const apertureExplanation = (question: Extract<AnyPatQuestion, { readonly type: "aperture" }>): string => {
  const facts = question.explanation.facts.map(({ featureId, effect }) => {
    const humanEffect = effect
      .replace(/^changes-silhouette:/u, "shapes the silhouette (")
      .replace(/^(.*\()([a-z0-9-]+)$/u, (_match, prefix: string, name: string) =>
        `${prefix}${name.replaceAll("-", " ")})`);
    return `<strong>${escapeHtml(featureId)}</strong>: ${escapeHtml(humanEffect)}`;
  });
  const wrong = wrongChoiceEntries(question, question.explanation.wrongChoices).map(([choiceId, reason]) => {
    const details = reason.details ?? {};
    const parts = [APERTURE_REASON_TEXT[reason.type] ?? titleCase(reason.type)];
    if (reason.featureId !== undefined) parts.push(`feature ${reason.featureId}`);
    if (typeof details.kind === "string") {
      parts.push(APERTURE_KIND_TEXT[details.kind] ?? details.kind.replaceAll("-", " "));
    }
    if (typeof details.parameter === "string") {
      parts.push(`parameter ${details.parameter.replaceAll("-", " ")}`);
    }
    if (typeof details.perturbationPct === "number") {
      parts.push(`perturbed by about ${formatNumber(details.perturbationPct)}%`);
    }
    return `<strong>${escapeHtml(choiceLetterForId(question, choiceId))}</strong>: ${escapeHtml(parts.join("; "))}`;
  });
  return `<p>The correct aperture matches the object's exact projected silhouette in the target orientation (a rotated or mirrored copy of that silhouette is the same opening).</p>${
    facts.length === 0 ? "" : `<h4>Projection facts</h4>${list(facts)}`
  }${wrong.length === 0 ? "" : `<h4>Why the distractors fail</h4>${list(wrong)}`}`;
};

const TFE_MUTATION_TEXT: Readonly<Record<string, string>> = {
  "wrong-projection": "shows a different orthographic projection, not the missing view",
  "move-line": "an edge is drawn in the wrong position, breaking correspondence with the given views",
  "shorten-line": "an edge stops short of where the given views require it to end",
  "visibility-flip": "visible and hidden edges are swapped (solid where dashed is required, or vice versa)",
  "mirror-view": "mirror image of the missing view; left-right correspondence with the given views fails",
  "dimension-change": "a dimension disagrees with the shared width/depth/height of the given views",
  "add-edge": "has an edge the solid does not produce in this view",
  "delete-edge": "is missing an edge the solid produces in this view",
};

const tfeExplanation = (question: Extract<AnyPatQuestion, { readonly type: "view-recognition" }>): string => {
  const facts = question.explanation.facts.map(({ axis, correspondence }) =>
    `<strong>${escapeHtml(titleCase(axis))}</strong>: ${escapeHtml(correspondence)}`);
  const wrong = wrongChoiceEntries(question, question.explanation.wrongChoices).map(([choiceId, mutation]) =>
    `<strong>${escapeHtml(choiceLetterForId(question, choiceId))}</strong>: ${escapeHtml(TFE_MUTATION_TEXT[mutation] ?? titleCase(mutation))}`);
  const given = question.prompt.givenViews.map(({ name }) => name.toUpperCase()).join(" and ");
  return `<p>The missing view is <strong>${escapeHtml(question.explanation.missingView.toUpperCase())}</strong>, judged against the given ${escapeHtml(given)} views. Shared dimensions and edge visibility must agree with both.</p>${
    facts.length === 0 ? "" : `<h4>View correspondences</h4>${list(facts)}`
  }${wrong.length === 0 ? "" : `<h4>Why the distractors fail</h4>${list(wrong)}`}`;
};

const angleExplanation = (question: Extract<AnyPatQuestion, { readonly type: "angle" }>): string => {
  const measured = Object.entries(question.explanation.measuredDegrees)
    .sort(([first], [second]) => Number(first) - Number(second))
    .map(([id, degrees]) => `Angle <strong>${escapeHtml(id)}</strong>: ${formatNumber(degrees)}°`);
  const ascending = question.explanation.orderSmallestToLargest
    .map((id) => {
      const degrees = question.explanation.measuredDegrees[String(id)];
      return degrees === undefined ? String(id) : `${id} (${formatNumber(degrees)}°)`;
    })
    .join(" &lt; ");
  return `<p>Comparing the actual angular separations (arm length and orientation do not matter) gives <strong>${ascending}</strong> from smallest to largest.</p><h4>Measured angles</h4>${list(measured)}`;
};

const paperExplanation = (question: Extract<AnyPatQuestion, { readonly type: "paper-folding" }>): string => {
  const unfold = question.explanation.unfoldOrder.map((foldId, index) =>
    `${index + 1}. Reverse <strong>${escapeHtml(foldId)}</strong>`);
  const punches = Object.entries(question.explanation.punchLayers).map(([punchId, layers]) =>
    `<strong>${escapeHtml(punchId)}</strong>: penetrates ${layers.length} layer${layers.length === 1 ? "" : "s"} (${layers.map(escapeHtml).join(", ")})`);
  const holes = question.explanation.finalHoles.map((point) => escapeHtml(formatPoint2(point)));
  return `<p>Undo the ${question.prompt.folds.length} fold${question.prompt.folds.length === 1 ? "" : "s"} in reverse order. Every punched layer reflects across each fold line that affected it (a punch on a fold line is mirror-completed into a full hole), producing ${holes.length} hole${holes.length === 1 ? "" : "s"} in the final pattern.</p>${
    unfold.length === 0 ? "" : `<h4>Reverse-unfold order</h4>${list(unfold)}`
  }${punches.length === 0 ? "" : `<h4>Punch depth</h4>${list(punches)}`
  }${holes.length === 0 ? "" : `<h4>Final hole centers</h4>${list(holes)}`}`;
};

const cubeExplanation = (question: Extract<AnyPatQuestion, { readonly type: "cube-counting" }>): string => {
  const cubes = question.explanation.matchingCubes.map((cube) => escapeHtml(formatPoint3(cube)));
  const sides = question.explanation.targetPaintedFaces;
  const total = question.prompt.figure.cubes.length;
  const floating = question.prompt.figure.floatingCount;
  return `<p>The figure contains ${total} cube${total === 1 ? "" : "s"}${floating > 0 ? ` (including ${floating} floating, side-supported cube${floating === 1 ? "" : "s"})` : ""}. Under the rule that every exposed face except a cube's bottom face is painted, <strong>${question.explanation.count}</strong> of them ha${question.explanation.count === 1 ? "s" : "ve"} exactly ${sides} painted face${sides === 1 ? "" : "s"}.</p>${
    cubes.length === 0 ? "" : `<h4>Matching cube coordinates</h4>${list(cubes)}`
  }`;
};

type FormQuestion = Extract<AnyPatQuestion, { readonly type: "form-development" }>;
type FacePattern = NonNullable<FormQuestion["prompt"]["net"]["faces"][number]["pattern"]>;

/** Human description of one face's actual printed pattern and its anchor. */
const facePatternText = (pattern: FacePattern): string => {
  const corner = pattern.anchorVertex === undefined ? "" : ` toward corner ${pattern.anchorVertex + 1} of the face`;
  const edge = pattern.anchorEdge === undefined ? "" : ` toward edge ${pattern.anchorEdge + 1} of the face`;
  switch (pattern.kind) {
    case "shaded": return "fully shaded";
    case "half-shaded": return `half-shaded, shaded half${edge}`;
    case "diagonal-shaded": return `diagonally half-shaded, shaded half${corner}`;
    case "stripes": return `striped, bands widening${corner}`;
    case "dot": return `a dot offset from the centre${corner}`;
    case "label": return `label "${pattern.label ?? "?"}" with its top${corner}`;
    default: return pattern.kind;
  }
};

const formMutationText = (
  question: FormQuestion,
  mutation: string | undefined,
  patternByFace: ReadonlyMap<string, FacePattern>,
): string => {
  if (mutation === undefined) {
    return "does not fold into the solid the net produces";
  }
  if (mutation === "mirrored-solid") {
    return "mirror image of the folded solid; its chirality is reversed, so no rotation makes it match the net";
  }
  const rotated = /^pattern-rotated-(.+)-(\d+)$/u.exec(mutation);
  if (rotated?.[1] !== undefined && rotated[2] !== undefined) {
    const pattern = patternByFace.get(rotated[1]);
    const patternText = pattern === undefined ? "pattern" : facePatternText(pattern);
    return `the ${patternText} on face ${rotated[1]} is rotated by ${rotated[2]} step${rotated[2] === "1" ? "" : "s"} from the orientation folding produces`;
  }
  if (mutation.startsWith("pattern-adjacency-")) {
    const rest = mutation.slice("pattern-adjacency-".length);
    // Face ids contain hyphens; split against the known ids.
    const faceIds = question.prompt.polyhedron.faces.map(({ id }) => id);
    const first = faceIds.find((id) => rest.startsWith(`${id}-`));
    const second = first === undefined ? undefined : rest.slice(first.length + 1);
    if (first !== undefined && second !== undefined && faceIds.includes(second)) {
      return `the patterns of faces ${first} and ${second} are swapped/moved, so the marked faces sit on the wrong faces of the solid`;
    }
    return "marked patterns sit on the wrong faces of the solid";
  }
  const deformation: Readonly<Record<string, string>> = {
    "wrong-height": "the solid's height is wrong for the net's faces",
    "wrong-width": "the solid's width is wrong for the net's faces",
    "wrong-depth": "the solid's depth is wrong for the net's faces",
    "wrong-taper": "the solid tapers by the wrong amount for the net's faces",
    "wrong-slant": "the solid leans/slants where the net's faces do not",
  };
  return deformation[mutation] ?? titleCase(mutation);
};

const formExplanation = (question: FormQuestion): string => {
  const patternByFace = new Map<string, FacePattern>();
  const sidesByFace = new Map<string, number>();
  for (const face of question.prompt.net.faces) {
    sidesByFace.set(face.faceId, face.polygon.length);
    if (face.pattern !== undefined) patternByFace.set(face.faceId, face.pattern);
  }
  const marked = question.explanation.markedFaces.map((faceId) => {
    const pattern = patternByFace.get(faceId);
    const sides = sidesByFace.get(faceId);
    const shape = sides === undefined ? "" : ` (${sides}-sided face)`;
    return `<strong>${escapeHtml(faceId)}</strong>${shape}: ${escapeHtml(pattern === undefined ? "marked" : facePatternText(pattern))}`;
  });
  const markedSet = new Set(question.explanation.markedFaces);
  const neighbours = new Map<string, string[]>();
  for (const { faceA, faceB } of question.explanation.adjacency) {
    if (markedSet.has(faceA)) neighbours.set(faceA, [...(neighbours.get(faceA) ?? []), faceB]);
    if (markedSet.has(faceB)) neighbours.set(faceB, [...(neighbours.get(faceB) ?? []), faceA]);
  }
  const adjacency = [...neighbours.entries()].map(([faceId, touching]) =>
    `<strong>${escapeHtml(faceId)}</strong> touches ${touching.map(escapeHtml).join(", ")}`);
  const wrong = question.choices.flatMap((choice, index) =>
    index === question.correctChoiceIndex
      ? []
      : [`<strong>${answerLetter(index)}</strong>: ${escapeHtml(formMutationText(question, choice.mutation, patternByFace))}`]);
  const intro = marked.length === 0
    ? "The net carries no face markings, so the correct solid is decided by face shapes, adjacency, and chirality alone."
    : `Folding the net carries each marking rigidly with its face: the correct solid keeps all ${marked.length} marked face${marked.length === 1 ? "" : "s"} on the right faces, with pattern orientation and chirality unchanged.`;
  return `<p>${intro}</p>${
    marked.length === 0 ? "" : `<h4>Marked faces in the net</h4>${list(marked)}`
  }${adjacency.length === 0 ? "" : `<h4>Faces each marked face must touch</h4>${list(adjacency)}`
  }${wrong.length === 0 ? "" : `<h4>Why the distractors fail</h4>${list(wrong)}`}`;
};

export const renderQuestionExplanationHtml = (question: AnyPatQuestion): string => {
  switch (question.type) {
    case "aperture": return apertureExplanation(question);
    case "view-recognition": return tfeExplanation(question);
    case "angle": return angleExplanation(question);
    case "paper-folding": return paperExplanation(question);
    case "cube-counting": return cubeExplanation(question);
    case "form-development": return formExplanation(question);
    default: return question satisfies never;
  }
};

export const renderQuestionSolutionHtml = (question: AnyPatQuestion, number: number): string =>
  `<article class="solution-card" data-solution-question="${number}"><header><span>Question ${number}</span><strong>Correct answer: ${
    escapeHtml(correctAnswerDisplay(question))
  }</strong></header>${correctChoiceArtwork(question)}<div class="solution-explanation">${
    renderQuestionExplanationHtml(question)
  }</div></article>`;

const answerKey = (questions: readonly AnyPatQuestion[]): string => {
  const entries = questions.map((question, index) =>
    `<div class="solution-key-item"><span>${index + 1}</span><strong>${escapeHtml(correctAnswerDisplay(question))}</strong></div>`).join("");
  return `<section class="exam-page solution-key-page"><header class="section-header"><div><strong>Answer Key</strong><span>Correct choices for all questions.</span></div></header><div class="solution-key-grid">${entries}</div></section>`;
};

const chunks = <T>(values: readonly T[], size: number): readonly (readonly T[])[] => {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
};

const fullSolutions = (questions: readonly AnyPatQuestion[]): string => chunks(questions, 2)
  .map((group, pageIndex) => {
    const firstQuestionNumber = pageIndex * 2 + 1;
    const cards = group.map((question, index) =>
      renderQuestionSolutionHtml(question, firstQuestionNumber + index)).join("");
    return `<section class="exam-page solution-page"><header class="section-header"><div><strong>Solutions &amp; Explanations</strong><span>Use after completing the test.</span></div></header><div class="solution-stack">${cards}</div></section>`;
  }).join("");

const solutionStyles = `<style id="manipat-solution-styles">
.solution-key-page,.solution-page{page-break-before:always}.solution-key-grid{display:grid;grid-template-columns:repeat(5,1fr);gap:10px 18px;padding:24px 18px}.solution-key-item{display:flex;justify-content:space-between;gap:12px;border-bottom:1px solid #d7d7d7;padding:5px 2px;font:14px Arial,Helvetica,sans-serif}.solution-key-item span{color:#555}.solution-stack{display:grid;grid-template-rows:1fr 1fr;gap:12px;min-height:9in;padding:8px 0}.solution-card{border:1px solid #cfcfcf;border-radius:6px;padding:12px 14px;break-inside:avoid;overflow:hidden}.solution-card header{display:flex;justify-content:space-between;align-items:baseline;gap:16px;border-bottom:1px solid #e1e1e1;padding-bottom:7px;margin-bottom:8px;font:14px Arial,Helvetica,sans-serif}.solution-card header span{font-weight:700}.solution-card header strong{font-size:15px}.solution-choice-art{display:flex;justify-content:center;align-items:center;min-height:95px;max-height:165px;margin:4px auto 8px}.solution-choice-art svg{display:block;max-width:260px;max-height:160px;width:auto;height:auto}.solution-explanation{font:12.5px/1.4 Arial,Helvetica,sans-serif;color:#222}.solution-explanation p{margin:5px 0 7px}.solution-explanation h4{margin:8px 0 3px;font-size:12.5px}.solution-explanation ul{margin:3px 0 5px 18px;padding:0}.solution-explanation li{margin:2px 0}@media screen{.solution-key-page,.solution-page{background:#fff}}@media print{.solution-card{box-shadow:none}}
</style>`;

/**
 * Applies a solution mode to a rendered exam. `"none"` strips every
 * answer-recoverable field from the file (see `stripExamHtmlAnswers`) —
 * it is not a no-op. `"key"`/`"full"` append the answer appendix and
 * (re-)embed the canonical questions so the result can be validated.
 */
export const augmentExamHtmlWithSolutions = (
  html: string,
  questions: readonly AnyPatQuestion[],
  mode: ExamSolutionMode,
): string => {
  if (mode === "none") return stripExamHtmlAnswers(html, questions);
  const mainClose = "</main>";
  const headClose = "</head>";
  if (!html.includes(mainClose) || !html.includes(headClose)) {
    throw new Error("Exam HTML is missing the expected head/main markers for solution augmentation");
  }
  const appendix = `${answerKey(questions)}${mode === "full" ? fullSolutions(questions) : ""}`;
  return embedCanonicalExamData(html, questions)
    .replace(headClose, `${solutionStyles}${headClose}`)
    .replace(mainClose, `${appendix}${mainClose}`);
};
