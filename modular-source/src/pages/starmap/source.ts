export interface StarmapSource {
  source: 'bridge' | 'local'
  url: string
}

export async function resolveStarmapSource({ bridgeAvailable, localOnly, bridgeUrl, localUrl }: {
  bridgeAvailable: boolean
  localOnly: boolean
  bridgeUrl: () => Promise<string>
  localUrl: () => Promise<string>
}): Promise<StarmapSource> {
  if (bridgeAvailable && !localOnly) {
    try { return { source: 'bridge', url: await bridgeUrl() } }
    catch { /* The installed chart remains available without the bridge. */ }
  }
  return { source: 'local', url: await localUrl() }
}
