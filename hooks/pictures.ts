/** The pure half: finding images in what a row holds, and sizing them. */

export type Format = 'png' | 'jpeg' | 'gif' | 'webp'
export type Size = { width: number; height: number }

/** The engine's cap on the decoded bytes of all the Images in one tree. */
export const TREE_BYTES = 2 * 1024 * 1024
export const MAX_PICTURES = 4
const MAX_COLUMNS = 80
const MAX_ROWS = 24
/** A cell's usual shape, for when the terminal has not said its own. */
const DEFAULT_CELL: Size = { width: 10, height: 20 }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const fieldOf = (value: unknown, key: string): unknown =>
  isRecord(value) ? value[key] : undefined

/**
 * The base64 of every image in a tool's stored result: Read's `file`, the API's
 * `source`, MCP's `data`, or the data URI that Bash keeps in `stdout`.
 */
export const imagesIn = (output: unknown): string[] => {
  if (Array.isArray(output)) {
    return output.flatMap(imagesIn)
  }

  if (!isRecord(output)) {
    return []
  }

  if (output.type === 'image') {
    const held = [
      fieldOf(output.file, 'base64'),
      fieldOf(output.source, 'data'),
      output.data,
    ].find(data => typeof data === 'string' && data !== '')

    return typeof held === 'string' ? [held] : []
  }

  if (output.isImage === true && typeof output.stdout === 'string') {
    const data = /^\s*data:image\/[\w.+-]+;base64,([\s\S]+)$/.exec(output.stdout)

    return data?.[1] === undefined ? [] : [data[1].replace(/\s+/g, '')]
  }

  return [output.content, output.result, output.blocks, output.media].flatMap(
    imagesIn,
  )
}

/**
 * The local files a reply shows as Markdown images. Code is skipped, and so is
 * every URL but `file:`: drawing a reply must never make a network request.
 */
export const linkedImages = (
  markdown: string,
): { alt: string; path: string }[] => {
  const prose = markdown
    .replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\1[`~]*\s*$|$(?![\s\S]))/gm, '')
    .replace(/(`+)[^`][\s\S]*?\1/g, '')
  const links = prose.matchAll(
    /!\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)/g,
  )

  return [...links].flatMap(([, alt = '', quoted, bare = '']) => {
    const target = (quoted ?? bare).replace(/^file:\/\/(?=\/)/, '')
    const isRemote = /^([a-z][a-z0-9+.-]*:|\/\/|\\\\)/i.test(target)

    return isRemote || target === '' ? [] : [{ alt, path: decoded(target) }]
  })
}

const decoded = (path: string): string => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** What to call an image a tool returned: its file's name, where it has one. */
export const nameOf = ({ tool, input }: { tool: string; input: unknown }): string =>
  fileOf(input).split('/').pop() || `image from ${tool}`

const fileOf = (input: unknown): string => {
  const path = fieldOf(input, 'file_path')

  return typeof path === 'string' ? path : ''
}

/** An image the conversation holds: a file, the bytes a tool returned, or both. */
export type Held = { name: string; path?: string; base64?: string }

type Said = {
  role: 'user' | 'assistant'
  text: string
  toolUses: readonly { tool: string; input: unknown; result?: unknown }[]
}

/**
 * Every image the conversation holds, oldest first: the files Claude's replies
 * link and what its tool calls returned. Read may store an image smaller than
 * the file, so an image from Read keeps the file's path beside its bytes.
 */
export const heldIn = (messages: readonly Said[]): Held[] =>
  messages
    .filter(({ role }) => role === 'assistant')
    .flatMap(({ text, toolUses }) => [
      ...linkedImages(text).map(({ path }) => ({
        name: path.split('/').pop() || path,
        path,
      })),
      ...toolUses.flatMap(use =>
        imagesIn(use.result).map(base64 => ({
          name: nameOf(use),
          base64,
          ...(use.tool === 'Read' && fileOf(use.input) !== ''
            ? { path: fileOf(use.input) }
            : {}),
        })),
      ),
    ])

/** A path as typed or dropped on the prompt, its quotes or backslashes off. */
export const typedPath = (typed: string): string =>
  /^(['"])(.*)\1$/.exec(typed)?.[2] ?? typed.replace(/\\(.)/g, '$1')

/** What the bytes say they are; a name or a MIME type can be wrong. */
export const formatOf = (base64: string): Format | undefined => {
  if (base64.startsWith('iVBORw0KGgo')) return 'png'
  if (base64.startsWith('/9j/')) return 'jpeg'
  if (base64.startsWith('R0lGOD')) return 'gif'
  if (base64.startsWith('UklGR')) return 'webp'

  return undefined
}

export const byteLength = (base64: string): number =>
  Math.floor((base64.replace(/=+$/, '').length * 3) / 4)

/** A PNG's size in pixels, from its header: the first 24 bytes. */
export const pngSize = (base64: string): Size | undefined => {
  if (formatOf(base64) !== 'png' || base64.length < 32) {
    return undefined
  }

  const header = Uint8Array.from(atob(base64.slice(0, 32)), c => c.charCodeAt(0))
  const view = new DataView(header.buffer)
  const size = { width: view.getUint32(16), height: view.getUint32(20) }

  return size.width > 0 && size.height > 0 ? size : undefined
}

/** The box of cells that keeps a picture's shape, never larger than life. */
export const boxOf = (
  picture: Size,
  room: number,
  cell: Size = DEFAULT_CELL,
): { columns: number; rows: number } => {
  const columns = picture.width / cell.width
  const rows = picture.height / cell.height
  const widest = Math.max(1, Math.min(room, MAX_COLUMNS))
  const scale = Math.min(1, widest / columns, MAX_ROWS / rows)

  return {
    columns: Math.max(1, Math.round(columns * scale)),
    rows: Math.max(1, Math.round(rows * scale)),
  }
}
