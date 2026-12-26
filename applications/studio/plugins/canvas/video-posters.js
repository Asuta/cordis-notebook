// One bounded poster cache/decoder queue shared by cards and all library windows.
// Data URLs remain usable by mounted images even after their cache entry expires.
export function createVideoPosters(document, sdk) {
  const cache = new Map(), jobs = new Map(), queued = new Set()
  let bytes = 0, active = 0, lookups = 0, stopped = false
  function remember(url, src) {
    const entry = { src, retryAt: src ? Infinity : Date.now() + 30000, bytes: (src?.length || 0) * 2 }
    bytes -= cache.get(url)?.bytes || 0; cache.delete(url); cache.set(url, entry); bytes += entry.bytes
    while (cache.size > 200 || bytes > 8 * 1024 * 1024) { const key = cache.keys().next().value; bytes -= cache.get(key).bytes; cache.delete(key) }
  }
  function complete(job, src) {
    jobs.delete(job.url)
    remember(job.url, src)
    for (const listener of job.listeners) listener(src)
    job.listeners.clear()
  }
  // Limit bursts of thumbnail reads independently of the two video decoders.
  function lookupNext() {
    while (!stopped && lookups < 8 && queued.size) {
      const job = queued.values().next().value
      queued.delete(job); lookups++; lookup(job)
    }
  }
  function lookup(job) {
    const image = document.createElement('img')
    const release = () => {
      image.onload = image.onerror = job.cancel = null
      lookups--; queueMicrotask(lookupNext)
    }
    job.cancel = () => { release(); image.removeAttribute('src'); jobs.delete(job.url) }
    image.onload = () => { release(); complete(job, job.poster) }
    image.onerror = () => { release(); job.pending = false; pump() }
    image.decoding = 'async'
    image.src = job.lookupUrl
  }
  function pump() {
    if (stopped) return
    for (const job of jobs.values()) {
      if (active >= 2) break
      if (job.pending || job.started || !job.listeners.size) continue
      job.started = true; active++
      const video = document.createElement('video')
      video.muted = true; video.playsInline = true; video.preload = 'auto'
      let done = false, timer
      const finish = (src, cancelled = false) => {
        if (done) return
        done = true; clearTimeout(timer)
        video.onloadedmetadata = video.onloadeddata = video.onseeked = video.onerror = null
        video.pause(); video.removeAttribute('src'); video.load()
        active--; job.cancel = null
        if (cancelled || stopped) jobs.delete(job.url)
        else complete(job, src)
        queueMicrotask(pump)
      }
      job.cancel = () => finish(null, true)
      const capture = () => {
        if (done || video.seeking || video.readyState < 2 || !video.videoWidth) return
        try {
          const canvas = document.createElement('canvas'), scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight))
          canvas.width = Math.max(1, Math.round(video.videoWidth * scale)); canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
          video.onloadeddata = video.onseeked = null
          canvas.toBlob(blob => {
            if (done || !blob) return finish(null)
            const reader = new FileReader()
            reader.onerror = () => finish(null)
            reader.onload = () => {
              if (done) return
              const src = reader.result
              finish(src)
              // Keep the full frame in memory for other cards and library windows.
              if (blob.type === 'image/webp') void sdk.request(job.poster, 'POST', { base64: src.split(',')[1] }).then(() => {
                const entry = cache.get(job.url)
                if (entry?.src === src) entry.saved = true
              }).catch(() => {})
            }
            reader.readAsDataURL(blob)
          }, 'image/webp', .82)
        } catch { finish(null) }
      }
      video.onloadedmetadata = () => {
        // Avoid seeking past the final sample. Some WebM files lack a duration.
        if (video.duration === 0) { video.onloadeddata = capture; capture(); return }
        video.currentTime = Number.isFinite(video.duration) ? Math.max(0, video.duration - .001) : 1e9
      }
      video.onseeked = capture
      video.onerror = () => finish(null)
      timer = setTimeout(() => finish(null), 12000)
      video.src = job.url
    }
  }
  const watchers = new WeakMap()
  const Observer = document.defaultView?.IntersectionObserver
  const observer = Observer ? new Observer(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting || !entry.target.isConnected) continue
      observer.unobserve(entry.target)
      watchers.get(entry.target)?.()
    }
  }, { rootMargin: '240px' }) : null
  return {
    watch(element, url, size) {
      let release
      const start = () => {
        watchers.delete(element)
        release = this.request(url, src => {
          if (src) element[element.tagName === 'VIDEO' ? 'poster' : 'src'] = src
        }, size)
      }
      if (observer) { watchers.set(element, start); observer.observe(element) }
      else start()
      return () => { observer?.unobserve(element); watchers.delete(element); release?.() }
    },
    request(url, listener, size) {
      if (stopped) return () => {}
      // Share one extraction per video, even across different preview sizes.
      const poster = url + '/poster.webp', lookupUrl = size === 'small' ? url + '/poster.small.webp' : poster
      const notify = src => listener(src === poster ? lookupUrl : src)
      const entry = cache.get(url)
      if (entry && entry.retryAt > Date.now()) {
        cache.delete(url); cache.set(url, entry)
        notify(size === 'small' && entry.saved ? poster : entry.src)
        return () => {}
      }
      let job = jobs.get(url)
      if (!job) {
        job = { url, poster, lookupUrl, listeners: new Set(), pending: true }
        jobs.set(url, job); queued.add(job); lookupNext()
      }
      job.listeners.add(notify)
      return () => {
        if (!job.listeners.delete(notify) || job.listeners.size) return
        queued.delete(job)
        if (job.cancel) job.cancel(); else jobs.delete(url)
      }
    },
    dispose() { stopped = true; observer?.disconnect(); for (const job of jobs.values()) job.cancel?.(); queued.clear(); jobs.clear(); cache.clear(); bytes = 0 },
  }
}
