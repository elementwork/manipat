import { fingerprint64 } from "@manipat/core";
import type { AnyPatQuestion } from "./types.js";

export * from "./semantic-dedup.js";

/**
 * Legacy exact-content fingerprint: template id + generator-internal
 * fingerprint. It only catches byte-identical content (a 0.001 parameter
 * change, a uniform scale, a rotated/mirrored presentation, or the same
 * solid with a different net layout all hash differently), so duplicate
 * detection should use `QuestionDuplicateDetector` / `questionSemanticKey`
 * from semantic-dedup.ts. Kept for compatibility with stored data and
 * existing uniqueness checks.
 */
export const questionContentFingerprint = (question: AnyPatQuestion): string => {
  const semanticKey = (() => {
    switch (question.type) {
      case "aperture": return `${question.templateId}:${question.fingerprints.silhouette ?? question.id}`;
      case "view-recognition": return `${question.templateId}:${question.fingerprints.view ?? question.id}`;
      case "angle": return question.fingerprints.items ?? question.id;
      case "paper-folding": return question.fingerprints.question ?? question.id;
      case "cube-counting": return `${question.fingerprints.figure ?? question.id}:${question.prompt.targetPaintedFaces}`;
      case "form-development": return `${question.fingerprints.net ?? question.id}:${question.fingerprints.target ?? ""}`;
      default: return question satisfies never;
    }
  })();
  return fingerprint64(`${question.type}:${semanticKey}`);
};
