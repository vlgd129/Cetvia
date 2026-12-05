<script setup lang="ts">
import { nextTick, ref } from 'vue'

defineEmits<{ connect: []; advanced: [] }>()
const screen = ref<'welcome' | 'chat' | 'map'>('welcome')
const saved = ref(false)
const opened = ref(false)
const savedButton = ref<HTMLButtonElement>()
const mapStar = ref<HTMLButtonElement>()
const readout = ref<HTMLHeadingElement>()
const previewButton = ref<HTMLButtonElement>()
const question = '第一次看到银河的时候，我该记住什么？'
const reply = '记住你当时抬头的那一刻。下次再看到同一片星空，我们可以从这里接着聊。'
const title = '第一次看到银河'

async function show(value: typeof screen.value) {
  screen.value = value
  await nextTick()
  if (value === 'chat') savedButton.value?.focus()
  else if (value === 'map') mapStar.value?.focus()
  else previewButton.value?.focus()
}
async function openStar() {
  opened.value = true
  await nextTick()
  readout.value?.focus()
}
</script>

<template>
  <section class="first-star" aria-labelledby="first-star-heading">
    <template v-if="screen === 'welcome'">
      <div class="welcome-sky">
        <h1 id="first-star-heading">欢迎来到 Cetvia</h1>
        <p>把想留住的对话存为星辰，随时回来读当时的原话。</p>
        <div class="actions">
          <button ref="previewButton" class="primary" @click="show('chat')">体验示例星图</button>
          <button @click="$emit('connect')">连接自己的模型</button>
        </div>
      </div>
      <button class="text-button" @click="$emit('advanced')">使用已有桥接或内置 DSH</button>
    </template>
    <template v-else>
      <header class="demo-header">
        <button class="text-button" @click="show('welcome')">← 返回</button>
        <span>离线示例 · 仅本次预览</span>
      </header>
      <div v-if="screen === 'chat'" class="demo-conversation">
        <h1 id="first-star-heading">从一句话开始</h1>
        <div class="message mine"><small>我</small><p>{{ question }}</p></div>
        <div class="message"><small>伙伴</small><p>{{ reply }}</p>
          <button ref="savedButton" class="save-star" :aria-pressed="saved" @click="saved = !saved">
            <span aria-hidden="true">{{ saved ? '★' : '☆' }}</span>{{ saved ? '已存为星辰' : '存为星辰' }}
          </button>
        </div>
        <button v-if="saved" class="primary" @click="opened = false; show('map')">在示例星图中查看</button>
      </div>
      <div v-else class="demo-chart">
        <h1 id="first-star-heading">示例星图</h1>
        <button ref="mapStar" class="map-star" aria-controls="example-original" :aria-expanded="opened" @click="openStar">
          <span class="star-light" aria-hidden="true"></span>{{ title }}
        </button>
        <div v-if="opened" id="example-original" class="original">
          <h2 ref="readout" tabindex="-1">当时的对话</h2>
          <small>我</small><p>{{ question }}</p>
          <small>伙伴</small><p>{{ reply }}</p>
        </div>
        <p v-else class="chart-tip">点亮起的星辰，查看刚才的对话。</p>
      </div>
      <footer>
        <button v-if="screen === 'map'" class="text-button" @click="show('chat')">返回示例对话</button>
        <button :class="opened && screen === 'map' ? 'primary' : 'text-button'" @click="$emit('connect')">连接自己的模型</button>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.first-star { width: min(45rem, 100%); box-sizing: border-box; margin: clamp(1rem, 7vh, 5rem) auto; padding: 1rem; color: var(--wc-ink, #edf6ff); }
.welcome-sky, .demo-chart { overflow: hidden; background: linear-gradient(90deg, #0b182ae8, #07162961 75%), url('../../../cetviabridge/starmap/deep-sky.webp') center / cover, #101d2f; color: #f1f5ff; border: 1px solid #87a7be55; border-radius: 22px; }
.welcome-sky { padding: clamp(2rem, 7vw, 4.5rem) clamp(1.3rem, 5vw, 3rem); }
h1 { margin: 0; font: 600 clamp(1.65rem, 4vw, 2.45rem)/1.22 var(--wc-font-ui, sans-serif); }
.welcome-sky p { max-width: 24rem; margin: 1.15rem 0 2rem; line-height: 1.8; color: #d3e2ef; }
.actions, footer, .demo-header { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; }
button { cursor: pointer; color: inherit; background: #192e42; border: 1px solid #829db480; border-radius: .7rem; font: inherit; padding: .65rem .95rem; }
button:hover { border-color: #b7d5da; }
button:focus-visible { outline: 2px solid #a9ddce; outline-offset: 3px; }
button.primary { color: #102e33; background: #b6e4da; border-color: transparent; font-weight: 650; }
.text-button { padding: .6rem .25rem; border-color: transparent; background: transparent; }
.first-star > .text-button { margin-top: .5rem; }
.demo-header { justify-content: space-between; margin-bottom: .65rem; }
.demo-header span, small { color: var(--wc-muted, #bed0d9); font-size: .82rem; }
.demo-conversation { display: grid; gap: 1.15rem; padding: clamp(1rem, 4vw, 2rem); background: var(--wc-panel-solid, #102634); border: 1px solid var(--wc-line); border-radius: 20px; }
.demo-conversation > .primary { justify-self: start; }
.message { max-width: min(31rem, 88%); padding: .85rem 1rem; border-radius: 14px; background: #829db41a; }
.mine { justify-self: end; background: #6ea49828; }
.message p, .original p { margin: .25rem 0; line-height: 1.65; }
.save-star { display: inline-flex; gap: .45rem; align-items: center; margin-top: .6rem; padding: .32rem .62rem; font-size: .85rem; }
.save-star span { color: #f0da9a; font-size: 1.12rem; }
.demo-chart { position: relative; display: grid; align-content: end; padding: 1.35rem; min-height: 22rem; background-image: linear-gradient(0deg,#060e1bd6,transparent 60%), url('../../../cetviabridge/starmap/deep-sky.webp'); }
.demo-chart h1 { position: absolute; top: 1.3rem; left: 1.35rem; font-size: 1.5rem; }
.map-star { position: relative; display: grid; justify-items: center; justify-self: start; margin: 4.6rem 0 2.2rem 32%; gap: .65rem; padding: .6rem .8rem; background: transparent; border-color: transparent; color: #fff3cb; text-shadow: 0 1px 5px #000; }
.star-light { width: .65rem; height: .65rem; border-radius: 50%; background: #fffced; box-shadow: 0 0 5px 2px #fff4c4, 0 0 18px 6px #f4c7788c, 0 0 36px 12px #ccb06e40; }
.chart-tip { font-size: .875rem; margin: 0; color: #d3e2ef; }
.original { padding: 1rem 1.1rem; border-radius: 12px; background: #0c1928ee; border: 1px solid #829db466; }
.original h2 { font-size: 1rem; margin: 0 0 .7rem; }
.original small { color: #a9c5d6; }
footer { justify-content: flex-end; margin-top: .65rem; }
</style>
