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
  heldIn,
  imagesIn,
  linkedImages,
  MAX_PICTURES,
  nameOf,
  pngSize,
  TREE_BYTES,
  typedPath,
} from './pictures'
import type { Format, Held, Size } from './pictures'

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

/**
 * A PNG of the whole image (standard input as base64, or the file $2) onto the
 * clipboard. The PNG is made first, so a failure leaves the clipboard as it
 * was. wl-copy and xclip stay behind to serve the paste: their output is closed
 * so that nothing waits on them.
 */
const COPY = `
png=$(mktemp) || exit 1
trap 'rm -f "$png"' EXIT
bytes() { if [ -n "$2" ]; then cat -- "$2"; else base64 -d; fi; }

if [ "$1" = png ]; then
  bytes "$@" > "$png" || exit 1
else
  im=$(command -v magick || command -v convert) ||
    { echo 'ImageMagick is not installed' >&2; exit 1; }
  bytes "$@" | "$im" "$1:-[0]" -auto-orient png:- > "$png" || exit 1
fi
[ -s "$png" ] || { echo 'the image is empty' >&2; exit 1; }

if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null 2>&1; then
  wl-copy --type image/png < "$png" >/dev/null 2>&1
elif command -v osascript >/dev/null 2>&1; then
  osascript -e 'on run {f}' \\
    -e 'set the clipboard to (read (POSIX file f) as «class PNGf»)' \\
    -e 'end run' "$png" >/dev/null
elif [ -n "$DISPLAY" ] && command -v xclip >/dev/null 2>&1; then
  xclip -selection clipboard -t image/png -i "$png" >/dev/null 2>&1
else
  echo 'no clipboard tool: install wl-clipboard (Wayland) or xclip (X11)' >&2
  exit 1
fi || { echo 'the clipboard tool failed' >&2; exit 1; }
`

const HINT = `# Inline images
The user's terminal shows images inline. To show the user a local image file (a plot, a screenshot, a diagram), put a Markdown image with its absolute path in your reply, outside any code block: ![what it shows](/absolute/path.png). PNG, JPEG, GIF and WebP work; remote URLs are not loaded. An image you open with Read is already shown to the user. The user can type /copy-image to put the newest image on their clipboard.`

/** Pictures already made, newest last; a redraw (each scroll is one) reuses them. */
const pictures = new Map<string, Promise<Picture>>()

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'copy-image',
      description: 'Copy an image from the conversation to the clipboard',
      argumentHint: '[n | path]',
      immediate: true,
      isTerminalOnly: true,
    })

    return next(e)
  })

  on('command.run', { command: 'copy-image' }, async ($, e) => ({
    text: await copied($, e.args.trim()),
    isTextDisplayOnly: true as const,
  }))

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

/** Puts the image asked for on the clipboard, and says in a line how it went. */
const copied = async ($: EngineInterface, asked: string): Promise<string> => {
  const held = await heldOf($, asked)

  if ('problem' in held) {
    return held.problem
  }

  const path =
    held.path === undefined ? undefined : await underHome($, held.path)
  const onDisk = path === undefined ? undefined : await formatAt($, path)
  const format = onDisk ?? formatOf(held.base64 ?? '')

  if (format === undefined) {
    return path === undefined
      ? `${held.name} is not a PNG, JPEG, GIF or WebP.`
      : `No PNG, JPEG, GIF or WebP at ${path}.`
  }

  const file = onDisk === undefined ? '' : (path ?? '')
  const { exitCode, stderr } = await $.process
    .run(['sh', '-c', COPY, 'sh', format, file], {
      stdin: onDisk === undefined ? held.base64 : '',
      timeoutMs: 30_000,
    })
    .catch((error: unknown) => ({
      exitCode: 1,
      stderr: error instanceof Error ? error.message : String(error),
    }))

  return exitCode === 0
    ? `Copied ${held.name} to the clipboard.`
    : `Could not copy ${held.name}: ${stderr.trim().split('\n')[0] || `exit ${exitCode}`}`
}

/** The image `/copy-image` names: a file, or the nth newest of the conversation. */
const heldOf = async (
  $: EngineInterface,
  asked: string,
): Promise<Held | { problem: string }> => {
  if (asked !== '' && !/^\d+$/.test(asked)) {
    const path = typedPath(asked)

    return { name: path.split('/').pop() || path, path }
  }

  const held = heldIn(await $.session.messages())
  const nth = Number(asked || 1)

  if (held.length === 0) {
    return { problem: 'No image in this conversation to copy.' }
  }

  return (
    (nth > 0 ? held.at(-nth) : undefined) ?? {
      problem: `No image ${nth}: this conversation has ${held.length}, 1 the newest.`,
    }
  )
}

/** What the file at `path` is by its first bytes; undefined for none or no image. */
const formatAt = async (
  $: EngineInterface,
  path: string,
): Promise<Format | undefined> => {
  const stat = await $.fs.stat(path).catch(() => undefined)

  if (stat?.kind !== 'file') {
    return undefined
  }

  const head = await $.fs.read(path, { as: 'bytes', offset: 0, length: 24 })

  return formatOf(head.base64)
}
