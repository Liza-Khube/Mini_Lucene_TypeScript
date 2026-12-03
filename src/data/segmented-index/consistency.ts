import { assertIndexConsistent, type IConsistencyView } from '../inverted-index/public-api.js';
import type { ISegmentEntry } from './types.js';

export interface ISegmentedIndexView {
  readonly segments: readonly ISegmentEntry[];
  readonly reader: IConsistencyView;
}

function fail(detail: string): never {
  throw new Error(`Segmented index inconsistency: ${detail}`);
}

function assertSegmentConsistent({ segment, liveDocs }: ISegmentEntry, i: number): void {
  if (segment.size === 0) {
    fail(`segment ${i} is empty`);
  }
  if (liveDocs.size !== segment.size) {
    fail(`segment ${i} has live documents for ${liveDocs.size} documents, but holds ${segment.size}`);
  }
  if (liveDocs.liveCount === 0) {
    fail(`segment ${i} has no live documents`);
  }

  let totalLength = 0;
  segment.documents().forEach((document, d) => {
    if (document.localDocId !== d) {
      fail(`document ${d} of segment ${i} has local id ${document.localDocId}`);
    }
    totalLength += document.length;
  });

  let totalTf = 0;
  for (const term of segment.terms()) {
    const postings = segment.getPostings(term);
    if (postings.length === 0) {
      fail(`term "${term}" in segment ${i} has no postings`);
    }

    let previousId = -1;
    for (const { localDocId, positions } of postings) {
      if (localDocId <= previousId || localDocId >= segment.size) {
        fail(`invalid or out-of-order local id ${localDocId} for term "${term}" in segment ${i}`);
      }
      previousId = localDocId;

      let previousPosition = 0;
      for (const position of positions) {
        if (!Number.isInteger(position) || position <= previousPosition) {
          fail(`invalid position ${position} of term "${term}" in document ${localDocId} of segment ${i}`);
        }
        previousPosition = position;
      }
      totalTf += positions.length;
    }
  }

  if (totalTf !== totalLength) {
    fail(`segment ${i}: total term frequency (${totalTf}) does not equal total document length (${totalLength})`);
  }
}

export function assertSegmentedIndexConsistent(view: ISegmentedIndexView): void {
  const liveSources = new Set<string>();
  let liveCount = 0;

  view.segments.forEach((entry, i) => {
    assertSegmentConsistent(entry, i);
    liveCount += entry.liveDocs.liveCount;

    for (const document of entry.segment.documents()) {
      if (!entry.liveDocs.isLive(document.localDocId)) {
        continue;
      }
      if (liveSources.has(document.source)) {
        fail(`live source "${document.source}" occurs more than once`);
      }
      liveSources.add(document.source);
    }
  });

  if (view.reader.documentCount !== liveCount) {
    fail(`reader has ${view.reader.documentCount} documents, but the segments have ${liveCount} live documents`);
  }

  assertIndexConsistent(view.reader);
}
