export function levenshteinDistance(
  a: string,
  b: string,
  maxDistance: number = Number.POSITIVE_INFINITY,
): number {
  const limit = maxDistance + 1;
  if (Math.abs(a.length - b.length) > maxDistance) {
    return limit;
  }

  const row = Array.from({ length: b.length + 1 }, (_, j) => j);

  for (let i = 1; i <= a.length; i += 1) {
    const from = Math.max(1, i - maxDistance);
    const to = Math.min(b.length, i + maxDistance);
    let prevDiagonal = row[from - 1]!;
    row[from - 1] = i;
    const charA = a.charCodeAt(i - 1);

    for (let j = from; j <= to; j += 1) {
      const savedDiagonal = row[j]!;
      const substitutionCost = charA === b.charCodeAt(j - 1) ? 0 : 1;
      row[j] = Math.min(savedDiagonal + 1, row[j - 1]! + 1, prevDiagonal + substitutionCost);
      prevDiagonal = savedDiagonal;
    }
  }

  return Math.min(row[b.length]!, limit);
}
