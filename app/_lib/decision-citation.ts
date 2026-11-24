import type { DecisionSource } from "./types";

type CitationFields = Pick<DecisionSource, "court" | "chamber" | "esasNo" | "kararNo" | "date">;

export function citationParts(decision: CitationFields) {
  const heading = [decision.court, decision.chamber].filter(Boolean).join(" · ") || "Karar";
  const numbers = [
    decision.esasNo && `${decision.esasNo} E.`,
    decision.kararNo && `${decision.kararNo} K.`,
    decision.date,
  ].filter(Boolean).join(" · ");
  return { heading, numbers };
}
