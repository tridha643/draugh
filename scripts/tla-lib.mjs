/** Pure batching helper for parallel TLA+ model checking. */

/** Splits files into solo heavy items plus fixed-size batches for the remaining small items. */
export function buildBatches(files, workers, chunkSize = 4) {
  const soloCount = Math.min(files.length, Math.max(workers * 2, 8));
  const rest = files.slice(soloCount);
  const grouped = Array.from({ length: Math.ceil(rest.length / chunkSize) }, (_, index) =>
    rest.slice(index * chunkSize, (index + 1) * chunkSize),
  );
  return [...files.slice(0, soloCount).map((file) => [file]), ...grouped];
}
