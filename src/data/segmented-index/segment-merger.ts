import { Segment } from './segment.js';
import {
  toLocalDocId,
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

  for (
    let term = smallestCurrentTerm(entries, cursors);
    term !== undefined;
    term = smallestCurrentTerm(entries, cursors)
  ) {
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
