# @artifactshare/ui

The React components, colors, type, and spacing that Artifact Share apps share.
`apps/web` uses the sources in this directory. Apps in other repositories
install the package from npm.

## Use it in another app

The app needs React 19 and Tailwind CSS 4.

```sh
pnpm add @artifactshare/ui @phosphor-icons/react sonner
```

```css
@import 'tailwindcss';
@import '@artifactshare/ui/styles.css';
```

```tsx
import { Button } from '@artifactshare/ui/button'
```

- Set `data-theme` on `<html>` to `light`, `dark`, or `system`.
- Each component is its own entry point, named after its file in `src/`.
- The components hold no text. Pass labels such as `closeLabel` in the app's
  language.
- `BrandMark` draws `/favicon.svg`, so serve the Artifact Share mark there.

## Release

`apps/web` always uses the current source, so a change here needs no release.
Raise `version` in `package.json` when another app needs the change. The merge
to main publishes that version (`.github/workflows/release-ui.yml`).
