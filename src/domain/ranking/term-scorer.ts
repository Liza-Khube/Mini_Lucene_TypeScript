import { computeIdf, computeLengthNorm, computeTermScore } from './bm25.js';
import type { ITermStatistics, ITermWeight } from './types.js';

export function collectTermWeights(
  index: ITermStatistics,
  queryTerms: readonly string[],
): ITermWeight[] {
  const uniqueTerms = [...new Set(queryTerms)].sort();
  const termWeights: ITermWeight[] = [];

  for (const term of uniqueTerms) {
    const df = index.getDocumentFrequency(term);
    if (df === 0) {
      continue;
    }
    termWeights.push({
      term,
      idf: computeIdf(index.documentCount, df),
    });
  }

  return termWeights;
}

export class TermScorer {
  readonly termWeights: readonly ITermWeight[];
  private readonly avgDocLength: number;

  constructor(
    index: ITermStatistics,
    queryTerms: readonly string[],
    private readonly k1: number,
    private readonly b: number,
  ) {
    this.termWeights = collectTermWeights(index, queryTerms);
    this.avgDocLength = index.averageDocumentLength;
  }

  lengthNorm(documentLength: number): number {
    return computeLengthNorm(documentLength, this.avgDocLength, this.b);
  }

  termScore(termIndex: number, termFrequency: number, lengthNorm: number): number {
    return computeTermScore(termFrequency, lengthNorm, this.termWeights[termIndex]!.idf, this.k1);
  }

  documentScore(termFrequencies: ArrayLike<number>, lengthNorm: number): number {
    let totalScore = 0;
    for (let i = 0; i < this.termWeights.length; i += 1) {
      totalScore += this.termScore(i, termFrequencies[i]!, lengthNorm);
    }
    return totalScore;
  }
}
