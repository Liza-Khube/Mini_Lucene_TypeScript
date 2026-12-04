export const COMPETITIVE_SLACK = 1e-9;

export function isCompetitive(bound: number, threshold: number): boolean {
  return bound * (1 + COMPETITIVE_SLACK) >= threshold;
}
