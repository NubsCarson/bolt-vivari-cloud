# Design system

One accent on quiet neutrals. Color carries meaning; position and weight carry hierarchy.

- **Surfaces.** `background` is the page, `card` a raised panel, `popover` anything floating. `muted` and
  `secondary` are quiet fills, `accent` the hover and selection fill.
- **Text.** `foreground` by default, `muted-foreground` for what matters less. Every `x-foreground` is
  the text color on `x`, and each pair meets WCAG AA in both themes.
- **Edges.** `border` divides and may be faint. `input` is the edge of a control (a field, a checkbox, an
  outlined button): it and the focus `ring` stand at least 3:1 off `background` and `card` in both
  themes (WCAG 1.4.11).
- **Meaning.** `primary` is the one accent: the main action, links, the focus `ring`. `destructive`,
  `ok`, `warn` and `info` are states, never decoration.
- **Shape.** One `radius`; `rounded-sm`, `-md`, `-lg` and `-xl` derive from it. Three shadows, by elevation.
- **Motion.** `fast` for hover and press, `base` for most changes, `slow` for entering and leaving.
- **Dark.** Follows the system; a `.dark` or `.light` class on an ancestor overrides it.

Name a value by its token (`bg-primary`, `var(--primary)`), never by its value. Where a literal color
is unavoidable, such as a chart series or third-party markup, say why on the line above:
`// eslint-disable-next-line design-system/no-literal-colors -- chart series`.

## Changing it

`tokens.json` is the source; the CSS in `generated/` and the table below are built from it. Nothing reads
this prose into tokens. To change the design, describe it, and have the change written as a list in a file:

```json
[{ "path": "color.light.primary", "value": "oklch(0.45 0.2 277)", "reason": "deeper accent" }]
```

- `pnpm exec spec tokens apply changes.json` refuses an unknown path, an invalid value or a
  pair below AA, and prints each token before and after.
- The same with `--write` updates `tokens.json`, the CSS and the table.
- `pnpm build` regenerates; `pnpm check` fails on invalid tokens, low contrast or a stale table.

<!-- tokens:start -->
| Color | Light | Dark |
| --- | --- | --- |
| `background` | oklch(0.985 0.002 264) | oklch(0.145 0.008 265) |
| `foreground` | oklch(0.185 0.01 264) | oklch(0.955 0.004 264) |
| `card` | oklch(1 0 0) | oklch(0.185 0.01 265) |
| `card-foreground` | oklch(0.185 0.01 264) | oklch(0.955 0.004 264) |
| `popover` | oklch(1 0 0) | oklch(0.195 0.011 265) |
| `popover-foreground` | oklch(0.185 0.01 264) | oklch(0.955 0.004 264) |
| `primary` | oklch(0.49 0.21 268) | oklch(0.71 0.165 268) |
| `primary-foreground` | oklch(1 0 0) | oklch(0.145 0.008 265) |
| `secondary` | oklch(0.955 0.005 264) | oklch(0.23 0.012 265) |
| `secondary-foreground` | oklch(0.185 0.01 264) | oklch(0.955 0.004 264) |
| `muted` | oklch(0.955 0.005 264) | oklch(0.225 0.011 265) |
| `muted-foreground` | oklch(0.49 0.016 264) | oklch(0.72 0.014 264) |
| `accent` | oklch(0.948 0.022 268) | oklch(0.255 0.048 268) |
| `accent-foreground` | oklch(0.185 0.01 264) | oklch(0.955 0.004 264) |
| `destructive` | oklch(0.55 0.215 27.3) | oklch(0.71 0.17 22.2) |
| `destructive-foreground` | oklch(1 0 0) | oklch(0.145 0.008 265) |
| `border` | oklch(0.91 0.006 264) | oklch(0.27 0.012 265) |
| `input` | oklch(0.6 0.014 264) | oklch(0.54 0.016 265) |
| `ring` | oklch(0.49 0.21 268) | oklch(0.71 0.165 268) |
| `ok` | oklch(0.51 0.145 152) | oklch(0.79 0.17 152) |
| `warn` | oklch(0.54 0.15 55) | oklch(0.83 0.16 84) |
| `info` | oklch(0.5 0.14 252) | oklch(0.8 0.11 252) |

| Token | Value |
| --- | --- |
| `radius` | 0.625rem |
| `font.sans` | ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif |
| `font.mono` | ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace |
| `shadow.sm` | 0 1px 2px oklch(0 0 0 / 0.06) |
| `shadow.md` | 0 6px 20px oklch(0 0 0 / 0.1) |
| `shadow.lg` | 0 16px 40px oklch(0 0 0 / 0.16) |
| `breakpoint.sm` | 40rem |
| `breakpoint.md` | 48rem |
| `breakpoint.lg` | 64rem |
| `breakpoint.xl` | 80rem |
| `safe.top` | max(env(safe-area-inset-top, 0px), var(--native-inset-top, 0px)) |
| `safe.bottom` | max(env(safe-area-inset-bottom, 0px), var(--native-inset-bottom, 0px)) |
| `safe.left` | max(env(safe-area-inset-left, 0px), var(--native-inset-left, 0px)) |
| `safe.right` | max(env(safe-area-inset-right, 0px), var(--native-inset-right, 0px)) |
| `duration.fast` | 100ms |
| `duration.base` | 160ms |
| `duration.slow` | 280ms |
| `ease.standard` | cubic-bezier(0.22, 1, 0.36, 1) |
<!-- tokens:end -->
