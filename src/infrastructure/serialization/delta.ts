export function deltaEncode(values: readonly number[]): number[] {
  const gaps: number[] = [];
  let previous = 0;

  for (let i = 0; i < values.length; i += 1) {
    const value = values[i]!;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Value at index ${i} must be a non-negative safe integer, got ${value}`);
    }
    if (i > 0 && value <= previous) {
      throw new RangeError(
        `Values must be strictly ascending: ${value} at index ${i} follows ${previous}`,
      );
    }
    gaps.push(value - previous);
    previous = value;
  }

  return gaps;
}

export function deltaDecode(gaps: readonly number[]): number[] {
  const values: number[] = [];
  let total = 0;

  for (let i = 0; i < gaps.length; i += 1) {
    const gap = gaps[i]!;
    if (i === 0) {
      if (!Number.isSafeInteger(gap) || gap < 0) {
        throw new RangeError(`Gap at index 0 must be a non-negative safe integer, got ${gap}`);
      }
    } else if (!Number.isSafeInteger(gap) || gap < 1) {
      throw new RangeError(`Gap at index ${i} must be a positive safe integer, got ${gap}`);
    }

    total += gap;
    if (total > Number.MAX_SAFE_INTEGER) {
      throw new RangeError(`Decoded value at index ${i} exceeds Number.MAX_SAFE_INTEGER`);
    }
    values.push(total);
  }

  return values;
}
