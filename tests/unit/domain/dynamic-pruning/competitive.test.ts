import { describe, expect, test } from 'vitest';

import {
  COMPETITIVE_SLACK,
  isCompetitive,
} from '../../../../src/domain/dynamic-pruning/public-api.js';

const oneUlpBelow = (value: number): number => {
  const buffer = new Float64Array([value]);
  new BigUint64Array(buffer.buffer)[0]! -= 1n;
  return buffer[0]!;
};

describe('Domain Dynamic Pruning competitive check', () => {
  test('should use a relative slack of 1e-9', () => {
    expect(COMPETITIVE_SLACK).toBe(1e-9);
  });

  describe(isCompetitive.name, () => {
    test.each([
      { name: 'a bound equal to the threshold', bound: 2.5, threshold: 2.5, expected: true },
      { name: 'a bound one ulp below the threshold', bound: oneUlpBelow(2.5), threshold: 2.5, expected: true },
      { name: 'a bound 1e-10 below in relative terms', bound: 2.5 * (1 - 1e-10), threshold: 2.5, expected: true },
      { name: 'a bound 1e-8 below in relative terms', bound: 2.5 * (1 - 1e-8), threshold: 2.5, expected: false },
      { name: 'a bound far below the threshold', bound: 1, threshold: 2.5, expected: false },
      { name: 'a bound above the threshold', bound: 3, threshold: 2.5, expected: true },
      { name: 'a zero bound against a threshold of -Infinity', bound: 0, threshold: Number.NEGATIVE_INFINITY, expected: true },
      { name: 'a zero bound against a zero threshold', bound: 0, threshold: 0, expected: true },
      { name: 'any bound against a threshold of Infinity', bound: 1e300, threshold: Number.POSITIVE_INFINITY, expected: false },
    ])('should return $expected for $name', ({ bound, threshold, expected }) => {
      expect(isCompetitive(bound, threshold)).toBe(expected);
    });

    test('should scale the slack with the bound, not add it', () => {
      expect(isCompetitive(1000 - 1e-7, 1000)).toBe(true);
      expect(isCompetitive(1000 - 1e-5, 1000)).toBe(false);
      expect(isCompetitive(0.001 - 1e-13, 0.001)).toBe(true);
      expect(isCompetitive(0.001 - 1e-11, 0.001)).toBe(false);
    });
  });
});
