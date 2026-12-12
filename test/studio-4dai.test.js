import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeSnapshot } from '../shared/persistence.js'
import { createConfig, imageSize, models, normalizeConfig } from '../applications/studio/plugins/image-provider-4dai/config.js'
import { create4dai } from '../applications/studio/plugins/image-provider-4dai/transport.js'
import { fourDaiMax } from '../applications/studio/plugins/image-provider-4dai/channels.js'
import providerPlugin from '../applications/studio/plugins/image-provider-4dai/server.js'

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])
const config = { baseUrl: 'https://api.4dai.cc', model: models[0].id, apiKey: 'test-secret' }

test('4dai 配置放行接口提供的 8 个模型，Key 私有且可保留', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-4dai-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const settings = await createConfig(dir, { writeSnapshot, env: {} })
  assert.deepEqual(settings.public().models.map(item => item.id), models.map(item => item.id))
  assert.equal(settings.public().models.length, 8)
  assert.deepEqual(settings.public().models.map(item => item.id), [
    'gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare',
    'gemini-nano-banana-2.1', 'gemini-3-pro-image-preview', 'gemini-3.1-flash-image-preview', 'seedream-5.5-2k',
  ])
  for (const item of models) assert.equal(normalizeConfig({ ...config, model: item.id }).model, item.id)
  assert.equal(settings.public().hasKey, false)
  await settings.save({ apiKey: 'test-secret', model: models[2].id })
  assert.equal(settings.private().model, models[2].id)
  assert.equal(settings.public().model, models[2].id)
  assert.doesNotMatch(JSON.stringify(settings.public()), /test-secret/)
  await settings.save({ model: models[0].id, apiKey: '' })
  assert.equal(settings.private().apiKey, 'test-secret')
  const persisted = await readFile(join(dir, '4dai-private.json'), 'utf8')
  assert.match(persisted, /test-secret/)
  assert.throws(() => normalizeConfig({ ...config, model: 'gpt-image-2-4k' }), /支持的 GPT Image/)
  assert.equal(imageSize('16:9', '2k'), '2048x1152')
})

test('4dai 优先使用卡片模型，旧卡片沿用设置默认值并拒绝其他模型', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-4dai-provider-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeSnapshot(join(dir, '4dai-private.json'), JSON.stringify(config))
  const providers = new Map(), routes = []
  const ctx = {
    effect(cleanup) { t.after(cleanup()) },
    imageGeneration: { register(owner, value) { providers.set(value.id, value) } },
    http: { route(owner, method, path, handler) { routes.push({ path, handler }) }, body: req => req },
  }
  await providerPlugin(ctx, {}, { dataDir: dir, writeSnapshot })
  const provider = providers.get('four-dai'), max = providers.get('four-dai-max')
  const input = { prompt: '测试', assetIds: [], ratio: '1:1', resolution: '1k' }
  assert.equal(provider.prepare(input).model, models[0].id)
  assert.equal(provider.prepare({ ...input, model: models[1].id }).model, models[1].id)
  assert.equal(provider.prepare({ ...input, model: 'gemini-3.1-flash-image-preview' }).model, 'gemini-3.1-flash-image-preview')
  assert.equal(provider.prepare({ ...input, model: 'seedream-5.5-2k' }).model, 'seedream-5.5-2k')
  assert.throws(() => provider.prepare({ ...input, model: 'other-model' }), /支持的 4dai 模型/)
  assert.equal(max.label, '4dMAX')
  assert.equal(max.public().hasKey, false)
  assert.deepEqual(max.public().models.map(item => item.id).sort(), [
    'gemini-3-pro-image-preview', 'gemini-3.1-flash-image-preview', 'gemini-nano-banana-2.1', 'gpt-image-2',
    'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst',
  ])
  const saveMax = routes.find(route => route.path.test('/api/studio/four-dai-max/config')).handler
  await saveMax({ req: { apiKey: 'max-secret' } })
  assert.equal(max.prepare(input).model, 'gpt-image-2')
  assert.throws(() => max.prepare({ ...input, model: 'seedream-5.5-2k' }), /支持的 4dMAX 模型/)
  assert.throws(() => max.prepare({ ...input, model: 'gpt-image-2.6-sunburst', parameters: { complexity: 'invalid' } }), /推理强度/)
  assert.throws(() => max.prepare({ ...input, model: 'gpt-image-2.5-sunburst', parameters: { quality: 'invalid' } }), /图片画质/)
  assert.doesNotMatch(JSON.stringify(max.public()), /max-secret/)
  assert.equal(JSON.parse(await readFile(join(dir, '4dai-private.json'), 'utf8')).apiKey, 'test-secret')
  assert.equal(JSON.parse(await readFile(join(dir, fourDaiMax.file), 'utf8')).apiKey, 'max-secret')
})

test('4dMAX 仅给已启用推理强度的模型发送 complexity，画质保持独立', async t => {
  const calls = []
  const transport = create4dai({ request: async (url, options) => {
    calls.push(options.body)
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
  } })
  t.after(() => transport.close())
  const input = { prompt: '测试', ratio: '1:1', resolution: '1k', parameters: { complexity: 'medium' } }
  const signal = new AbortController().signal
  const selected = { ...config, model: 'gpt-image-2.6-sunburst' }
  await transport.generate(input, selected, [], signal, fourDaiMax)
  await transport.generate(input, selected, [png], signal, fourDaiMax)
  await transport.generate(input, { ...selected, model: 'gpt-image-2' }, [], signal, fourDaiMax)
  await transport.generate(input, selected, [], signal)
  assert.equal(JSON.parse(calls[0]).complexity, 'medium')
  assert.equal(JSON.parse(calls[0]).quality, 'high')
  assert.equal(calls[1].get('complexity'), 'medium')
  assert.equal(JSON.parse(calls[2]).complexity, undefined)
  assert.equal(JSON.parse(calls[3]).complexity, undefined)
  const maxQuality = { ...input, parameters: { quality: 'max', complexity: 'medium' } }
  const sunburst25 = { ...selected, model: 'gpt-image-2.5-sunburst' }
  await transport.generate(maxQuality, sunburst25, [], signal, fourDaiMax)
  await transport.generate(maxQuality, { ...sunburst25, model: 'gpt-image-2.5-flare' }, [png], signal, fourDaiMax)
  await transport.generate(maxQuality, sunburst25, [], signal)
  assert.equal(JSON.parse(calls[4]).quality, 'max')
  assert.equal(JSON.parse(calls[4]).complexity, undefined)
  assert.equal(calls[5].get('quality'), 'max')
  assert.equal(JSON.parse(calls[6]).quality, 'high')
})

test('4dai 文生图发 JSON generations 并接受 base64 结果', async t => {
  const calls = []
  const transport = create4dai({ request: async (url, options) => {
    calls.push({ url, options })
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 })
  } })
  t.after(() => transport.close())
  const result = await transport.generate({ prompt: '测试提示词', ratio: '16:9', resolution: '2k' }, { ...config, model: models[1].id }, [], new AbortController().signal)
  assert.deepEqual(result, png)
  assert.equal(calls[0].url, 'https://api.4dai.cc/v1/images/generations')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-secret')
  assert.deepEqual(JSON.parse(calls[0].options.body), { model: models[1].id, prompt: '测试提示词', n: 1, quality: 'high', response_format: 'b64_json', size: '2048x1152' })
})

test('4dai 有参考图时发 multipart edits 并携带图片', async t => {
  let received
  const transport = create4dai({ request: async (url, options) => {
    received = { url, options }
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 })
  } })
  t.after(() => transport.close())
  await transport.generate({ prompt: '编辑参考图', ratio: 'auto', resolution: '1k' }, config, [png], new AbortController().signal)
  assert.equal(received.url, 'https://api.4dai.cc/v1/images/edits')
  assert.equal(received.options.body.get('model'), models[0].id)
  assert.equal(received.options.body.get('prompt'), '编辑参考图')
  assert.equal(received.options.body.getAll('image[]').length, 1)
  assert.match(received.options.body.getAll('image[]')[0].name, /reference-1\.png/)
  assert.equal(received.options.body.get('size'), null)
})

test('4dai gemini 模型走 chat completions，参考图作为 data URL 并从回复解码', async t => {
  const calls = []
  const transport = create4dai({ request: async (url, options) => {
    calls.push({ url, options })
    const content = '![image](data:image/png;base64,' + png.toString('base64') + ')'
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), { status: 200 })
  } })
  t.after(() => transport.close())
  const result = await transport.generate({ prompt: '把背景换成蓝色', ratio: '16:9', resolution: '1k' }, { ...config, model: 'gemini-3.1-flash-image-preview' }, [png], new AbortController().signal)
  assert.deepEqual(result, png)
  assert.equal(calls[0].url, 'https://api.4dai.cc/v1/chat/completions')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-secret')
  const body = JSON.parse(calls[0].options.body)
  assert.equal(body.model, 'gemini-3.1-flash-image-preview')
  assert.equal(body.messages[0].content[0].type, 'text')
  assert.match(body.messages[0].content[0].text, /把背景换成蓝色[\s\S]*画面比例：16:9/)
  assert.equal(body.messages[0].content[1].image_url.url, 'data:image/png;base64,' + png.toString('base64'))
})
