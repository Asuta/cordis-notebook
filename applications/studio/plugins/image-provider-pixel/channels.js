const models = Object.freeze([
  { id: 'gpt-image-2', label: 'GPT Image 2' },
  { id: 'gpt-image-2.5-flare', label: 'GPT Image 2.5 Flare' },
  { id: 'gpt-image-2.5-sunburst', label: 'GPT Image 2.5 Sunburst' },
])

export const pixelChannel = Object.freeze({
  id: 'pixel', label: 'AI Pixel', configPath: '/api/studio/config', file: 'pixel-private.json',
  baseUrl: 'https://ai-pixel.online', defaultModel: 'gpt-image-2', models,
})
export const pixel2Channel = Object.freeze({
  id: 'pixel-2', label: 'Pixel 2', configPath: '/api/studio/pixel-2/config', file: 'pixel-2-private.json',
  baseUrl: 'https://api.ai-pixel.online', defaultModel: 'gpt-image-2.6-sunburst',
  models: Object.freeze([...models,
    { id: 'gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare' },
    { id: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst' },
  ]),
})
export const pixelChannels = Object.freeze([pixelChannel, pixel2Channel])
