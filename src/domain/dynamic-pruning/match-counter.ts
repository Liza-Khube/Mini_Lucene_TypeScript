const BITS_PER_WORD = 32;

export function countMatchingDocuments(
  postingLists: readonly (readonly number[])[],
  documentCount: number,
): number {
  if (postingLists.length === 1) {
    return postingLists[0]!.length;
  }

  const words = new Uint32Array(Math.ceil(documentCount / BITS_PER_WORD));
  let matchCount = 0;

  for (const docIds of postingLists) {
    for (const docId of docIds) {
      const wordIndex = docId >>> 5;
      const bit = 1 << (docId & 31);
      if ((words[wordIndex]! & bit) === 0) {
        words[wordIndex] = words[wordIndex]! | bit;
        matchCount += 1;
      }
    }
  }

  return matchCount;
}
