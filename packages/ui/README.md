# @artifactshare/ui

The React components, colors, type, and spacing that the apps in this
repository share. The apps read the sources in this directory, so the package
has no build and no release.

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
