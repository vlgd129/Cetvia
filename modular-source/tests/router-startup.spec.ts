import { describe, expect, it } from 'vitest'
import { shouldPromptExistingBridgeLogin } from '../src/router/startup'

describe('default desktop launch routing', () => {
  it('keeps bundled-DSH and blank instances on the local chat route', () => {
    expect(shouldPromptExistingBridgeLogin(true, false, '当前不是本机桥接模式。')).toBe(false)
  })

  it('offers manual login after existing-bridge auto-connect fails', () => {
    expect(shouldPromptExistingBridgeLogin(true, false, '找不到桥接令牌文件；可手动填写访问令牌。')).toBe(true)
  })

  it('does not redirect browsers or sessions that are already connected', () => {
    expect(shouldPromptExistingBridgeLogin(false, false, '无法读取本机连接设置。')).toBe(false)
    expect(shouldPromptExistingBridgeLogin(true, true, '')).toBe(false)
  })
})
