import { Segment } from './segment.js';
import {
  toLocalDocId,
  type IMergeRange,
  type ISegmentDocument,
  type ISegmentEntry,
  type ISegmentPosting,
} from './types.js';

function collectLiveDocuments(entries: readonly ISegmentEntry[]): {
  readonly documents: ISegmentDocument[];
  readonly bases: number[];
} {
  const documents: ISegmentDocument[] = [];
  const bases: number[] = [];

  for (const { segment, liveDocs } of entries) {
    bases.push(documents.length);
    for (const document of segment.documents()) {
      if (liveDocs.isLive(document.localDocId)) {
        documents.push({
          localDocId: toLocalDocId(documents.length),
          source: document.source,
          length: document.length,
        });
      }
    }
  }

  return { documents, bases };
}

function smallestCurrentTerm(entries: readonly ISegmentEntry[], cursors: readonly number[]): string | undefined {
  let smallest: string | undefined;
  for (let i = 0; i < entries.length; i += 1) {
    const term = entries[i]!.segment.terms()[cursors[i]!];
    if (term !== undefined && (smallest === undefined || term < smallest)) {
      smallest = term;
    }
  }
  return smallest;
}

function appendLivePostings(
  merged: ISegmentPosting[],
  { segment, liveDocs }: ISegmentEntry,
  term: string,
  base: number,
): void {
  for (const posting of segment.getPostings(term)) {
    const ordinal = liveDocs.liveOrdinal(posting.localDocId);
    if (ordinal !== undefined) {
      merged.push({ localDocId: toLocalDocId(base + ordinal), positions: posting.positions });
    }
  }
}

export function mergeSegments(entries: readonly ISegmentEntry[]): Segment {
  const { documents, bases } = collectLiveDocuments(entries);
  const cursors = entries.map(() => 0);
  const postings = new Map<string, ISegmentPosting[]>();
  // Stryker disable all: unreachable internal invariant, every round advances at least one cursor
  const maxRounds = entries.reduce((sum, { segment }) => sum + segment.terms().length, 0);
  let rounds = 0;
  // Stryker restore all

  for (
    let term = smallestCurrentTerm(entries, cursors);
    term !== undefined;
    term = smallestCurrentTerm(entries, cursors)
  ) {
    // Stryker disable all: unreachable internal invariant, every round advances at least one cursor
    rounds += 1;
    if (rounds > maxRounds) {
      throw new Error(`Internal error: segment merge exceeded the round limit of ${maxRounds}`);
    }
    // Stryker restore all

    const merged: ISegmentPosting[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      if (entries[i]!.segment.terms()[cursors[i]!] === term) {
        cursors[i] = cursors[i]! + 1;
        appendLivePostings(merged, entries[i]!, term, bases[i]!);
      }
    }

    if (merged.length > 0) {
      postings.set(term, merged);
    }
  }

  return new Segment(documents, postings);
}

export function mergeUntilStable(
  entries: readonly ISegmentEntry[],
  nextMerge: (entries: readonly ISegmentEntry[]) => IMergeRange | null,
  mergeRange: (entries: readonly ISegmentEntry[], range: IMergeRange) => readonly ISegmentEntry[],
): readonly ISegmentEntry[] {
  const maxSteps = entries.reduce((sum, { liveDocs }) => sum + 1 + liveDocs.deletedCount, 0);
  let steps = 0;
  let next = entries;

  for (let range = nextMerge(next); range !== null; range = nextMerge(next)) {
    steps += 1;
    if (steps > maxSteps) {
      throw new Error(`Internal error: segment merges exceeded the step limit of ${maxSteps}`);
    }
    next = mergeRange(next, range);
  }

  return next;
}
