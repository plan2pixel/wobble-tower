# Wobble Tower

A crane swings odd-shaped blocks over the top of the screen. Tap to drop them and build the tallest tower you can before it topples.

![Wobble Tower](docs/screenshot.png)

## How to play

- Tap, click, or press Space or ↓ to drop the block hanging from the crane.
- Blocks come in seven shapes: bricks, cubes, long planks, pillars, L shapes, T shapes and wedges.
- The tower is real physics, so it sways, settles and sometimes falls.
- **Classic:** lose 3 blocks off the edge and it's over. The crane speeds up as you go.
- **Calm:** a slower crane and no lives. You get 25 blocks to build with.
- A dashed gold line marks your best height. The sky gets darker the higher you build.
- Press the pause button, P or Esc to pause. The game also pauses when you switch tabs.

## How it's made

- TypeScript and an HTML canvas, built with [Vite](https://vite.dev).
- Physics by [Planck.js](https://piqnt.com/planck.js/), a JavaScript port of Box2D, which keeps stacks steadier than most web physics engines.
- Sounds are made in code with the Web Audio API. Best heights are saved with `localStorage`.
- Made with AI (Claude) for [Tinkerbin](https://tinkerbin.co.uk).

## Licence

MIT
