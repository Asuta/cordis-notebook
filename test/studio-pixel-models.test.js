import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createPixel, models, normalizeConfig } from '../applications/studio/plugins/image-provider-pixel/pixel.js'
import pixelPlugin from '../applications/studio/plugins/image-provider-pixel/server.js'
import { writeSnapshot } from '../shared/persistence.js'

const image = Buffer.from('fake-image')
const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#5778a2' } }).png().toBuffer()
const response = payload => ({ ok: true, status: 200, body: (async function* () { yield Buffer.from(JSON.stringify(payload)) })() })

test('AI Pixel 暴露三个图片模型，配置默认 gpt-image-2 并拒绝未知模型', () => {
  assert.deepEqual(models.map(item => item.id), ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'])
  assert.equal(normalizeConfig({ apiKey: 'key' }).model, 'gpt-image-2')
  assert.equal(normalizeConfig({ apiKey: 'key', model: 'gpt-image-2.5-sunburst' }).model, 'gpt-image-2.5-sunburst')
  assert.throws(() => normalizeConfig({ apiKey: 'key', model: 'gpt-image-9' }), error => error.status === 400 && /支持的 AI Pixel 模型/.test(error.message))
})

test('AI Pixel 生成请求使用卡片选择的模型，参考图走编辑接口', async () => {
  const requests = [], pixel = createPixel({
    dispatcher: { close() {} },
    request: async (url, init) => {
      requests.push({ url, init })
      return response({ data: [{ b64_json: image.toString('base64') }] })
    },
  })
  const config = normalizeConfig({ apiKey: 'key', model: 'gpt-image-2' })
  const input = { prompt: '一只猫', ratio: '1:1', resolution: '1k' }
  const output = await pixel.generate(input, { ...config, model: 'gpt-image-2.5-flare' }, [], new AbortController().signal)
  assert.deepEqual(output, image)
  assert.equal(requests[0].url, 'https://ai-pixel.online/v1/images/generations')
  assert.equal(JSON.parse(requests[0].init.body).model, 'gpt-image-2.5-flare')
  await pixel.generate(input, { ...config, model: 'gpt-image-2.5-sunburst' }, [png], new AbortController().signal)
  assert.match(requests[1].url, /\/v1\/images\/edits$/)
  assert.equal(requests[1].init.body.get('model'), 'gpt-image-2.5-sunburst')
  pixel.close()
})

test('Pixel 2 与 AI Pixel 独立保存配置，并用各自的 Key 和模型提交', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-pixel-channels-'))
  const upstream = [], routes = [], cleanup = [], providers = new Map()
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    upstream.push({ path: req.url, auth: req.headers.authorization, model: JSON.parse(Buffer.concat(chunks)).model })
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
  }).listen(0, '127.0.0.1')
  t.after(async () => {
    for (const release of cleanup.reverse()) await release()
    if (server.listening) await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  let legacyReads = 0
  await pixelPlugin({
    effect(fn) { cleanup.push(fn()) },
    canvasDocuments: { legacyPixelConfig() { legacyReads++; return { baseUrl: origin, apiKey: 'old-key', model: 'gpt-image-2' } } },
    imageGeneration: { register(_, provider) { providers.set(provider.id, provider) } },
    http: { route(_, method, path, handler) { routes.push({ method, path, handler }) }, body: async req => req },
  }, {}, { dataDir: dir, writeSnapshot })
  const pixel = providers.get('pixel'), pixel2 = providers.get('pixel-2')
  assert.equal(legacyReads, 1)
  assert.equal(pixel.public().models.length, 3)
  assert.equal(pixel2.label, 'Pixel 2')
  assert.deepEqual(pixel2.public().models.map(m => m.id), ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'])
  assert.equal(pixel2.public().baseUrl, 'https://api.ai-pixel.online')
  assert.equal(pixel2.public().model, 'gpt-image-2.6-sunburst')
  assert.equal(pixel2.public().hasKey, false)
  const input = { prompt: '测试', assetIds: [], ratio: '1:1', resolution: '1k' }
  assert.throws(() => pixel2.prepare(input), /配置 Pixel 2 API Key/)
  assert.throws(() => pixel.prepare({ ...input, model: 'gpt-image-2.6-sunburst' }), /支持的 AI Pixel 模型/)
  const save = routes.find(route => route.method === 'POST' && route.path.test('/api/studio/pixel-2/config')).handler
  const initial = await readFile(join(dir, 'pixel-private.json'), 'utf8')
  const result = await save({ req: { baseUrl: origin + '/v1/', apiKey: 'new-key' } })
  assert.deepEqual(result, { baseUrl: origin, model: 'gpt-image-2.6-sunburst', hasKey: true })
  await save({ req: { apiKey: '  ' } })
  assert.doesNotMatch(JSON.stringify([pixel.public(), pixel2.public()]), /old-key|new-key/)
  assert.equal(await readFile(join(dir, 'pixel-private.json'), 'utf8'), initial)
  assert.equal(JSON.parse(await readFile(join(dir, 'pixel-2-private.json'), 'utf8')).apiKey, 'new-key')
  assert.throws(() => pixel2.prepare({ ...input, model: 'unknown' }), /支持的 Pixel 2 模型/)
  for (const req of [pixel.prepare(input), pixel2.prepare(input), pixel2.prepare({ ...input, model: 'gpt-image-2.6-flare' })]) {
    assert.deepEqual(await req.generate([], new AbortController().signal), png)
  }
  assert.deepEqual(upstream, [
    { path: '/v1/images/generations', auth: 'Bearer old-key', model: 'gpt-image-2' },
    { path: '/v1/images/generations', auth: 'Bearer new-key', model: 'gpt-image-2.6-sunburst' },
    { path: '/v1/images/generations', auth: 'Bearer new-key', model: 'gpt-image-2.6-flare' },
  ])
})
