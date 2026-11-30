// structuredClone exists in every runtime this package targets (Node 17+, browsers, workers), but
// TypeScript declares it only in the DOM and Node libs, which this package deliberately does not load.
const runtime = globalThis as unknown as { structuredClone<T>(value: T): T }

/** Deep copy of plain data. */
export function clone<T>(value: T): T {
  return runtime.structuredClone(value)
}
