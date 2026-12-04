import { reactive } from 'vue'

export interface ToastItem {
  id: number
  text: string
  kind: 'info' | 'error'
}

/** 模块级单例队列：AppToast.vue 渲染它 */
export const toasts = reactive<ToastItem[]>([])

let nextId = 1

/** 弹一条 toast，默认 2.4s 后自动消失（旧面板是 2.2s，这里略放宽） */
export function showToast(text: string, kind: 'info' | 'error' = 'info'): void {
  const id = nextId++
  toasts.push({ id, text, kind })
  if (typeof window !== 'undefined') {
    window.setTimeout(() => {
      const i = toasts.findIndex((t) => t.id === id)
      if (i >= 0) toasts.splice(i, 1)
    }, 2400)
  }
}

/** 组合式用法：setup 里 const { toasts, show } = useToast() */
export function useToast() {
  return { toasts, show: showToast }
}
