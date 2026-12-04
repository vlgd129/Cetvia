<script setup lang="ts">
import { computed } from 'vue'
import type { WallpaperProperty, WallpaperPropertyValue } from '@/cetvia'
import {
  flushWallpaperProperties, loadWallpaperProperties, propertiesLoading, propertiesResetting,
  propertyError, propertySnapshot, propertyValues, resetWallpaperProperties, setWallpaperProperty,
} from '@/stores/wallpaperProperties'

const values = propertyValues

function visible(definition: WallpaperProperty) {
  if (!definition.condition) return true
  // Workshop conditions are project content. Interpret only known property comparisons.
  const match = /^(!?)\s*([a-z0-9_]+)\.value\s*(?:(===?|!==?)\s*("[^"]*"|'[^']*'|true|false|-?\d+(?:\.\d+)?))?$/i.exec(definition.condition.trim())
  if (!match || !Object.hasOwn(values.value, match[2]!)) return true
  const actual = values.value[match[2]!]
  const [, negate, , operator, literal] = match
  if (!operator || !literal) return negate ? !actual : Boolean(actual)
  if (negate) return true
  let expected: WallpaperPropertyValue
  if (/^["']/.test(literal)) expected = literal.slice(1, -1)
  else if (literal === 'true' || literal === 'false') expected = literal === 'true'
  else expected = Number(literal)
  const equal = operator.length === 3 ? actual === expected : String(actual) === String(expected)
  return operator.startsWith('!') ? !equal : equal
}

const groups = computed(() => {
  type Group = { heading?: WallpaperProperty; controls: WallpaperProperty[] }
  const result: Group[] = []
  let group: Group = { controls: [] }
  result.push(group)
  for (const definition of propertySnapshot.value?.definitions ?? []) {
    if (definition.type === 'group') {
      group = { heading: definition, controls: [] }
      result.push(group)
    } else if (visible(definition)) {
      group.controls.push(definition)
    }
  }
  return result.filter(group => group.controls.length && (!group.heading || visible(group.heading)))
})

const hasChanges = computed(() => propertySnapshot.value?.definitions.some(definition =>
  definition.defaultValue !== undefined && values.value[definition.key] !== definition.defaultValue))

function input(event: Event) { return event.target as HTMLInputElement }

function setNumber(definition: WallpaperProperty, event: Event) {
  const field = input(event)
  if (field.value !== '' && field.validity.valid && Number.isFinite(field.valueAsNumber)) {
    setWallpaperProperty(definition.key, field.valueAsNumber)
  } else if (event.type === 'change') {
    field.value = String(values.value[definition.key] ?? '')
  }
}

function colorHex(value: WallpaperPropertyValue | undefined) {
  if (typeof value !== 'string') return '#000000'
  const channels = value.split(/\s+/).map(Number)
  if (channels.length !== 3 || channels.some(channel => !Number.isFinite(channel))) return '#000000'
  return '#' + channels.map(channel => Math.round(255 * Math.max(0, Math.min(1, channel))).toString(16).padStart(2, '0')).join('')
}

function changeColor(key: string, event: Event) {
  const hex = input(event).value
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return
  const rgb = [1, 3, 5].map(i => Number((Number.parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(6)))
  setWallpaperProperty(key, rgb.join(' '))
}

function changeOption(definition: WallpaperProperty, event: Event) {
  const option = definition.options?.[(event.target as HTMLSelectElement).selectedIndex]
  if (option) setWallpaperProperty(definition.key, option.value)
}
</script>

<template>
  <section class="project-properties" aria-labelledby="wp-properties-title">
    <header class="properties-header">
      <h2 id="wp-properties-title">壁纸参数</h2>
      <button v-if="propertySnapshot?.definitions.length" type="button" class="reset"
        :disabled="!hasChanges || propertiesResetting" @click="resetWallpaperProperties">恢复壁纸默认值</button>
    </header>
    <p v-if="propertiesLoading" class="info" role="status">正在读取壁纸参数…</p>
    <p v-if="propertyError" class="error" role="alert">
      {{ propertyError }}
      <button v-if="!propertySnapshot" class="reset" type="button" @click="loadWallpaperProperties">重新读取</button>
    </p>
    <p v-if="propertySnapshot && !propertySnapshot.definitions.length" class="info">此项目没有可在 Cetvia 中调节的参数。</p>
    <fieldset v-if="groups.length" class="controls" :disabled="propertiesResetting" aria-labelledby="wp-properties-title">
      <component :is="group.heading ? 'details' : 'div'" v-for="group in groups" :key="group.heading?.key ?? ''"
        :open="group.heading ? true : undefined" class="property-group">
        <summary v-if="group.heading">{{ group.heading.label }}</summary>
        <div v-for="property in group.controls" :key="property.key" class="property">
          <p v-if="property.type === 'text'" class="info">{{ property.label }}</p>
          <template v-else-if="property.type === 'slider'">
            <div class="control-line">
              <label :for="'wp-range-' + property.key">{{ property.label }}</label>
              <input type="number" :aria-label="property.label + '数值'" :min="property.min" :max="property.max"
                :step="property.step" :value="values[property.key]" @change="setNumber(property, $event)" />
            </div>
            <input :id="'wp-range-' + property.key" type="range" :min="property.min" :max="property.max"
              :step="property.step" :value="values[property.key]" @input="setNumber(property, $event)" @change="flushWallpaperProperties" />
          </template>
          <label v-else-if="property.type === 'bool'" class="control-line toggle">
            <span>{{ property.label }}</span>
            <input type="checkbox" :checked="values[property.key] === true"
              @change="setWallpaperProperty(property.key, input($event).checked)" />
          </label>
          <label v-else-if="property.type === 'color'" class="control-line">
            <span>{{ property.label }}</span>
            <input type="color" :value="colorHex(values[property.key])" @input="changeColor(property.key, $event)"
              @change="flushWallpaperProperties" />
          </label>
          <label v-else-if="property.type === 'combo'" class="stack">
            <span>{{ property.label }}</span>
            <select :value="property.options?.findIndex(option => option.value === values[property.key])"
              @change="changeOption(property, $event)">
              <option v-for="(option, index) in property.options" :key="index" :value="index">{{ option.label }}</option>
            </select>
          </label>
          <label v-else-if="property.type === 'textinput'" class="stack">
            <span>{{ property.label }}</span>
            <input type="text" :value="values[property.key]"
              @input="!($event as InputEvent).isComposing && setWallpaperProperty(property.key, input($event).value)"
              @compositionend="setWallpaperProperty(property.key, input($event).value)" @change="flushWallpaperProperties" />
          </label>
        </div>
      </component>
    </fieldset>
  </section>
</template>

<style scoped>
.project-properties { font-size: 12.5px; color: var(--wc-ink-2); }
.properties-header, .control-line { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.properties-header h2 { color: var(--wc-ink); font-size: 13px; font-weight: 600; margin: 0; }
.reset { font: inherit; font-size: 11.5px; color: var(--wc-ink); cursor: pointer; background: transparent; border: 1px solid var(--wc-line); border-radius: 6px; padding: 3px 7px; }
.reset:disabled { opacity: .45; cursor: default; }
.controls { border: 0; padding: 0; margin: 0; min-width: 0; }
.property-group { overflow-wrap: anywhere; }
.property-group summary { padding: 8px 0; font-weight: 600; cursor: pointer; }
details.property-group { margin-top: 10px; border-top: 1px solid var(--wc-line); }
.property { padding: 7px 0; }
.info, .error { font-size: 12px; margin: 6px 0 0; }
.error { color: #ffd2ca; }
.stack { display: grid; gap: 4px; }
.toggle { cursor: pointer; }
input, select { accent-color: var(--wc-accent); }
input:focus-visible, select:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid #bad9ff; outline-offset: 2px; }
input[type='number'], input[type='text'], select { min-width: 0; border: 1px solid var(--wc-line); border-radius: 6px; padding: 4px 6px; color: var(--wc-ink); background: rgba(8, 23, 43, .6); font: inherit; }
input[type='text'], select { width: 100%; }
input[type='number'] { width: 78px; flex-shrink: 0; text-align: right; font-variant-numeric: tabular-nums; }
input[type='range'] { display: block; width: 100%; margin: 4px 0 0; cursor: pointer; }
input[type='checkbox'] { width: 17px; height: 17px; cursor: pointer; flex-shrink: 0; }
input[type='color'] { width: 38px; height: 25px; flex-shrink: 0; padding: 1px; border: 1px solid var(--wc-line); border-radius: 4px; background: transparent; cursor: pointer; }
</style>
