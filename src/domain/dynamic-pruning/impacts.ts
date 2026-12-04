import type { IImpact, IImpactBlock, IImpactPosting, ITermImpacts } from './types.js';

function compareImpacts(a: IImpact, b: IImpact): number {
  if (a.termFrequency !== b.termFrequency) {
    return b.termFrequency - a.termFrequency;
  }
  return a.documentLength - b.documentLength;
}

export function selectCompetitiveImpacts(impacts: readonly IImpact[]): IImpact[] {
  const sorted = [...impacts].sort(compareImpacts);
  const competitive: IImpact[] = [];
  let shortestKeptLength = Number.POSITIVE_INFINITY;

  for (const impact of sorted) {
    if (impact.documentLength < shortestKeptLength) {
      competitive.push({
        termFrequency: impact.termFrequency,
        documentLength: impact.documentLength,
      });
      shortestKeptLength = impact.documentLength;
    }
  }

  return competitive;
}

export function buildTermImpacts(
  postings: readonly IImpactPosting[],
  blockSize: number,
): ITermImpacts {
  const blocks: IImpactBlock[] = [];
  const blockImpacts: IImpact[] = [];

  for (let start = 0; start < postings.length; start += blockSize) {
    const blockPostings = postings.slice(start, start + blockSize);
    const impacts = selectCompetitiveImpacts(blockPostings);
    blocks.push({ lastDocId: blockPostings[blockPostings.length - 1]!.docId, impacts });
    blockImpacts.push(...impacts);
  }

  return {
    docIds: postings.map((posting) => posting.docId),
    termFrequencies: postings.map((posting) => posting.termFrequency),
    blockSize,
    blocks,
    impacts: selectCompetitiveImpacts(blockImpacts),
  };
}

export function maxImpactScore(
  impacts: readonly IImpact[],
  scoreOf: (termFrequency: number, documentLength: number) => number,
): number {
  let bound = 0;
  for (const { termFrequency, documentLength } of impacts) {
    bound = Math.max(bound, scoreOf(termFrequency, documentLength));
  }
  return bound;
}
