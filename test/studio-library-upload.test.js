import { test } from 'node:test'
import assert from 'node:assert/strict'
import { uploadLibraryFiles } from '../applications/studio/plugins/canvas-basic-cards/library-upload.js'

test('素材批量上传限制并发、保留选择顺序，单文件失败不阻止后续文件', async () => {
  for (const [size, expectedPeak] of [[1024, 6], [8 * 1024 * 1024, 2]]) {
    let active = 0, peak = 0
    const progress = [], files = Array.from({ length: 9 }, (_, index) => ({ name: String(index), size }))
    const results = await uploadLibraryFiles(files, async file => {
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setTimeout(resolve, file.name === '0' ? 20 : 1))
      active--
      if (file.name === '2') throw Error('损坏的图片')
      return { asset: { id: file.name } }
    }, done => progress.push(done))
    assert.equal(peak, expectedPeak)
    assert.deepEqual(results.map(item => item.file.name), files.map(file => file.name))
    assert.match(results[2].error.message, /损坏/)
    assert.equal(results.filter(item => item.asset).length, 8)
    assert.deepEqual(progress, [1, 2, 3, 4, 5, 6, 7, 8, 9])
  }
})

test('素材插件停止后不再启动排队的文件', async () => {
  let stopped = false, calls = 0
  const results = await uploadLibraryFiles(Array.from({ length: 12 }, () => ({ size: 1 })), async () => {
    calls++; await Promise.resolve(); stopped = true; return { asset: { id: String(calls) } }
  }, () => {}, () => stopped)
  assert.equal(calls, 6); assert.equal(results.length, 6)
})
