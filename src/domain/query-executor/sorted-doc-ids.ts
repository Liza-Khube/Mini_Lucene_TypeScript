import type { DocId } from '../../data/inverted-index/public-api.js';
import { invariantChecksEnabled } from '../../shared/invariants.js';

declare const sortedTag: unique symbol;
export type SortedDocIds = readonly DocId[] & { readonly [sortedTag]: true };

export function asSortedDocIds(ids: readonly DocId[]): SortedDocIds {
  if (invariantChecksEnabled()) {
    for (let i = 1; i < ids.length; i += 1) {
      if (ids[i]! <= ids[i - 1]!) {
        throw new Error(
          `Internal error: DocId list is not strictly increasing at index ${i} (${ids[i - 1]} >= ${ids[i]})`,
        );
      }
    }
  }
  return ids as SortedDocIds;
}
