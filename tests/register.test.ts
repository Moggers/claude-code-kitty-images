import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

/** A red 400 by 200 PNG: 40 columns by 10 rows of 10 by 20 pixel cells. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAZAAAADICAIAAABJdyC1AAACp0lEQVR42u3UQQ0AIBDAMMC/58MCP7KkVbDX9iyAhvM7AOCVYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZBgWkGFYQIZhARmGBWQYFpBhWECGYQEZhgVkGBaQYVhAhmEBGYYFZFyxKgKPC/k5dwAAAABJRU5ErkJggg=='
const GHOSTTY = { TERM: 'xterm-ghostty', HOME: '/home/me' }

const readResult = (base64: string, type = 'image/png') => ({
  type: 'image',
  file: { base64, type, originalSize: 1 },
})
const call = (output: unknown, id = 't1') => ({
  tool_use_id: id,
  tool: 'Read',
  input: { file_path: '/work/plot.png' },
  isRunning: false,
  isErrored: false,
  isInterrupted: false,
  output,
})
const toolRow = (output: unknown, id = 't1') =>
  ({
    plugin: 'kitty-images',
    surface: 'terminal',
    component: 'ToolUse',
    requestId: id,
    viewport: { columns: 100, rows: 50 },
    props: call(output, id),
  }) as const
const reply = (text: string) =>
  ({
    plugin: 'kitty-images',
    surface: 'terminal',
    component: 'AssistantMessage',
    viewport: { columns: 100, rows: 50 },
    props: { text, isFirstOfReply: true },
  }) as const

/** One PNG on disk at `path`; every other path is missing. */
const disk = (on: On, path: string) => {
  on('fs.stat', (_, e) => {
    if (e.path !== path) throw new Error('fs.stat failed: ENOENT')
    return { value: { kind: 'file', size: 300, mtimeMs: 1, isLink: false } }
  })
  on('fs.read', () => ({ value: { base64: PNG } }))
}

/** `/copy-image args`, as typed at the prompt: what it printed. */
const copyImage = async ($: Engine, args = '') => {
  const { text } = await $.command.run({
    command: 'copy-image',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 100 },
  })

  return text
}

/** The clipboard script, mocked: what each run of it was handed. */
const clipboard = (on: On, exitCode = 0, stderr = '') => {
  const runs: { format?: string; path?: string; stdin?: string }[] = []
  on('process.run', (_, e) => {
    runs.push({ format: e.argv[4], path: e.argv[5], stdin: e.init?.stdin })

    return {
      value: {
        exitCode,
        stdout: '',
        stderr,
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  return runs
}

/** A conversation: Claude read /work/plot.png, then linked ~/a b.png. */
const conversation = (on: On) =>
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'show me', toolUses: [] },
      {
        role: 'assistant',
        text: '',
        toolUses: [
          {
            tool_use_id: 't1',
            tool: 'Read',
            input: { file_path: '/work/plot.png' },
            result: readResult(PNG),
          },
        ],
      },
      { role: 'assistant', text: 'Here:\n\n![p95](~/a%20b.png)', toolUses: [] },
    ],
  }))

describe('register', () => {
  test('an image Read is drawn under its row, in proportion', async ($, on) => {
    mock.env(on, GHOSTTY)
    const ui = await $.ui.mount(toolRow(readResult(PNG)))
    const image = await ui.find({ type: 'Image' })

    expect(image?.props.source).toEqual({ png: PNG })
    expect(image?.props.columns).toBe(40)
    expect(image?.props.rows).toBe(10)
    expect(image?.props.alt).toBe('plot.png')
    await ui.unmount()
  })

  test('MCP and API image blocks are drawn', async ($, on) => {
    mock.env(on, GHOSTTY)
    const blocks = [
      { type: 'text', text: 'shot' },
      { type: 'image', data: PNG, mimeType: 'image/png' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
    ]
    const ui = await $.ui.mount(toolRow(blocks, 't2'))

    expect(await ui.findAll({ type: 'Image' })).toHaveLength(2)
    await ui.unmount()
  })

  test('a folded group draws its images, an unfolded one leaves them to the rows', async ($, on) => {
    mock.env(on, GHOSTTY)
    for (const isExpanded of [false, true]) {
      const ui = await $.ui.mount({
        plugin: 'kitty-images',
        surface: 'terminal',
        component: 'ToolGroup',
        viewport: { columns: 100, rows: 50 },
        props: {
          calls: [call(readResult(PNG), 'a'), call({ type: 'text' }, 'b')],
          isActive: false,
          isExpanded,
        },
      })

      expect(await ui.findAll({ type: 'Image' })).toHaveLength(isExpanded ? 0 : 1)
      await ui.unmount()
    }
  })

  test('a JPEG is converted, once for all its redraws', async ($, on) => {
    mock.env(on, GHOSTTY)
    const formats: unknown[] = []
    on('process.run', (_, e) => {
      formats.push(e.argv[4])
      return {
        value: {
          exitCode: 0,
          stdout: PNG,
          stderr: '',
          isStdoutTruncated: false,
          isStderrTruncated: false,
        },
      }
    })
    const ui = await $.ui.mount(toolRow(readResult('/9j/AAAA', 'image/jpeg'), 't3'))
    await ui.redraw()

    expect(await ui.find({ type: 'Image' })).toBeDefined()
    expect(formats).toEqual(['jpeg'])
    await ui.unmount()
  })

  test('with no converter the row says why', async ($, on) => {
    mock.env(on, GHOSTTY)
    on('process.run', () => ({
      value: {
        exitCode: 127,
        stdout: '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }))
    const ui = await $.ui.mount(toolRow(readResult('/9j/BBBB', 'image/jpeg'), 't4'))

    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /ImageMagick/ }))?.text).toContain('plot.png')
    await ui.unmount()
  })

  test('a local image in a reply is drawn, ~ included', async ($, on) => {
    mock.env(on, GHOSTTY)
    disk(on, '/home/me/a b.png')
    const ui = await $.ui.mount(reply('Here:\n\n![p95](~/a%20b.png)'))

    expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('p95')
    await ui.unmount()
  })

  test('a remote or quoted image is left alone, with no file or network touched', async ($, on) => {
    // No fs, http or process hook here: a call to one throws.
    mock.env(on, GHOSTTY)
    for (const text of [
      '![x](https://example.com/x.png)',
      '![x](//host/x.png)',
      '`![x](/work/x.png)`',
      '```md\n![x](/work/x.png)\n```',
    ]) {
      const ui = await $.ui.mount(reply(text))

      expect(await ui.find({ type: 'Image' })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: /not shown/ })).toBeUndefined()
      await ui.unmount()
    }
  })

  test('a terminal with no graphics keeps its rows', async ($, on) => {
    mock.env(on, { TERM: 'xterm-256color' })
    const ui = await $.ui.mount(toolRow(readResult(PNG), 't5'))

    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    await ui.unmount()
  })

  test('/copy-image copies the newest image, from its file', async ($, on) => {
    mock.env(on, GHOSTTY)
    disk(on, '/home/me/a b.png')
    conversation(on)
    const runs = clipboard(on)
    const text = await copyImage($)

    expect(runs).toEqual([{ format: 'png', path: '/home/me/a b.png', stdin: '' }])
    expect(text).toBe('Copied a b.png to the clipboard.')
  })

  test('/copy-image 2 copies the one before, from the bytes Read stored when its file is gone', async ($, on) => {
    mock.env(on, GHOSTTY)
    disk(on, '/home/me/a b.png')
    conversation(on)
    const runs = clipboard(on)
    const text = await copyImage($, '2')

    expect(runs).toEqual([{ format: 'png', path: '', stdin: PNG }])
    expect(text).toBe('Copied plot.png to the clipboard.')
  })

  test('/copy-image takes a path, quoted or escaped', async ($, on) => {
    mock.env(on, GHOSTTY)
    disk(on, '/home/me/a b.png')
    const runs = clipboard(on)

    for (const args of ['"/home/me/a b.png"', "'~/a b.png'", '~/a\\ b.png']) {
      await copyImage($, args)
    }

    expect(runs.map(run => run.path)).toEqual(Array(3).fill('/home/me/a b.png'))
  })

  test('/copy-image with nothing to copy says so and runs nothing', async ($, on) => {
    // No process hook here: a run of the clipboard script throws.
    mock.env(on, GHOSTTY)
    disk(on, '/home/me/a b.png')
    conversation(on)

    for (const [args, said] of [
      ['3', /^No image 3: this conversation has 2/],
      ['0', /^No image 0/],
      ['/work/missing.png', /^No PNG, JPEG, GIF or WebP at \/work\/missing\.png/],
    ] as const) {
      expect(await copyImage($, args)).toMatch(said)
    }
  })

  test('/copy-image says why when the clipboard tool fails', async ($, on) => {
    mock.env(on, GHOSTTY)
    disk(on, '/home/me/a b.png')
    conversation(on)
    clipboard(on, 1, 'no clipboard tool: install wl-clipboard\nmore')
    const text = await copyImage($)

    expect(text).toBe('Could not copy a b.png: no clipboard tool: install wl-clipboard')
  })
})
