export function levenshteinDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);

  for (let i = 1; i <= a.length; i += 1) {
    let prevDiagonal = i - 1;
    row[0] = i;
    const charA = a.charCodeAt(i - 1);

    for (let j = 1; j <= b.length; j += 1) {
      const savedDiagonal = row[j]!;
      const substitutionCost = charA === b.charCodeAt(j - 1) ? 0 : 1;
      row[j] = Math.min(savedDiagonal + 1, row[j - 1]! + 1, prevDiagonal + substitutionCost);
      prevDiagonal = savedDiagonal;
    }
  }

  return row[b.length]!;
}
