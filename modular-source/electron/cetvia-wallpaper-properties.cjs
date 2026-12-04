const controlTypes = new Set(['bool', 'color', 'slider', 'combo', 'textinput', 'group', 'text'])
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const safeKey = key => key.length > 0 && key.length <= 4096 && !/[\x00-\x1f\x7f]/.test(key) &&
  !['__proto__', 'constructor', 'prototype'].includes(key)

function plainLabel(label) {
  return label.replace(/<br\b[^>]*>/gi, ' ').replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').trim()
}

function propertyDefinitions(project) {
  const general = project?.general
  if (!isRecord(general?.properties)) return []
  const languages = general.localization ?? {}
  function label(raw, fallback) {
    if (typeof raw !== 'string') return fallback
    const translated = ['zh-chs', 'zh-cn', 'en-us'].map(locale => languages[locale]?.[raw])
      .find(value => typeof value === 'string')
    return plainLabel(translated ?? (raw === 'ui_browse_properties_scheme_color' ? '配色方案' : raw)) || fallback
  }
  const definitions = []
  for (const [key, item] of Object.entries(general.properties)) {
    if (!safeKey(key) || !isRecord(item) || !controlTypes.has(item.type)) continue
    const def = {key, type:item.type, label:label(item.text, key)}
    if (typeof item.condition === 'string' && item.condition.trim()) def.condition = item.condition.trim()
    if (item.type === 'slider') {
      def.min = Number.isFinite(item.min) ? item.min : 0
      def.max = Number.isFinite(item.max) ? item.max : 100
      if (def.max <= def.min) continue
      const precision = Number.isInteger(item.precision) ? Math.max(0, Math.min(8, item.precision)) : 2
      def.step = Number.isFinite(item.step) && item.step > 0 ? item.step : item.fraction ? 10 ** -Math.max(0, precision - 1) : 1
    }
    if (item.type === 'combo') {
      if (!Array.isArray(item.options)) continue
      def.options = item.options.filter(option => isRecord(option) &&
        (typeof option.value === 'string' || Number.isFinite(option.value)))
        .map(option => ({value:option.value, label:label(option.label, String(option.value))}))
      if (!def.options.length) continue
    }
    if (item.type !== 'group' && item.type !== 'text') {
      try { def.defaultValue = normalizeValue(def, item.value) } catch { continue }
      // Authors can supply more decimal places than the editing step permits.
      if (item.type === 'slider') def.defaultValue = item.value
    }
    definitions.push({def, order:Number.isFinite(item.order) ? item.order : Number.isFinite(item.index) ? item.index : 0})
  }
  return definitions.sort((a, b) => a.order - b.order).map(item => item.def)
}

function normalizeValue(def, value) {
  if (def.type === 'slider' && Number.isFinite(value) && value >= def.min && value <= def.max) {
    const aligned = def.min + Math.round((value - def.min) / def.step) * def.step
    return Math.max(def.min, Math.min(def.max, Number(aligned.toPrecision(14))))
  }
  if (def.type === 'bool' && typeof value === 'boolean') return value
  if (def.type === 'combo' && def.options.some(option => option.value === value)) return value
  if (def.type === 'textinput' && typeof value === 'string' && value.length <= 4096 && !value.includes('\0')) return value
  if (def.type === 'color' && typeof value === 'string') {
    const rgb = value.trim().split(/\s+/)
    if (rgb.length === 3 && rgb.every(part => /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(part) &&
      Number.isFinite(Number(part)) && Number(part) >= 0 && Number(part) <= 1)) return rgb.map(Number).join(' ')
  }
  throw Error('壁纸参数「' + def.label + '」的值无效。')
}

function propertyValues(definitions, saved) {
  const values = {}
  for (const def of definitions) {
    if (!Object.hasOwn(def, 'defaultValue')) continue
    values[def.key] = def.defaultValue
    if (isRecord(saved) && Object.hasOwn(saved, def.key)) {
      // Workshop updates may remove options or tighten a slider's bounds.
      try { values[def.key] = normalizeValue(def, saved[def.key]) } catch {}
    }
  }
  return values
}

function mergePropertyPatch(definitions, current, patch) {
  if (patch === null) return propertyValues(definitions)
  if (!isRecord(patch)) throw Error('壁纸参数格式无效。')
  const allowed = new Map(definitions.filter(def => Object.hasOwn(def, 'defaultValue')).map(def => [def.key, def]))
  const next = {...current}
  for (const [key, value] of Object.entries(patch)) {
    const def = allowed.get(key)
    if (!def) throw Error('此壁纸未提供该参数。')
    next[key] = normalizeValue(def, value)
  }
  return next
}

module.exports = { propertyDefinitions, propertyValues, mergePropertyPatch }
