# NoScroll Launch Video

Remotion source for [`docs/media/noscroll-launch.mp4`](../docs/media/noscroll-launch.mp4) and
[`docs/media/noscroll-launch.gif`](../docs/media/noscroll-launch.gif).

All on-screen copy, numbers, and commands are sourced strictly from [`facts.md`](facts.md).

## Re-render

```bash
cd video
pnpm install
pnpm run render
```

Generate the README GIF (960 px wide, 12 fps):

```bash
ffmpeg -y -i ../docs/media/noscroll-launch.mp4 \
  -vf "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3" \
  ../docs/media/noscroll-launch.gif
```
