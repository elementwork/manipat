import {
  QUESTION_SCHEMA_VERSION,
  canonicalStringify,
  type JsonValue,
  type PatQuestionType,
} from "@manipat/core";
import { ConfigurationError } from "./errors.js";
import type { AnyPatQuestion } from "./types.js";

export const EXAM_DATA_SCRIPT_ID = "manipat-exam-data";

/**
 * What question data an exam HTML file embeds.
 *
 * - `"canonical"`: the full canonical questions (correctChoiceIndex,
 *   explanation, mutation/distractor reasons, fingerprints, recipes, seeds).
 *   Required by validate/inspect/interactive-viewer workflows and by
 *   `--solutions key|full` files, which already disclose the answers.
 * - `"stripped"`: the student-facing `--solutions none` form. Only
 *   `{ id, type, choiceCount }` per question is embedded, the manifest/cover
 *   seed is withheld (the deterministic generator would otherwise regenerate
 *   the answers), and answer-bearing SVG `data-*` attributes (e.g. form
 *   `data-face-id`) are scrubbed from the printed artwork. A stripped file
 *   cannot be fully validated; see {@link StrippedExamDataError}.
 */
export type ExamDataMode = "canonical" | "stripped";

/** Placeholder written wherever a stripped exam would otherwise show its seed. */
export const EXAM_SEED_WITHHELD = "withheld (solutions=none)";

/** The only per-question record a stripped exam embeds. */
export interface StrippedExamQuestion {
  readonly id: string;
  readonly type: PatQuestionType;
  readonly choiceCount: number;
}

export interface ExamHtmlOptions {
  readonly seed: string;
  readonly profile: string;
  readonly difficulty: string;
  readonly engineVersion: string;
  /** Canonical question schema; defaults to the current version. */
  readonly schemaVersion?: number;
  readonly cliVersion: string;
  readonly requestedCategoryCounts: Readonly<Partial<Record<PatQuestionType, number>>>;
  readonly acceptedCategoryCounts: Readonly<Record<string, number>>;
  readonly difficultyDistribution: Readonly<Record<string, number>>;
  /**
   * Cover-page time limit in minutes. When omitted it is derived from the
   * question count at the DAT PAT pace (90 questions / 60 minutes, i.e.
   * 40 seconds per question, rounded up), so a 15-question section set
   * reads 10 minutes instead of a hard-coded 60.
   */
  readonly timeLimitMinutes?: number;
  /**
   * Embedded-data mode; defaults to `"canonical"` so existing
   * validate/inspect/study workflows keep working. Student-facing exports
   * (`--solutions none`) must pass `"stripped"` (or route the rendered HTML
   * through `augmentExamHtmlWithSolutions(..., "none")`, which strips it).
   */
  readonly dataMode?: ExamDataMode;
}

interface EmbeddedExam {
  readonly format: "manipat-exam-html-v1";
  /** Absent in files written before stripped export existed; those are canonical. */
  readonly dataKind?: ExamDataMode;
  readonly manifest: ExamHtmlOptions;
  readonly questions: readonly AnyPatQuestion[] | readonly StrippedExamQuestion[];
}

/** Parsed embedded exam data, discriminated by {@link ExamDataMode}. */
export type ExamEmbeddedData =
  | {
    readonly kind: "canonical";
    readonly manifest: ExamHtmlOptions;
    readonly questions: readonly AnyPatQuestion[];
  }
  | {
    readonly kind: "stripped";
    readonly manifest: ExamHtmlOptions;
    readonly questions: readonly StrippedExamQuestion[];
  };

/**
 * Thrown when canonical questions are requested from a stripped
 * (`--solutions none`) exam. The file is structurally sound — the counts
 * below come from its embedded stripped records — but answers and canonical
 * question data were deliberately withheld, so full validation, inspection,
 * and interactive viewing are impossible from this file alone. Use the
 * `--solutions key|full` (canonical) export for those workflows.
 */
export class StrippedExamDataError extends Error {
  public readonly questionCount: number;
  public readonly questionsByType: Readonly<Record<string, number>>;

  public constructor(questions: readonly StrippedExamQuestion[]) {
    const questionsByType: Record<string, number> = {};
    for (const { type } of questions) questionsByType[type] = (questionsByType[type] ?? 0) + 1;
    super(
      `This is a stripped exam (--solutions none): answers and canonical question data were withheld, `
      + `so it cannot be fully validated, inspected, or opened in the interactive viewer. `
      + `Structural check only: ${questions.length} question(s) embedded. `
      + `Regenerate with --solutions key or --solutions full for a canonical, validatable file.`,
    );
    this.name = "StrippedExamDataError";
    this.questionCount = questions.length;
    this.questionsByType = questionsByType;
  }
}

const CATEGORY_DETAILS: Readonly<Record<PatQuestionType, { readonly title: string; readonly directions: string }>> = {
  aperture: {
    title: "Apertures",
    directions: "Select the one opening through which the object could pass.",
  },
  "view-recognition": {
    title: "View Recognition",
    directions: "Select the missing orthographic view. Solid lines are visible edges; dashed lines are hidden edges.",
  },
  angle: {
    title: "Angle Discrimination",
    directions: "Rank angles 1–4 from smallest to largest and select the matching order.",
  },
  "paper-folding": {
    title: "Paper Folding",
    directions: "Follow the folds and punch, then select the hole pattern produced after the paper is completely unfolded.",
  },
  "cube-counting": {
    title: "Cube Counting",
    directions: "All exposed faces except the bottom resting surface are painted. Use each figure for its associated questions.",
  },
  "form-development": {
    title: "Spatial Relations",
    directions: "Select the three-dimensional solid that can be formed by folding the flat pattern.",
  },
};

const QUESTIONS_PER_PAGE: Readonly<Record<Exclude<PatQuestionType, "cube-counting">, number>> = {
  aperture: 5,
  "view-recognition": 4,
  angle: 5,
  "paper-folding": 4,
  "form-development": 5,
};

const escapeHtml = (value: string): string => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

const answerLetter = (index: number): string => String.fromCharCode(65 + index);

const svgText = (
  x: number,
  y: number,
  value: string,
  size = 14,
  anchor = "start",
  weight = "normal",
): string => `<text fill="#111" font-family="Arial, Helvetica, sans-serif" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" x="${x}" y="${y}">${escapeHtml(value)}</text>`;

const positionedSvg = (content: string, x: number, y: number, width: number, height: number): string =>
  content.replace("<svg", `<svg height="${height}" preserveAspectRatio="xMidYMid meet" width="${width}" x="${x}" y="${y}"`);

interface SvgBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const formatDimension = (value: number): string => String(Math.round(value * 10_000) / 10_000);

/** Width/height of an SVG's viewBox in model units, when it declares one. */
const viewBoxSize = (svg: string): readonly [number, number] | undefined => {
  const match = /viewBox="([^"]+)"/u.exec(svg);
  if (match?.[1] === undefined) return undefined;
  const parts = match[1].trim().split(/[\s,]+/u).map(Number);
  const width = parts[2];
  const height = parts[3];
  if (parts.length !== 4 || width === undefined || height === undefined
    || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  return [width, height];
};

/**
 * Lays out a group of SVGs (prompt/given views plus choices) at one shared
 * model-unit → display scale, so size comparisons across the group stay
 * meaningful on the printed page. The shared scale is the largest that fits
 * every member inside its layout box; each SVG is then sized
 * `viewBox × scale` (never stretched — display aspect always equals viewBox
 * aspect) and centred in its box. Members without a parseable viewBox fall
 * back to filling their box with `preserveAspectRatio="meet"`.
 */
const uniformlyScaledSvgs = (
  items: readonly { readonly svg: string; readonly box: SvgBox }[],
): readonly string[] => {
  const sizes = items.map(({ svg }) => viewBoxSize(svg));
  const scale = items.reduce((shared, { box }, index) => {
    const size = sizes[index];
    if (size === undefined) return shared;
    return Math.min(shared, box.width / size[0], box.height / size[1]);
  }, Number.POSITIVE_INFINITY);
  return items.map(({ svg, box }, index) => {
    const size = sizes[index];
    if (size === undefined || !Number.isFinite(scale)) {
      return positionedSvg(svg, box.x, box.y, box.width, box.height);
    }
    const width = size[0] * scale;
    const height = size[1] * scale;
    return svg.replace(
      "<svg",
      `<svg height="${formatDimension(height)}" preserveAspectRatio="xMidYMid meet" width="${formatDimension(width)}" x="${formatDimension(box.x + (box.width - width) / 2)}" y="${formatDimension(box.y + (box.height - height) / 2)}"`,
    );
  });
};

const cell = (x: number, width: number, label: string, artwork: string, height = 282): string =>
  `<rect fill="#fff" height="${height - 2}" stroke="#222" stroke-width="1.25" width="${width}" x="${x}" y="1"/>${artwork}${label.length === 0 ? "" : svgText(x + width / 2, height - 14, label, 15, "middle", "700")}`;

const rowSvg = (question: AnyPatQuestion, number: number): string => {
  const title = `${CATEGORY_DETAILS[question.type].title} — Question ${number}`;
  switch (question.type) {
    case "aperture": {
      const promptW = 240;
      const cw = (1223 - promptW) / 5;
      // Pictorial prompt and aperture choices share one model-unit scale:
      // an opening that is the wrong size must look the wrong size.
      const scaled = uniformlyScaledSvgs([
        { svg: question.prompt.pictorialSvg, box: { x: 10, y: 24, width: promptW - 20, height: 238 } },
        ...question.choices.map((choice, index) => ({
          svg: choice.svg,
          box: { x: promptW + cw * index + 8, y: 24, width: cw - 16, height: 226 },
        })),
      ]);
      const prompt = scaled[0] ?? "";
      const choices = question.choices.map((choice, index) =>
        cell(promptW + cw * index, cw, answerLetter(index), scaled[index + 1] ?? "")).join("");
      return `<svg aria-label="${escapeHtml(title)}" class="question-row" role="img" viewBox="0 0 1225 284" xmlns="http://www.w3.org/2000/svg"><title>${escapeHtml(title)}</title>${cell(0, promptW, "", prompt)}${choices}</svg>`;
    }
    case "view-recognition": {
      const rowH = 354;
      const panelW = 520;
      const cw = (1223 - panelW) / 4;
      const cx = 260;
      const cy = 176;
      const views = new Map(question.prompt.givenViews.map((view) => [view.name, view]));
      const labels: Record<string, string> = { top: "TOP", front: "FRONT", end: "END" };
      const positions: Readonly<Record<"top" | "front" | "end", readonly [number, number]>> = {
        top: [130, 8],
        front: [130, 182],
        end: [390, 182],
      };
      const cross = `<line x1="4" y1="${cy}" x2="516" y2="${cy}" stroke="#222" stroke-width="1.2"/><line x1="${cx}" y1="4" x2="${cx}" y2="350" stroke="#222" stroke-width="1.2"/>`;
      // Given views and choices share one model-unit scale so width/height
      // correspondence between views can be judged from the printed sizes.
      const givenEntries = (Object.entries(positions) as Array<["top" | "front" | "end", readonly [number, number]]>)
        .flatMap(([name, [x, y]]) => {
          const view = views.get(name);
          return view === undefined ? [] : [{ name, x, y, svg: view.svg }];
        });
      const scaled = uniformlyScaledSvgs([
        ...givenEntries.map(({ x, y, svg }) => ({
          svg,
          box: { x: x - 124, y: y + 18, width: 248, height: 148 },
        })),
        ...question.choices.map((choice, index) => ({
          svg: choice.svg,
          box: { x: panelW + cw * index + 8, y: 30, width: cw - 16, height: 292 },
        })),
      ]);
      const scaledGiven = new Map(givenEntries.map(({ name }, index) => [name, scaled[index] ?? ""]));
      const prompt = (Object.entries(positions) as Array<["top" | "front" | "end", readonly [number, number]]>).map(([name, [x, y]]) => {
        const label = svgText(x, y + 13, labels[name] ?? name.toUpperCase(), 11, "middle", "700");
        const artwork = scaledGiven.get(name);
        if (artwork === undefined) return `${label}${svgText(x, y + 112, "?", 38, "middle")}`;
        return `${label}${artwork}`;
      }).join("");
      const choices = question.choices.map((choice, index) =>
        cell(panelW + cw * index, cw, answerLetter(index), scaled[givenEntries.length + index] ?? "", rowH - 2)).join("");
      return `<svg aria-label="${escapeHtml(title)}" class="question-row" role="img" viewBox="0 0 1225 ${rowH}" xmlns="http://www.w3.org/2000/svg"><title>${escapeHtml(title)}</title>${cell(0, panelW, "", `${cross}${prompt}`, rowH - 2)}${choices}</svg>`;
    }
    case "angle": {
      const angleW = 820;
      const prompt = positionedSvg(question.prompt.svg, 4, 8, angleW - 8, 268);
      const choices = question.choices.map(({ order }, index) => {
        const y = 55 + index * 50;
        return `${svgText(angleW + 24, y, `${answerLetter(index)})`, 15, "start", "700")}${svgText(angleW + 58, y, order.join(" – "), 15)}`;
      }).join("");
      return `<svg aria-label="${escapeHtml(title)}" class="question-row" role="img" viewBox="0 0 1225 284" xmlns="http://www.w3.org/2000/svg"><title>${escapeHtml(title)}</title><rect fill="#fff" height="282" stroke="#222" stroke-width="1.25" width="1223" x="1" y="1"/>${prompt}${choices}</svg>`;
    }
    case "paper-folding": {
      const rowH = 376;
      const diagramSize = 160;
      const steps = question.prompt.stepSvgs;
      const stepGap = 14;
      // Panels are folds+1 (one per fold, then punch) or folds+2 when an
      // initial unfolded panel precedes the folds; label either layout.
      const hasInitialPanel = steps.length === question.prompt.folds.length + 2;
      const stepsBlock = steps.map((step, index) => {
        const x = 18 + index * (diagramSize + stepGap);
        const label = index === steps.length - 1
          ? "PUNCH"
          : hasInitialPanel && index === 0 ? "START" : `FOLD ${hasInitialPanel ? index : index + 1}`;
        return `${positionedSvg(step, x, 10, diagramSize, diagramSize)}${svgText(x + diagramSize / 2, 182, label, 10, "middle", "700")}`;
      }).join("");
      const choiceGap = 18;
      const choiceStart = 18;
      const choices = question.choices.map((choice, index) => {
        const x = choiceStart + index * (diagramSize + choiceGap);
        return `${positionedSvg(choice.svg, x, 198, diagramSize, diagramSize)}${svgText(x + diagramSize / 2, 370, answerLetter(index), 11, "middle", "700")}`;
      }).join("");
      return `<svg aria-label="${escapeHtml(title)}" class="question-row question-row-paper" role="img" viewBox="0 0 1225 ${rowH}" xmlns="http://www.w3.org/2000/svg"><title>${escapeHtml(title)}</title><rect fill="#fff" height="${rowH - 2}" stroke="#222" stroke-width="1.25" width="1223" x="1" y="1"/>${stepsBlock}${choices}</svg>`;
    }
    case "cube-counting": {
      const figW = 355;
      const prompt = positionedSvg(question.prompt.figure.svg, 10, 22, figW - 20, 238);
      const sideWord = question.prompt.targetPaintedFaces === 1 ? "side" : "sides";
      const qText = `How many cubes have exactly ${question.prompt.targetPaintedFaces} ${sideWord} painted?`;
      const choices = question.choices.map((choice, index) =>
        `${svgText(figW + 30, 92 + index * 35, `${answerLetter(index)})`, 14, "start", "700")}${svgText(figW + 62, 92 + index * 35, String(choice), 14)}`).join("");
      return `<svg aria-label="${escapeHtml(title)}" class="question-row" role="img" viewBox="0 0 1225 284" xmlns="http://www.w3.org/2000/svg"><title>${escapeHtml(title)}</title>${cell(0, figW, "", prompt)}${svgText(figW + 30, 50, `Q${number}. ${qText}`, 15, "start", "700")}${choices}</svg>`;
    }
    case "form-development": {
      const promptW = 300;
      const cw = (1223 - promptW) / 4;
      // Net and folded choices share one model-unit scale; per-figure
      // normalisation would erase the size differences being tested.
      const scaled = uniformlyScaledSvgs([
        { svg: question.prompt.svg, box: { x: 12, y: 26, width: promptW - 24, height: 232 } },
        ...question.choices.map((choice, index) => ({
          svg: choice.svg,
          box: { x: promptW + cw * index + 10, y: 28, width: cw - 20, height: 220 },
        })),
      ]);
      const prompt = scaled[0] ?? "";
      const choices = question.choices.map((choice, index) =>
        cell(promptW + cw * index, cw, answerLetter(index), scaled[index + 1] ?? "")).join("");
      return `<svg aria-label="${escapeHtml(title)}" class="question-row" role="img" viewBox="0 0 1225 284" xmlns="http://www.w3.org/2000/svg"><title>${escapeHtml(title)}</title>${cell(0, promptW, "", prompt)}${choices}</svg>`;
    }
    default:
      return question satisfies never;
  }
};

const chunk = <T>(values: readonly T[], size: number): readonly (readonly T[])[] => {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
};

const pageHeader = (type: PatQuestionType, pageIndex: number, pageCount: number): string => {
  const details = CATEGORY_DETAILS[type];
  return `<header class="section-header"><div><strong>${escapeHtml(details.title)}</strong><span>${escapeHtml(details.directions)}</span></div><small>Section page ${pageIndex + 1} of ${pageCount}</small></header>`;
};

const standardSectionPages = (
  type: Exclude<PatQuestionType, "cube-counting">,
  questions: readonly AnyPatQuestion[],
  numberById: ReadonlyMap<string, number>,
): string => {
  const groups = chunk(questions, QUESTIONS_PER_PAGE[type]);
  return groups.map((group, pageIndex) => `<section class="exam-page category-${escapeHtml(type)}">${pageHeader(type, pageIndex, groups.length)}<div class="question-stack">${group.map((question) => `<article class="exam-question" data-exam-question data-number="${numberById.get(question.id) ?? 0}" id="question-${numberById.get(question.id) ?? 0}"><div class="question-number">${numberById.get(question.id) ?? 0}</div>${rowSvg(question, numberById.get(question.id) ?? 0)}</article>`).join("")}</div></section>`).join("");
};

const cubeGroup = (
  questions: readonly Extract<AnyPatQuestion, { readonly type: "cube-counting" }>[],
  numberById: ReadonlyMap<string, number>,
): string => {
  const first = questions[0];
  if (first === undefined) return "";
  // One figure may carry up to four questions; the group box grows
  // with the row count so the fourth row is never clipped.
  const height = Math.max(330, 54 + (questions.length - 1) * 86 + 62);
  const figure = positionedSvg(first.prompt.figure.svg, 12, 20, 350, height - 30);
  const rows = questions.map((question, index) => {
    const number = numberById.get(question.id) ?? 0;
    const sides = question.prompt.targetPaintedFaces;
    const sideWord = sides === 1 ? "side" : "sides";
    const y = 54 + index * 86;
    const choices = question.choices.map((choice, choiceIndex) => `${answerLetter(choiceIndex)}) ${choice}`).join("     ");
    return `${svgText(390, y, `${number}. How many cubes have exactly ${sides} ${sideWord} painted?`, 15, "start", "700")}${svgText(410, y + 35, choices, 14)}`;
  }).join("");
  const heightInches = (2.28 * height / 330).toFixed(2);
  return `<article class="cube-figure-group" style="height:${heightInches}in"><svg aria-label="Cube counting shared figure" class="cube-group-svg" role="img" viewBox="0 0 1225 ${height}" xmlns="http://www.w3.org/2000/svg"><rect fill="#fff" height="${height - 2}" stroke="#222" stroke-width="1.25" width="1223" x="1" y="1"/>${figure}${rows}</svg></article>`;
};

const cubeGroupHeightInches = (questionCount: number): number =>
  2.28 * Math.max(330, 54 + (questionCount - 1) * 86 + 62) / 330;

const cubeSectionPages = (
  questions: readonly Extract<AnyPatQuestion, { readonly type: "cube-counting" }>[],
  numberById: ReadonlyMap<string, number>,
): string => {
  const byFigure: Array<Array<Extract<AnyPatQuestion, { readonly type: "cube-counting" }>>> = [];
  for (const question of questions) {
    const last = byFigure.at(-1);
    if (last !== undefined && last[0]?.prompt.figure.id === question.prompt.figure.id) last.push(question);
    else byFigure.push([question]);
  }
  // Paginate by accumulated group height (four-question groups are
  // taller) so a page never overflows its printable area.
  const pages: Array<typeof byFigure> = [];
  let page: typeof byFigure = [];
  let pageHeight = 0;
  for (const group of byFigure) {
    const groupHeight = cubeGroupHeightInches(group.length) + 0.06;
    if (page.length > 0 && pageHeight + groupHeight > 9.6) {
      pages.push(page);
      page = [];
      pageHeight = 0;
    }
    page.push(group);
    pageHeight += groupHeight;
  }
  if (page.length > 0) pages.push(page);
  return pages.map((groups, pageIndex) => `<section class="exam-page category-cube-counting">${pageHeader("cube-counting", pageIndex, pages.length)}<div class="cube-stack">${groups.map((group) => cubeGroup(group, numberById)).join("")}</div></section>`).join("");
};

const answerSheet = (questions: readonly AnyPatQuestion[]): string => {
  // Column count follows each question's own choice count (4 for
  // TFE/angle/form, 5 for aperture/paper/cube), including in mixed sets:
  // a four-choice item must not render a phantom fifth bubble column just
  // because another section has five choices.
  const items = questions.map((question, index) => {
    const choices = Array.from({ length: question.choices.length }, (_, choiceIndex) => `<span>${answerLetter(choiceIndex)} ○</span>`).join("");
    return `<div class="answer-item" style="--answer-choices:${question.choices.length}"><b>${index + 1}</b>${choices}</div>`;
  }).join("");
  const singlePageClass = questions.length <= 90 ? " answer-sheet-single-page" : "";
  return `<section class="exam-page answer-sheet${singlePageClass}"><header class="section-header"><div><strong>Answer Sheet</strong><span>Mark one answer for each question.</span></div></header><div class="answer-grid">${items}</div></section>`;
};

/** DAT PAT pace: 90 questions in 60 minutes. */
export const examTimeLimitMinutes = (
  questionCount: number,
  override?: number,
): number => {
  if (override !== undefined) {
    if (!Number.isInteger(override) || override <= 0) {
      throw new ConfigurationError(
        `Exam timeLimitMinutes must be a positive integer, got ${String(override)}`,
      );
    }
    return override;
  }
  return Math.ceil(questionCount * 40 / 60);
};

const coverPage = (questions: readonly AnyPatQuestion[], options: ExamHtmlOptions): string => {
  const sectionCount = new Set(questions.map(({ type }) => type)).size;
  const minutes = examTimeLimitMinutes(questions.length, options.timeLimitMinutes);
  const sectionWord = sectionCount === 1 ? "section" : "sections";
  const questionWord = questions.length === 1 ? "question" : "questions";
  const minuteWord = minutes === 1 ? "minute" : "minutes";
  const instruction = sectionCount === 1
    ? "Work through the section in order."
    : `Work through all ${sectionCount} sections in order.`;
  return `<section class="exam-page cover-page"><div class="cover-content"><p class="eyebrow">ManipAT</p><h1>Perceptual Ability Practice Test</h1><p class="cover-meta">${questions.length} ${questionWord} · ${minutes} ${minuteWord} · ${sectionCount} ${sectionWord}</p><div class="cover-rule"></div><h2>Instructions</h2><p>${instruction} Choose the single best answer for each question. Use the separate answer sheet to record responses.</p><dl><div><dt>Seed</dt><dd>${escapeHtml(options.seed)}</dd></div><div><dt>Profile</dt><dd>${escapeHtml(options.profile)}</dd></div><div><dt>Difficulty</dt><dd>${escapeHtml(options.difficulty)}</dd></div></dl></div></section>`;
};

const style = String.raw`<style>
  :root{color-scheme:light;--ink:#111;--line:#222;--paper:#fff;--screen:#e8ebe9}*{box-sizing:border-box}html{background:var(--screen)}body{background:var(--screen);color:var(--ink);font-family:Arial,Helvetica,sans-serif;margin:0}.exam{margin:0 auto;max-width:8.5in}.exam-page{background:#fff;box-shadow:0 2px 14px #0002;margin:18px auto;min-height:11in;padding:.28in;width:8.5in}.section-header{align-items:flex-start;border-bottom:1.5px solid #111;display:flex;justify-content:space-between;margin-bottom:.1in;padding-bottom:.07in}.section-header div{display:flex;flex-direction:column;gap:2px}.section-header strong{font-size:13pt}.section-header span{font-size:7.5pt;line-height:1.25;max-width:6.6in}.section-header small{font-size:7pt;white-space:nowrap}.question-stack{display:flex;flex-direction:column}.exam-question{height:1.93in;position:relative}.category-view-recognition .exam-question{height:2.36in}.category-paper-folding .exam-question{height:2.36in}.question-number{font-size:7pt;font-weight:700;left:3px;position:absolute;top:3px;z-index:2}.question-row{display:block;height:100%;width:100%}.cube-stack{display:flex;flex-direction:column;gap:.06in}.cube-figure-group{height:2.28in}.cube-group-svg{display:block;height:100%;width:100%}.cover-page{align-items:center;display:flex;justify-content:center}.cover-content{max-width:6.6in}.eyebrow{font-size:11pt;font-weight:700;letter-spacing:.14em;text-transform:uppercase}.cover-content h1{font-size:28pt;margin:.1in 0}.cover-meta{font-size:12pt}.cover-rule{border-top:2px solid #111;margin:.45in 0}.cover-content h2{font-size:15pt}.cover-content p{font-size:10pt;line-height:1.5}.cover-content dl{border-top:1px solid #777;margin-top:.4in;padding-top:.2in}.cover-content dl div{display:grid;font-size:9pt;grid-template-columns:1.2in 1fr;margin:.08in 0}.cover-content dt{font-weight:700}.cover-content dd{margin:0}.answer-grid{display:grid;gap:.08in .18in;grid-template-columns:repeat(3,1fr);padding-top:.08in}.answer-item{align-items:center;border-bottom:1px solid #bbb;display:grid;font-size:8.5pt;grid-template-columns:.3in repeat(var(--answer-choices,5),1fr);min-height:.25in}.answer-item span{text-align:center}
  @page{size:letter portrait;margin:0}@media print{html,body{background:#fff}.exam{margin:0;max-width:none}.exam-page{break-after:page;box-shadow:none;margin:0;min-height:11in;page-break-after:always;padding:.28in;width:8.5in}.exam-page:last-child{break-after:auto;page-break-after:auto}.exam-question,.cube-figure-group{break-inside:avoid;page-break-inside:avoid}.answer-sheet-single-page{break-inside:avoid;page-break-inside:avoid;height:11in;min-height:11in;max-height:11in;overflow:hidden}.answer-sheet-single-page .answer-grid{gap:.025in .16in;padding-top:.04in}.answer-sheet-single-page .answer-item{font-size:7.8pt;min-height:.2in}}
  @media screen and (max-width:850px){.exam{max-width:100%;overflow:auto}.exam-page{margin:8px 0;min-width:8.5in}}
</style>`;

const safelyEmbedJson = (value: EmbeddedExam): string =>
  canonicalStringify(value as unknown as JsonValue)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");

const examDataScript = (embedded: EmbeddedExam): string =>
  `<script id="${EXAM_DATA_SCRIPT_ID}" type="application/json">${safelyEmbedJson(embedded)}</script>`;

const examDataExpression = (): RegExp =>
  new RegExp(`<script id="${EXAM_DATA_SCRIPT_ID}" type="application/json">([\\s\\S]*?)<\\/script>`);

const PAT_QUESTION_TYPES: ReadonlySet<string> = new Set([
  "aperture", "view-recognition", "angle", "paper-folding", "cube-counting", "form-development",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Parses and structurally checks the embedded exam data. Canonical files
 * return full questions; stripped files return only
 * `{ id, type, choiceCount }` records (unique ids, known types,
 * choiceCount ≥ 2) — enough for a structural check, never for solving or
 * full validation.
 */
export const parseExamHtmlData = (html: string): ExamEmbeddedData => {
  const match = examDataExpression().exec(html);
  if (match?.[1] === undefined) throw new Error("Not a ManipAT standalone exam HTML file");
  const parsed: unknown = JSON.parse(match[1]);
  if (!isRecord(parsed) || parsed.format !== "manipat-exam-html-v1"
    || !isRecord(parsed.manifest) || !Array.isArray(parsed.questions)) {
    throw new Error("Standalone exam HTML has invalid embedded question data");
  }
  const manifest = parsed.manifest as unknown as ExamHtmlOptions;
  // Files written before stripped export existed carry no dataKind and are canonical.
  const dataKind = parsed.dataKind ?? "canonical";
  if (dataKind === "canonical") {
    const questions = parsed.questions as readonly AnyPatQuestion[];
    if (questions.some((question) => !isRecord(question)
      || typeof question.id !== "string" || typeof question.type !== "string")) {
      throw new Error("Standalone exam HTML has invalid embedded question data");
    }
    return { kind: "canonical", manifest, questions };
  }
  if (dataKind !== "stripped") {
    throw new Error("Standalone exam HTML has invalid embedded question data");
  }
  const questions = parsed.questions as readonly StrippedExamQuestion[];
  const ids = new Set<string>();
  for (const question of questions) {
    if (!isRecord(question) || typeof question.id !== "string" || question.id.length === 0
      || typeof question.type !== "string" || !PAT_QUESTION_TYPES.has(question.type)
      || !Number.isInteger(question.choiceCount) || question.choiceCount < 2
      || ids.has(question.id)) {
      throw new Error("Stripped exam HTML has invalid embedded question records");
    }
    ids.add(question.id);
  }
  return { kind: "stripped", manifest, questions };
};

/**
 * Returns the canonical questions embedded in an exam HTML file.
 * Throws {@link StrippedExamDataError} for stripped (`--solutions none`)
 * files instead of pretending their withheld data can be validated.
 */
export const extractExamQuestions = (html: string): readonly AnyPatQuestion[] => {
  const data = parseExamHtmlData(html);
  if (data.kind === "stripped") throw new StrippedExamDataError(data.questions);
  return data.questions;
};

const strippedQuestion = (question: AnyPatQuestion): StrippedExamQuestion => ({
  id: question.id,
  type: question.type,
  choiceCount: question.choices.length,
});

/**
 * Removes answer-bearing SVG `data-*` attributes (form `data-face-id`,
 * aperture/TFE `data-edge-id`, paper panel markers, …) from printed
 * artwork, keeping only the exam shell's own numbering attributes.
 */
const scrubAnswerBearingAttributes = (html: string): string =>
  html.replace(
    /\sdata-(?!exam-question(?:\s|>|=)|number=|solution-question=)[a-zA-Z][a-zA-Z0-9-]*="[^"]*"/gu,
    "",
  );

const replaceEmbeddedExam = (html: string, embedded: EmbeddedExam): string => {
  const script = examDataScript(embedded);
  if (examDataExpression().test(html)) return html.replace(examDataExpression(), script);
  return html.includes("</body>") ? html.replace("</body>", `${script}</body>`) : `${html}${script}`;
};

const synthesizedManifest = (questions: readonly AnyPatQuestion[]): ExamHtmlOptions => ({
  seed: EXAM_SEED_WITHHELD,
  profile: "unknown",
  difficulty: "unknown",
  engineVersion: "unknown",
  cliVersion: "unknown",
  requestedCategoryCounts: {},
  acceptedCategoryCounts: Object.fromEntries(
    [...new Set(questions.map(({ type }) => type))].map((type) => [
      type,
      questions.filter((question) => question.type === type).length,
    ]),
  ),
  difficultyDistribution: {},
});

/**
 * Returns a student-facing copy of an exam HTML file with every
 * answer-recoverable field removed: the embedded canonical JSON is replaced
 * by stripped `{ id, type, choiceCount }` records (dropping
 * correctChoiceIndex, explanation, mutation/distractorReason, fingerprints
 * and target fingerprints, recipes/geometry, and per-question seeds), the
 * manifest/cover seed is withheld, and answer-bearing SVG `data-*`
 * attributes are scrubbed from the artwork. Printed questions and choices
 * are unchanged. Idempotent on already-stripped files.
 */
export const stripExamHtmlAnswers = (
  html: string,
  questions?: readonly AnyPatQuestion[],
): string => {
  let manifest: ExamHtmlOptions;
  let stripped: readonly StrippedExamQuestion[];
  let originalSeed: string | undefined;
  if (examDataExpression().test(html)) {
    const data = parseExamHtmlData(html);
    manifest = data.manifest;
    originalSeed = data.manifest.seed;
    stripped = questions === undefined
      ? data.kind === "stripped" ? data.questions : data.questions.map(strippedQuestion)
      : questions.map(strippedQuestion);
  } else if (questions !== undefined) {
    manifest = synthesizedManifest(questions);
    stripped = questions.map(strippedQuestion);
  } else {
    return scrubAnswerBearingAttributes(html);
  }
  const embedded: EmbeddedExam = {
    format: "manipat-exam-html-v1",
    dataKind: "stripped",
    manifest: { ...manifest, seed: EXAM_SEED_WITHHELD },
    questions: stripped,
  };
  let result = scrubAnswerBearingAttributes(replaceEmbeddedExam(html, embedded));
  if (originalSeed !== undefined && originalSeed !== EXAM_SEED_WITHHELD) {
    result = result.replaceAll(`>${escapeHtml(originalSeed)}<`, `>${EXAM_SEED_WITHHELD}<`);
  }
  return result;
};

/**
 * Embeds the full canonical questions into an exam HTML file (upgrading a
 * stripped file), so `--solutions key|full` exports stay validatable via
 * {@link extractExamQuestions}. The existing manifest is preserved; a seed
 * already withheld by stripping cannot be recovered from the file.
 */
export const embedCanonicalExamData = (
  html: string,
  questions: readonly AnyPatQuestion[],
): string => {
  const manifest = examDataExpression().test(html)
    ? parseExamHtmlData(html).manifest
    : synthesizedManifest(questions);
  return replaceEmbeddedExam(html, {
    format: "manipat-exam-html-v1",
    dataKind: "canonical",
    manifest,
    questions,
  });
};

/**
 * Renders the printable exam. With `options.dataMode: "stripped"` the file
 * is student-facing (see {@link stripExamHtmlAnswers}); the default
 * `"canonical"` embeds full questions for validate/inspect/study workflows
 * and must not be handed out as a no-answers exam.
 */
export const renderExamHtml = (
  questions: readonly AnyPatQuestion[],
  options: ExamHtmlOptions,
): string => {
  const dataMode = options.dataMode ?? "canonical";
  // Validate the override even for an empty question list.
  examTimeLimitMinutes(questions.length, options.timeLimitMinutes);
  const manifestOptions: ExamHtmlOptions = {
    seed: options.seed,
    profile: options.profile,
    difficulty: options.difficulty,
    engineVersion: options.engineVersion,
    schemaVersion: options.schemaVersion ?? QUESTION_SCHEMA_VERSION,
    cliVersion: options.cliVersion,
    requestedCategoryCounts: options.requestedCategoryCounts,
    acceptedCategoryCounts: options.acceptedCategoryCounts,
    difficultyDistribution: options.difficultyDistribution,
    ...(options.timeLimitMinutes === undefined
      ? {}
      : { timeLimitMinutes: options.timeLimitMinutes }),
  };
  const effectiveOptions: ExamHtmlOptions = dataMode === "stripped"
    ? { ...manifestOptions, seed: EXAM_SEED_WITHHELD }
    : manifestOptions;
  const numberById = new Map(questions.map((question, index) => [question.id, index + 1]));
  const categoryOrder: readonly PatQuestionType[] = ["aperture", "view-recognition", "angle", "paper-folding", "cube-counting", "form-development"];
  const sections = categoryOrder.map((type) => {
    const categoryQuestions = questions.filter((question) => question.type === type);
    if (categoryQuestions.length === 0) return "";
    if (type === "cube-counting") {
      return cubeSectionPages(categoryQuestions as readonly Extract<AnyPatQuestion, { readonly type: "cube-counting" }>[], numberById);
    }
    return standardSectionPages(type, categoryQuestions, numberById);
  }).join("");
  const embedded: EmbeddedExam = dataMode === "stripped"
    ? {
      format: "manipat-exam-html-v1",
      dataKind: "stripped",
      manifest: effectiveOptions,
      questions: questions.map(strippedQuestion),
    }
    : { format: "manipat-exam-html-v1", dataKind: "canonical", manifest: manifestOptions, questions };
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta content="width=device-width,initial-scale=1" name="viewport"><title>ManipAT Perceptual Ability Practice Test</title>${style}</head><body><main class="exam">${coverPage(questions, effectiveOptions)}${sections}${answerSheet(questions)}</main>${examDataScript(embedded)}</body></html>`;
  return dataMode === "stripped" ? scrubAnswerBearingAttributes(html) : html;
};
