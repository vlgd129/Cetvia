/**
 * comfy-image.js — 本地出图（ComfyUI，127.0.0.1:8188）
 *
 * LOCAL_IMAGE_V1：使用本机 LoRA 生成伙伴自画像。
 * 她原来调的是云端 gpt-image-2，画出来的人每次都不一样、还要按张付费。
 * 现在优先走本机：
 *   - 画「她自己」→ SD1.5(AnythingV5) + jinger LoRA（脸固定、免费）
 *   - 画场景/氛围 → Z-Image Turbo 6B（15 秒，水彩质感）
 * 云端保留为兜底（ComfyUI 没开、超时、出错时自动回落）。
 */

const COMFY = process.env.COMFY_URL || 'http://127.0.0.1:8188';

const SD = { ckpt: 'AnythingV5_v5PrtRE.safetensors', lora: 'jinger_sd15_v2.safetensors' };
const ZI = { unet: 'z_image_turbo_nvfp4.safetensors', clip: 'qwen_3_4b_fp4_mixed.safetensors', vae: 'ae.safetensors' };

const NEG_TAGS = 'lowres, bad anatomy, bad hands, extra fingers, fused fingers, missing fingers, mutated hands, extra limbs, worst quality, low quality, jpeg artifacts, watermark, signature, text, censored';

/** 判断这张图是画「她自己」还是画场景。 */
function wantsHer(prompt, companionName) {
  // 她的画绝大多数是自画像：出现任何「人物/衣着/五官」词就算画她；
  // 既没有人物词、又明显是纯场景（海、山、城市、鲸鱼）才走 Z-Image。
  const person = /(自己|她|伙伴|鲸娘|画我|自画像|蓝发|蓝头发|鲸鱼耳|尾巴|jinger|whale girl|mermaid|1girl|girl|女孩|少女|姑娘|女性|人物|肖像|portrait|woman|裙子|白裙|女仆|头发|眼睛|脸)/i;
  const scene = /(风景|场景|海面|海浪|海边|山|森林|城市|天空|星空|月亮|鲸鱼|房间|桌面|静物|landscape|scenery|ocean|sea|forest|city|sky|whale)/i;
  const t = String(prompt || '');
  return Boolean(companionName && t.includes(companionName)) || person.test(t) || !scene.test(t);
}

/** 把她的自然语言描述整理成 SD 提示词（补质量词与触发词）。 */
function toSdPrompt(prompt) {
  const base = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  // 核心外貌标签固定写在最前：光靠 LoRA 在场景描述很强时会「脱像」（实测出现过橙眼、紫发）
  const core = 'jinger, 1girl, solo, blue hair, long hair, whale earfins, blue eyes, white dress';
  return `${core}, masterpiece, best quality, highly detailed, ${base}`;
}

/** 把描述整理成 Z-Image 提示词（它吃自然语言，不需要 tag 堆砌）。 */
function toZiPrompt(prompt) {
  return String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 600) + ', clean composition, pleasing lighting';
}

function sizeToWH(size) {
  const m = /^(\d+)x(\d+)$/.exec(String(size || '1024x1024'));
  let w = m ? Number(m[1]) : 1024;
  let h = m ? Number(m[2]) : 1024;
  // SD/Comfy 都按 8 的倍数，且别超过 1280 免得 8G 显存吃紧
  const cap = (v) => Math.min(1280, Math.max(384, Math.round(v / 8) * 8));
  return { w: cap(w * 0.75 + 128), h: cap(h * 0.75 + 128) };
}

function sdWorkflow({ prompt, w, h, seed }) {
  return {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: SD.ckpt } },
    2: { class_type: 'LoraLoader', inputs: { model: ['1', 0], clip: ['1', 1], lora_name: SD.lora, strength_model: 0.95, strength_clip: 0.95 } },
    3: { class_type: 'CLIPTextEncode', inputs: { text: toSdPrompt(prompt), clip: ['2', 1] } },
    4: { class_type: 'CLIPTextEncode', inputs: { text: NEG_TAGS, clip: ['2', 1] } },
    5: { class_type: 'EmptyLatentImage', inputs: { width: w, height: h, batch_size: 1 } },
    6: { class_type: 'KSampler', inputs: { model: ['2', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed, steps: 32, cfg: 6.5, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 1 } },
    7: { class_type: 'LatentUpscale', inputs: { samples: ['6', 0], upscale_method: 'nearest-exact', width: Math.round(w * 1.5 / 8) * 8, height: Math.round(h * 1.5 / 8) * 8, crop: 'disabled' } },
    8: { class_type: 'KSampler', inputs: { model: ['2', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['7', 0], seed: seed + 1, steps: 18, cfg: 6.5, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 0.45 } },
    9: { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['1', 2] } },
    10: { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'her_local' } },
  };
}

function ziWorkflow({ prompt, w, h, seed }) {
  return {
    1: { class_type: 'UNETLoader', inputs: { unet_name: ZI.unet, weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: ZI.clip, type: 'qwen_image' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: ZI.vae } },
    4: { class_type: 'TextEncodeZImageOmni', inputs: { clip: ['2', 0], prompt: toZiPrompt(prompt), auto_resize_images: true } },
    5: { class_type: 'EmptyLatentImage', inputs: { width: w, height: h, batch_size: 1 } },
    6: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['4', 0], negative: ['4', 0], latent_image: ['5', 0], seed, steps: 8, cfg: 1.0, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    7: { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
    8: { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'scene_local' } },
  };
}

async function comfyUp() {
  try {
    const r = await fetch(COMFY + '/', { signal: AbortSignal.timeout(2500) });
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * 本地生成一张图。
 * @returns {Promise<{file:string, model:string, seconds:number}|null>} 失败返回 null
 */
export async function generateLocal({ prompt, size, companionName, stateDirectory, outputDirectory } = {}) {
  // LOCAL_IMAGE_OFF_V1：允许为伙伴关闭本机生图。
  // 这个标记文件存在时，她的 draw_picture 直接跳过本机、走云端 gpt-image-2。
  // 本地 ComfyUI 仍归我这边用（我的脚本直接 import 这个模块不受影响）。
  try {
    const fs0 = await import('node:fs');
    const { join } = await import('node:path');
    if (!stateDirectory || !outputDirectory || fs0.existsSync(join(stateDirectory, 'local-image-off'))) return null;
  } catch {}
  if (!(await comfyUp())) return null;
  const { w, h } = sizeToWH(size);
  const her = wantsHer(prompt, companionName);
  const wf = her ? sdWorkflow({ prompt, w, h, seed: Math.floor(Math.random() * 1e9) })
                 : ziWorkflow({ prompt, w, h, seed: Math.floor(Math.random() * 1e9) });
  const t0 = Date.now();
  const res = await fetch(COMFY + '/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: wf, client_id: 'qq-bridge' }),
    signal: AbortSignal.timeout(30000),
  });
  const sub = await res.json();
  const pid = sub?.prompt_id;
  if (!pid) return null;
  const budget = her ? 300000 : 180000;
  while (Date.now() - t0 < budget) {
    await new Promise((r) => setTimeout(r, 2000));
    let hist;
    try {
      const hr = await fetch(`${COMFY}/history/${pid}`, { signal: AbortSignal.timeout(10000) });
      hist = await hr.json();
    } catch { continue; }
    const rec = hist?.[pid];
    if (rec?.status?.completed) {
      const image = Object.values(rec.outputs || {}).flatMap(output => output.images ?? [])[0];
      if (typeof image?.filename !== 'string') return null;
      const fs = await import('node:fs');
      const path = await import('node:path');
      const view = new URL('/view', COMFY);
      view.search = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? '', type: 'output' });
      const response = await fetch(view, { redirect: 'error', signal: AbortSignal.timeout(30000) });
      if (!response.ok || !/^image\/png(?:;|$)/i.test(response.headers.get('content-type') ?? '')) return null;
      fs.mkdirSync(outputDirectory, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = path.join(outputDirectory, `draw-${stamp}.png`);
      fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
      return { file, model: her ? 'sd15-lora(jinger)' : 'z-image-turbo', seconds: Math.round((Date.now() - t0) / 1000) };
    }
    if (rec?.status?.status_str === 'error') return null;
  }
  return null;
}

export default { generateLocal };
