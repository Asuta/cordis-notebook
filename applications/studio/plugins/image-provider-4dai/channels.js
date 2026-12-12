const gptVariants = [
  { id: 'gpt-image-2.5-sunburst', label: 'GPT Image 2.5 Sunburst', api: 'images' },
  { id: 'gpt-image-2.5-flare', label: 'GPT Image 2.5 Flare', api: 'images' },
  { id: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst', api: 'images' },
  { id: 'gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare', api: 'images' },
]
const gemini = [
  { id: 'gemini-nano-banana-2.1', label: 'Gemini Nano Banana 2.1', api: 'chat' },
  { id: 'gemini-3-pro-image-preview', label: 'Gemini 3 Pro Image', api: 'chat' },
  { id: 'gemini-3.1-flash-image-preview', label: 'Gemini 3.1 Flash Image', api: 'chat' },
]
export const baseUrl = 'https://api.4dai.cc'
export const fourDai = {
  id: 'four-dai', label: '4dai · 图片模型', settingsLabel: '4dai', envPrefix: 'FOURDAI', file: '4dai-private.json',
  models: Object.freeze([...gptVariants, ...gemini, { id: 'seedream-5.5-2k', label: 'Seedream 5.5 2K', api: 'images' }]),
}
const complexity = Object.freeze(['low', 'medium', 'high'])
const quality = Object.freeze({ options: Object.freeze(['auto', 'low', 'medium', 'high', 'xhigh', 'max']), default: 'high' })
export const fourDaiMax = {
  id: 'four-dai-max', label: '4dMAX', settingsLabel: '4dMAX', envPrefix: 'FOURDAI_MAX', file: '4dai-max-private.json',
  models: Object.freeze([
    { id: 'gpt-image-2', label: 'GPT Image 2', api: 'images' },
    ...gptVariants.map(model => model.id.startsWith('gpt-image-2.5-') ? { ...model, quality } : { ...model, complexity }),
    ...gemini,
  ]),
}
export const channels = [fourDai, fourDaiMax]
export const configPath = channel => '/api/studio/' + channel.id + '/config'
