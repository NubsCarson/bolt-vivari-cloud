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
| `background` | oklch(0.985 0 0) | oklch(0.115 0 0) |
| `foreground` | oklch(0.185 0 0) | oklch(0.955 0 0) |
| `card` | oklch(1 0 0) | oklch(0.165 0 0) |
| `card-foreground` | oklch(0.185 0 0) | oklch(0.955 0 0) |
| `popover` | oklch(1 0 0) | oklch(0.185 0 0) |
| `popover-foreground` | oklch(0.185 0 0) | oklch(0.955 0 0) |
| `primary` | oklch(0.185 0 0) | oklch(0.96 0 0) |
| `primary-foreground` | oklch(0.985 0 0) | oklch(0.115 0 0) |
| `secondary` | oklch(0.96 0 0) | oklch(0.21 0 0) |
| `secondary-foreground` | oklch(0.185 0 0) | oklch(0.955 0 0) |
| `muted` | oklch(0.96 0 0) | oklch(0.205 0 0) |
| `muted-foreground` | oklch(0.45 0 0) | oklch(0.715 0 0) |
| `accent` | oklch(0.935 0 0) | oklch(0.245 0 0) |
| `accent-foreground` | oklch(0.185 0 0) | oklch(0.955 0 0) |
| `destructive` | oklch(0.55 0.21 27) | oklch(0.71 0.17 22) |
| `destructive-foreground` | oklch(0.985 0 0) | oklch(0.115 0 0) |
| `border` | oklch(0.905 0 0) | oklch(0.245 0 0) |
| `input` | oklch(0.62 0 0) | oklch(0.54 0 0) |
| `ring` | oklch(0.42 0 0) | oklch(0.76 0 0) |
| `ok` | oklch(0.51 0.145 148) | oklch(0.79 0.17 148) |
| `warn` | oklch(0.54 0.14 60) | oklch(0.82 0.14 82) |
| `info` | oklch(0.50 0.12 240) | oklch(0.80 0.11 230) |

| Token | Value |
| --- | --- |
| `radius` | 0.75rem |
| `font.sans` | Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif |
| `font.mono` | "Fira Code", "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace |
| `shadow.sm` | 0 1px 2px oklch(0 0 0 / 0.05) |
| `shadow.md` | 0 8px 24px oklch(0 0 0 / 0.12) |
| `shadow.lg` | 0 20px 48px oklch(0 0 0 / 0.24) |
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
