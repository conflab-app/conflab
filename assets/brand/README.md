# Conflab brand

The mark is two overlapping speech bubbles with an ink outline. The dark overlap is the shared chat.

| Colour | Hex | Use |
|---|---|---|
| Blue | `#3453F5` (on dark: `#5B75FF`) | First bubble |
| Yellow | `#FFBF32` | Second bubble |
| Ink | `#181813` | Outline and overlap |
| Cream | `#FFFBF1` | App icon tile; on dark, a thin edge around the ink outline |

Wordmark: Inter SemiBold, tracking -2.5%, outlined to paths so no font is needed.

## Files

- `logo-light.svg`, `logo-dark.svg`: mark + wordmark for the page header.
- `wordmark-*.svg`, `mark.svg`, `mark-on-dark.svg`, `mark-mono-ink.svg`, `mark-mono-white.svg`.
- `favicon.svg` (switches colours with the browser's dark mode), `favicon.ico` (16/32/48), `png/web/apple-touch-icon.png`, `png/web/icon-192.png`, `png/web/icon-512.png`.
- `conflab.icns` and `png/macos/icon_*.png` (16 to 1024, Apple's 824px tile on a 1024 canvas).
- `conflab.ico` and `png/windows/icon_*.png` (16, 24, 32, 48, 64, 128, 256).
- `preview.png`: everything on one sheet.

## Using it in the page

```html
<link rel="icon" href="/brand/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/brand/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/brand/png/web/apple-touch-icon.png">
<picture>
  <source srcset="/brand/logo-dark.svg" media="(prefers-color-scheme: dark)">
  <img src="/brand/logo-light.svg" alt="Conflab" height="28">
</picture>
```

The desktop app uses `conflab.icns` (Mac) and `conflab.ico` (Windows).

## Regenerating

`node assets/brand/src/build.mjs` makes every file from the drawing at its top, and copies the ones the page and the desktop app use. It needs Google Chrome, Python with Pillow, and `npm ci` in `desktop/`. The page has the drawing too, as `#i-mark` in `public/index.html`.
