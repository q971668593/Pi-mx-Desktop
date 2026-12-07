import { convertToHtml, images } from 'mammoth'

self.onmessage = async (event: MessageEvent<ArrayBuffer>) => {
  try {
    let remainingImageBytes = 16 * 1024 * 1024
    const result = await convertToHtml({ arrayBuffer: event.data }, {
      externalFileAccess: false,
      includeEmbeddedStyleMap: false,
      convertImage: images.imgElement(async (image) => {
        if (!/^image\/(?:png|jpe?g|gif|webp|bmp)$/i.test(image.contentType)) return { src: '' }
        const content = await image.readAsBase64String()
        remainingImageBytes -= content.length
        return { src: remainingImageBytes >= 0 ? `data:${image.contentType};base64,${content}` : '' }
      }),
    })
    self.postMessage(result.value.length <= 20 * 1024 * 1024 ? result.value : null)
  } catch {
    self.postMessage(null)
  }
}
