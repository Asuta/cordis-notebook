// Bound decoding and encoding work; keep selection order even if uploads finish out of order.
export async function uploadLibraryFiles(files, upload, progress, stopped = () => false) {
  const results = new Array(files.length)
  const concurrency = files.some(file => file.size >= 8 * 1024 * 1024) ? 2 : 6
  let cursor = 0, completed = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, async () => {
    while (cursor < files.length && !stopped()) {
      const index = cursor++, file = files[index]
      try { results[index] = { file, asset: (await upload(file)).asset } }
      catch (error) { results[index] = { file, error } }
      progress(++completed, files.length)
    }
  }))
  return results.filter(Boolean)
}
