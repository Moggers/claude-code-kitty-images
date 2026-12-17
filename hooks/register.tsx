import type {
  Elements,
  EngineInterface,
  ImageProps,
  Register,
  RenderNode,
} from 'claude-code'

import {
  boxOf,
  byteLength,
  formatOf,
  imagesIn,
  linkedImages,
  MAX_PICTURES,
  pngSize,
  TREE_BYTES,
} from './pictures'
import type { Size } from './pictures'

type Picture = { png: string; size: Size } | { problem: string }
type Source = { base64: string } | { path: string }
type Wanted = { key: string; alt: string; source: Source }
type Drawing = ImageProps | { note: string }

const CACHED_PICTURES = 32
const INDENT = 2

/**
 * Image bytes in (standard input as base64, or the file $3), a small PNG out as
 * base64. The format is named, so ImageMagick never picks a decoder by itself,
 * and only the first frame is read.
 */
const CONVERT = `
im=$(command -v magick || command -v convert) || exit 127
if [ -n "$3" ]; then cat -- "$3"; else base64 -d; fi |
  "$im" "$1:-[0]" -auto-orient -thumbnail "$2" -depth 8 -strip png:- |
  base64 | tr -d '\\n'
`

const HINT = `# Inline images
The user's terminal shows images inline. To show the user a local image file (a plot, a screenshot, a diagram), put a Markdown image with its absolute path in your reply, outside any code block: ![what it shows](/absolute/path.png). PNG, JPEG, GIF and WebP work; remote URLs are not loaded. An image you open with Read is already shown to the user.`

/** Pictures already made, newest last; a redraw (each scroll is one) reuses them. */
const pictures = new Map<string, Promise<Picture>>()

export const register: Register = on => {
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const isShown = e.surfaces.includes('terminal') && (await canDraw($))

    return isShown
      ? {
          sections: [
            ...composed.sections,
            { id: 'kitty-images:hint', text: HINT, scope: 'session' as const },
          ],
        }
      : composed
  })

  on(
    'ui.render',
    { component: 'ToolUse', surface: 'terminal' },
    async ($, e, next) => {
      const wanted = wantedOf([e.props])

      if (wanted.length === 0 || !(await canDraw($))) {
        return next(e)
      }

      const drawings = await drawingsOf($, wanted, e.viewport?.columns)

      return withPictures($.ui.resolve(e), await next(e), drawings)
    },
  )

  // Reads fold into one line. Unfolded, each call is a ToolUse row, drawn above.
  on(
    'ui.render',
    { component: 'ToolGroup', surface: 'terminal' },
    async ($, e, next) => {
      const wanted = e.props.isExpanded ? [] : wantedOf(e.props.calls)

      if (wanted.length === 0 || !(await canDraw($))) {
        return next(e)
      }

      const drawings = await drawingsOf($, wanted, e.viewport?.columns)

      return withPictures($.ui.resolve(e), await next(e), drawings)
    },
  )

  on(
    'ui.render',
    {
      component: 'AssistantMessage',
      surface: 'terminal',
      props: { text: /!\[[^\]]*\]\(/ },
    },
    async ($, e, next) => {
      const links = linkedImages(e.props.text)

      if (links.length === 0 || !(await canDraw($))) {
        return next(e)
      }

      const wanted = await linkedOf($, links)
      const drawings = await drawingsOf($, wanted, e.viewport?.columns)

      return withPictures($.ui.resolve(e), await next(e), drawings)
    },
  )
}

/** The row as the engine draws it, the pictures indented beneath. */
const withPictures = (
  { Box, Image, Text }: Elements['terminal'],
  row: RenderNode,
  drawings: readonly Drawing[],
) => (
  <Box flexDirection="column">
    {row}
    <Box flexDirection="column" paddingLeft={INDENT}>
      {drawings.map(it =>
        'note' in it ? <Text dimColor>{it.note}</Text> : <Image {...it} />,
      )}
    </Box>
  </Box>
)

const drawingsOf = async (
  $: EngineInterface,
  wanted: readonly Wanted[],
  viewportColumns = 80,
): Promise<Drawing[]> => {
  const shown = wanted.slice(0, MAX_PICTURES)
  const cell = await $.state
    .get({ plugin: 'engine', key: 'cellPixels' } as const)
    .then(({ value }) => value, () => undefined)
  const drawings = await Promise.all(
    shown.map(async (one): Promise<Drawing> => {
      const picture = await pictureOf($, one, shown.length)

      return 'problem' in picture
        ? { note: `${one.alt}: not shown, ${picture.problem}` }
        : {
            source: { png: picture.png },
            alt: one.alt,
            ...boxOf(picture.size, viewportColumns - INDENT * 2, cell),
          }
    }),
  )
  const left = wanted.length - shown.length

  return left > 0 ? [...drawings, { note: `+${left} more images` }] : drawings
}

const pictureOf = (
  $: EngineInterface,
  { key, source }: Wanted,
  share: number,
): Promise<Picture> => {
  const id = `${share} ${key}`
  const known = pictures.get(id)

  if (known !== undefined) {
    return known
  }

  const made = load($, source, share).catch((error: unknown) => ({
    problem: error instanceof Error ? error.message : String(error),
  }))
  pictures.set(id, made)

  for (const oldest of pictures.keys()) {
    if (pictures.size <= CACHED_PICTURES) break
    pictures.delete(oldest)
  }

  return made
}

/** A reply's links, each keyed by the file as it stands, so an edit redraws. */
const linkedOf = (
  $: EngineInterface,
  links: readonly { alt: string; path: string }[],
): Promise<Wanted[]> =>
  Promise.all(
    links.map(async ({ alt, path: written }) => {
      const path = await underHome($, written)
      const stat = await $.fs.stat(path).catch(() => undefined)

      return {
        key: `${stat?.mtimeMs ?? 0} ${stat?.size ?? 0} ${path}`,
        alt: alt || written,
        source: { path },
      }
    }),
  )

type Call = {
  tool_use_id?: string
  tool: string
  input: unknown
  output?: unknown
}

/** The images that finished calls hold, each under a key of its own. */
const wantedOf = (calls: readonly Call[]): Wanted[] =>
  calls.flatMap(call =>
    imagesIn(call.output).map((base64, index) => ({
      key: `${call.tool_use_id ?? base64.slice(-64)} ${index} ${base64.length}`,
      alt: nameOf(call),
      source: { base64 },
    })),
  )

const nameOf = ({ tool, input }: Call): string => {
  const path =
    typeof input === 'object' && input !== null && 'file_path' in input
      ? String(input.file_path)
      : ''

  return path.split('/').pop() || `image from ${tool}`
}

/**
 * Whether this terminal draws an Image. Elsewhere the engine puts the `alt` in
 * its place, which would add a line under every row and no picture.
 */
const canDraw = async ($: EngineInterface): Promise<boolean> => {
  const [term, program, kitty, ghostty] = await Promise.all([
    $.env.get('TERM'),
    $.env.get('TERM_PROGRAM'),
    $.env.get('KITTY_WINDOW_ID'),
    $.env.get('GHOSTTY_RESOURCES_DIR'),
  ])

  return (
    /kitty|ghostty/i.test(term ?? '') ||
    /^(ghostty|iTerm\.app)$/i.test(program ?? '') ||
    Boolean(kitty) ||
    Boolean(ghostty)
  )
}

const underHome = async ($: EngineInterface, path: string): Promise<string> =>
  path.startsWith('~/')
    ? `${(await $.env.get('HOME')) ?? '~'}${path.slice(1)}`
    : path

/** A PNG that fits its share of the tree's bytes, converted where it must be. */
const load = async (
  $: EngineInterface,
  source: Source,
  share: number,
): Promise<Picture> => {
  const room = Math.floor(TREE_BYTES / share)
  let head: string
  let size: number

  if ('path' in source) {
    const stat = await $.fs.stat(source.path).catch(() => undefined)

    if (stat?.kind !== 'file') {
      return { problem: `no file at ${source.path}` }
    }

    const start = await $.fs.read(source.path, {
      as: 'bytes',
      offset: 0,
      length: 24,
    })
    head = start.base64
    size = stat.size
  } else {
    head = source.base64
    size = byteLength(source.base64)
  }

  const format = formatOf(head)

  if (format === undefined) {
    return { problem: 'not a PNG, JPEG, GIF or WebP' }
  }

  if (format === 'png' && size <= room) {
    const png =
      'path' in source
        ? (await $.fs.read(source.path, { as: 'bytes' })).base64
        : source.base64
    const pixels = pngSize(png)

    return pixels === undefined
      ? { problem: 'the PNG is damaged' }
      : { png, size: pixels }
  }

  // At 3 bytes a pixel this side fits the share even where nothing compresses.
  const side = Math.floor(800 / Math.sqrt(share))
  const { stdout } = await $.process.run(
    [
      'sh',
      '-c',
      CONVERT,
      'sh',
      format,
      `${side}x${side}>`,
      'path' in source ? source.path : '',
    ],
    { stdin: 'path' in source ? '' : source.base64, timeoutMs: 15_000 },
  )
  const pixels = pngSize(stdout)

  if (pixels === undefined) {
    return {
      problem: `could not convert the ${format.toUpperCase()} (needs ImageMagick)`,
    }
  }

  return byteLength(stdout) > room
    ? { problem: 'too large' }
    : { png: stdout, size: pixels }
}
