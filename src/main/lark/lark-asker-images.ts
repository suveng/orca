// The images one Lark message saved, handed to its turn by message ref.
import { BoundedMap } from '../../shared/collections/bounded-map'
import {
  askerImageLimits,
  MAX_ASKER_IMAGES,
  type AskerImages
} from '../external-conversations/connector-asker-images'

export type SavedLarkImage = { path: string; size: number }

// Only the bridge supplies a message ref. A line typed into a post never selects a local file.
const savedImages = new BoundedMap<string, SavedLarkImage[]>({ maxEntries: 500 })

export function rememberLarkImages(messageRef: string, images: SavedLarkImage[]): void {
  savedImages.set(messageRef, images)
}

export const larkAskerImages: AskerImages = async ({ asker, later, agent, signal }) => {
  const limits = askerImageLimits(agent)
  let remaining = limits.total
  const paths: string[] = []
  for (const from of [asker, ...(later ?? []).map((m) => m.asker)]) {
    for (const image of savedImages.get(from?.messageRef ?? '') ?? []) {
      if (signal.aborted || paths.length >= MAX_ASKER_IMAGES) {
        return paths
      }
      if (image.size <= limits.image && image.size <= remaining) {
        paths.push(image.path)
        remaining -= image.size
      }
    }
  }
  return paths
}
