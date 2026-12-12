import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeSnapshot } from '../shared/persistence.js'
import { createConfig, models, normalizeConfig } from '../applications/studio/plugins/image-provider-4dai-26/config.js'
import { create4dai } from '../applications/studio/plugins/image-provider-4dai-26/transport.js'
import providerPlugin from '../applications/studio/plugins/image-provider-4dai-26/server.js'

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])
const config = { baseUrl: 'https://api.4dai.cc', model: models[0].id, apiKey: 'test-secret-26' }

test('4dai 2.6 渠道仅放行 gpt-image-2.6-sunburst，Key 私有且可保留', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-4dai-26-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const settings = await createConfig(dir, { writeSnapshot, env: {} })
  assert.equal(models.length, 1)
  assert.deepEqual(settings.public().models.map(item => item.id), ['gpt-image-2.6-sunburst'])
  assert.equal(settings.public().model, 'gpt-image-2.6-sunburst')
  assert.equal(settings.public().hasKey, false)
  assert.throws(() => normalizeConfig({ ...config, model: 'gpt-image-2.5-sunburst' }), /支持的 4dai 2\.6 模型/)
  assert.throws(() => normalizeConfig({ ...config, model: 'gemini-3.1-flash-image-preview' }), /支持的 4dai 2\.6 模型/)
  await settings.save({ apiKey: 'test-secret-26' })
  assert.equal(settings.public().hasKey, true)
  assert.doesNotMatch(JSON.stringify(settings.public()), /test-secret-26/)
  await settings.save({ apiKey: '' })
  assert.equal(settings.private().apiKey, 'test-secret-26')
  const persisted = await readFile(join(dir, '4dai-26-private.json'), 'utf8')
  assert.match(persisted, /test-secret-26/)
})

test('4dai 2.6 渠道注册独立 provider 并使用卡片模型', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-4dai-26-provider-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeSnapshot(join(dir, '4dai-26-private.json'), JSON.stringify(config))
  let provider
  const ctx = {
    effect(cleanup) { t.after(cleanup()) },
    imageGeneration: { register(owner, value) { provider = value } },
    http: { route() {} },
  }
  await providerPlugin(ctx, {}, { dataDir: dir, writeSnapshot })
  assert.equal(provider.id, 'four-dai-26')
  const input = { prompt: '测试', assetIds: [], ratio: '1:1', resolution: '1k' }
  assert.equal(provider.prepare(input).model, 'gpt-image-2.6-sunburst')
  assert.throws(() => provider.prepare({ ...input, model: 'gpt-image-2.5-sunburst' }), /支持的 4dai 2\.6 模型/)
})

test('4dai 2.6 渠道文生图发 JSON generations 并接受 base64 结果', async t => {
  const calls = []
  const transport = create4dai({ request: async (url, options) => {
    calls.push({ url, options })
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 })
  } })
  t.after(() => transport.close())
  const result = await transport.generate({ prompt: '测试提示词', ratio: '16:9', resolution: '2k' }, config, [], new AbortController().signal)
  assert.deepEqual(result, png)
  assert.equal(calls[0].url, 'https://api.4dai.cc/v1/images/generations')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-secret-26')
  assert.deepEqual(JSON.parse(calls[0].options.body), { model: 'gpt-image-2.6-sunburst', prompt: '测试提示词', n: 1, quality: 'high', response_format: 'b64_json', size: '2048x1152' })
})

test('4dai 2.6 渠道有参考图时发 multipart edits', async t => {
  let received
  const transport = create4dai({ request: async (url, options) => {
    received = { url, options }
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), { status: 200 })
  } })
  t.after(() => transport.close())
  await transport.generate({ prompt: '编辑参考图', ratio: 'auto', resolution: '1k' }, config, [png], new AbortController().signal)
  assert.equal(received.url, 'https://api.4dai.cc/v1/images/edits')
  assert.equal(received.options.body.get('model'), 'gpt-image-2.6-sunburst')
  assert.equal(received.options.body.getAll('image[]').length, 1)
})
