# Public images

| Path | Used for |
|------|----------|
| `spi-logo.png` | **In-app UI** - landing header, BrandLogo, auth, nav |
| `../favicon-48.png` (etc.) | **Browser tab + Google Search favicon** - generated from `assets/icon.png` via `npm run icons` |
| `student-padel-ireland-logo.png` | **Google / schema.org** official logo (SEO filename) |
| `student-padel-ireland-logo.jpg` | JPEG copy of the official logo |
| `student-padel-ireland-og.jpg` | Open Graph / Twitter - official logo only on green (1200×630) |
| `og-default.jpg` | Same as OG image (legacy filename kept for caches) |
| `heroes/hero-poster.webp` | Hero video poster / reduced-motion fallback |
| `gallery-1.jpg` | Feature video poster |
| `../videos/hero.mp4` | Full-bleed hero background video |
| `../videos/feature.mp4` | How-it-works feature video |

Hero background loops muted; poster shows until playback starts (and for reduced motion).
Feature video plays muted when scrolled into view.
