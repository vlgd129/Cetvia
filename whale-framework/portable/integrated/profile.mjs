export const presetId = 'whale-local-text';
export const presetName = 'Cetvia 本机聊天';
const guard = new URL('./tool-guard.mjs', import.meta.url).href;
export const presetDocument = `- id: whale-local-tool-guard\n  name: ${guard}`;

export function profilePatch() {
  return `- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
- id: agent-preset-registry
  config:
    default: ${presetId}
- id: preset-standard
  disabled: true
- id: preset-ptc
  disabled: true
- id: preset-minimal
  disabled: true
- id: preset-cordis
  disabled: true
- id: ui-plugin-manager
  disabled: true
- id: plugin-manager
  disabled: true
- id: hmr
  disabled: true
- id: session-log-deepseek
  disabled: true
- id: agent-instructions
  disabled: true
- id: skill-filesystem
  disabled: true
- insert:
    - id: cetvia-text-preset
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: ${presetId}
        name: ${presetName}
        plugins:
          - id: whale-local-tool-guard
            name: ${JSON.stringify(guard)}
`;
}
