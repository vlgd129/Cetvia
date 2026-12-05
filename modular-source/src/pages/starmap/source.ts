export interface StarmapSource {
  source: 'bridge' | 'local'
  url: string
}

export async function resolveStarmapSource({ bridgeAvailable, localOnly, bridgeOnly, bridgeUrl, localUrl }: {
  bridgeAvailable: boolean
  localOnly: boolean
  bridgeOnly?: boolean
  bridgeUrl: () => Promise<string>
  localUrl: () => Promise<string>
}): Promise<StarmapSource> {
  if (bridgeOnly) {
    if (!bridgeAvailable) throw Error('请先连接伙伴的本机桥接，再打开这颗星辰。')
    return { source: 'bridge', url: await bridgeUrl() }
  }
  if (bridgeAvailable && !localOnly) {
    try { return { source: 'bridge', url: await bridgeUrl() } }
    catch { /* The installed chart remains available without the bridge. */ }
  }
  return { source: 'local', url: await localUrl() }
}
