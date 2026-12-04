const NOT_EXISTING_BRIDGE_REASON = '当前不是本机桥接模式。'

export function shouldPromptExistingBridgeLogin(nativeAvailable: boolean, loggedIn: boolean, reason: string): boolean {
  return nativeAvailable && !loggedIn && reason !== NOT_EXISTING_BRIDGE_REASON
}
