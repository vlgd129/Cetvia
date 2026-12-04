/** A delayed read may replace only the draft version that initiated it. */
export function createDraftRead(snapshot: () => string) {
  let requestVersion = 0
  return async function read<T>(request: () => Promise<T>, apply: (value: T) => void) {
    const version = ++requestVersion
    const previous = snapshot()
    const value = await request()
    if (version !== requestVersion || previous !== snapshot()) return false
    apply(value)
    return true
  }
}
