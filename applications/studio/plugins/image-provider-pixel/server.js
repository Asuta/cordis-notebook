import { createConfig, createPixel } from './pixel.js'
import { pixelChannels } from './channels.js'

const capabilities = { ratios: ['auto', '1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'], resolutions: ['1k', '2k', '4k'], referenceImages: true }

export default async function (ctx, settings, runtime) {
  const pixel = createPixel()
  ctx.effect(() => () => pixel.close())
  for (const channel of pixelChannels) {
    const { id, label, models } = channel
    const config = await createConfig(runtime.dataDir, { channel, writeSnapshot: runtime.writeSnapshot, legacy: () => ctx.canvasDocuments.legacyPixelConfig() })
    ctx.imageGeneration.register(ctx, {
      id, label, public: () => ({ ...config.public(), ...capabilities }),
      prepare(input) {
        if (!input.prompt.trim()) throw Error('请填写提示词')
        if (input.assetIds.length > 8) throw Error('Pixel 每次最多使用 8 张参考图')
        if (input.references?.some(ref => ref.kind === 'video')) throw Error('Pixel 不支持视频参考素材，请移除或断开视频')
        if (!capabilities.ratios.includes(input.ratio) || !capabilities.resolutions.includes(input.resolution)) throw Error('Pixel 不支持此图片比例或分辨率')
        const snapshot = config.private()
        if (!snapshot.apiKey) throw Error(`请先配置 ${label} API Key`)
        const model = input.model || snapshot.model
        if (!models.some(item => item.id === model)) throw Error(`请选择支持的 ${label} 模型`)
        return { model, generate: (images, signal) => pixel.generate(input, { ...snapshot, model }, images, signal) }
      },
    })
    ctx.http.route(ctx, 'POST', new RegExp(`^${channel.configPath}$`), async ({ req }) => config.save(await ctx.http.body(req)))
  }
}
