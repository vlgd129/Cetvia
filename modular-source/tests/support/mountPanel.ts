import { createRenderer, nextTick, ssrContextKey, type Component } from 'vue'

interface HostNode { parent: HostNode | null; children: HostNode[]; text: string }
const node = (): HostNode => ({ parent: null, children: [], text: '' })
const renderer = createRenderer<HostNode, HostNode>({
  createElement: node, createText: node, createComment: node,
  parentNode: element => element.parent,
  nextSibling: element => element.parent?.children[element.parent.children.indexOf(element) + 1] ?? null,
  insert(element, parent, before) {
    if (element.parent) element.parent.children.splice(element.parent.children.indexOf(element), 1)
    element.parent = parent
    const index = before ? parent.children.indexOf(before) : -1
    if (index < 0) parent.children.push(element)
    else parent.children.splice(index, 0, element)
  },
  remove(element) {
    if (element.parent) element.parent.children.splice(element.parent.children.indexOf(element), 1)
    element.parent = null
  },
  setText(element, text) { element.text = text },
  setElementText(element, text) { element.text = text; element.children = [] },
  patchProp() {},
})
const mounted: Array<ReturnType<typeof renderer.createApp>> = []
export function unmountPanels() {
  for (const app of mounted.splice(0)) app.unmount()
}
export async function mountPanel(component: Component, props?: Record<string, unknown>) {
  const app = renderer.createApp({ ...component as object, render: () => null }, props)
  app.provide(ssrContextKey, { modules: new Set() })
  mounted.push(app)
  app.mount(node())
  await nextTick()
  await new Promise<void>(resolve => queueMicrotask(resolve))
  // These tests operate the real compiled SFC setup rather than duplicating its load function.
  return app._instance!.setupState as Record<string, any>
}
