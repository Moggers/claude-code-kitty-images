# kitty-images

A [Claude Code](https://claude.com/claude-code) mod that draws images inline in
the terminal transcript, using the
[kitty graphics protocol](https://sw.kovidgoyal.net/kitty/graphics-protocol/).

## What it draws

- **Images Claude links in a reply.** Ask Claude to show you an image and it
  writes `![what it shows](/absolute/path.png)`. The picture is drawn under the
  reply, and the file does not have to go into Claude's context first.
- **Images in tool results.** Files opened with Read, images returned by MCP
  tools (screenshots, for example), and image output from Bash, drawn under the
  tool's row.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install kitty-images --marketplace Moggers/claude-code-kitty-images
```

Answer `y` to add the marketplace, then pick a scope. The user scope loads the
mod in every session.

From a shell:

```
claude plugin install kitty-images --marketplace Moggers/claude-code-kitty-images
```

The mod adds a short note to the system prompt that tells Claude it can link
images. A conversation that was already open may not get the note until you start
a new one.

## Requirements

- kitty or Ghostty. iTerm2 3.5 or later should also work with fullscreen
  rendering. In any other terminal, the transcript looks the same as without the
  mod.
- [ImageMagick](https://imagemagick.org) and `sh`, for anything but a small PNG.
  Without them, PNGs up to 2 MiB are still drawn, and a dim line says why another
  image is not.

Tested with Claude Code 2.1.348 in Ghostty on Linux.

## Details

- **Formats:** PNG, JPEG, GIF (first frame) and WebP.
- **Size:** at most 80 columns by 24 rows, in proportion, and never enlarged.
- **Count:** up to 4 images under one row or reply.
- **Remote images:** a URL in a reply is never loaded, so drawing a reply makes no
  network request.
- **Not drawn:** images you paste into the prompt.

The limits are constants at the top of `hooks/pictures.ts`.

## Develop

```
claude --plugin-dir .
claude plugin validate .
claude plugin test .
```

## License

[MIT](LICENSE)
