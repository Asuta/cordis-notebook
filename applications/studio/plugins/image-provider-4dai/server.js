import { createConfig, modelInfo } from './config.js'
import { channels, configPath } from './channels.js'
import { create4dai } from './transport.js'

export default async function (ctx, settings, runtime) {
  const transport = create4dai()
  ctx.effect(() => () => transport.close())
  for (const channel of channels) {
    const { id, label, settingsLabel } = channel
    const config = await createConfig(runtime.dataDir, { channel, writeSnapshot: runtime.writeSnapshot })
    ctx.imageGeneration.register(ctx, {
      id, label, public: config.public,
      prepare(input) {
        if (!input.prompt.trim()) throw Error('请填写提示词')
        if (input.assetIds.length > 10) throw Error(settingsLabel + ' 每次最多使用 10 张参考图')
        if (input.references?.some(ref => ref.kind !== 'image')) throw Error(settingsLabel + ' 仅支持图片参考，请移除或断开视频')
        const { ratios, resolutions } = config.public()
        if (!ratios.includes(input.ratio) || !resolutions.includes(input.resolution)) throw Error(settingsLabel + ' 不支持此图片比例或分辨率')
        const snapshot = config.private(), model = input.model || snapshot.model
        if (!snapshot.apiKey) throw Error('请先配置 ' + settingsLabel + ' API Key')
        const entry = modelInfo(model, channel)
        if (!entry) throw Error('请选择支持的 ' + settingsLabel + ' 模型')
        const complexity = input.parameters?.complexity
        if (entry.complexity && complexity !== undefined && !entry.complexity.includes(complexity)) throw Error('请选择可用的图片推理强度')
        const quality = input.parameters?.quality
        if (entry.quality && quality !== undefined && !entry.quality.options.includes(quality)) throw Error('请选择可用的图片画质')
        return { model, generate: (images, signal) => transport.generate(input, { ...snapshot, model }, images, signal, channel) }
      },
    })
    ctx.http.route(ctx, 'POST', new RegExp('^' + configPath(channel) + '$'), async ({ req }) => config.save(await ctx.http.body(req)))
  }
}
