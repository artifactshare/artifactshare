import {
  settingsContrastCapture,
  settingsContrastReport,
} from './app/test/settings-contrast-browser-command'
import { previewSecurity } from './app/test/preview-security-browser-command'
import {
  reproHold,
  reproHoldDelay,
} from './app/test/repro-hold-browser-command'
import { usercontentDelivery } from './app/test/usercontent-browser-command'
import {
  sandboxHashDocument,
  sandboxHashDocumentLoads,
} from './app/test/sandbox-hash-browser-command'
import { cspDiagnostic } from './app/test/csp-diagnostic-browser-command'
import { pdfViewerScenario } from './app/test/pdf-viewer-browser-command'
import { videoViewerScenario } from './app/test/video-viewer-browser-command'
import { closeSandboxWorkers } from './app/test/sandbox-harness'
import { buildPublicWorkers } from './app/test/public-worker-builds'
import {
  staticSiteExtensions,
  staticSiteXmlEmbedding,
  staticSiteWasm,
} from './app/test/static-site-wasm-browser-command'
import {
  setMermaidColorScheme,
  setReducedMotion,
} from './app/test/mermaid-browser-command'
import { selectAnchorText } from './app/test/anchor-browser-command'
import { settingsRouteTree } from './app/test/settings-routes-browser-command'
import { anchorLifecycleScenario } from './app/test/anchor-clock-browser-command'
import {
  staticSiteCommentSite,
  staticSiteFrame,
} from './app/test/static-site-comment-browser-command'
import {
  projectPlacementDestinations,
  projectPlacementCandidates,
} from './app/test/project-placement-browser-command'
import { playwright } from '@vitest/browser-playwright'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vitest/config'
import { resolveAlias } from './resolve-alias.js'
import BrowserDurationSequencer from './app/test/browser-shard-sequencer'

const WORKER_MODULES: Record<string, string> = {
  'cloudflare:workers':
    'export const env = {}; export const waitUntil = () => {}',
  'node:async_hooks':
    'export class AsyncLocalStorage { run(_store, callback) { return callback() } getStore() {} }',
}

export default defineConfig({
  cacheDir: 'node_modules/.vite-browser-behavior',
  optimizeDeps: {
    // Late discovery of shared React/UI chunks can reload a running test and
    // split its hook state. Keep these dependencies in the initial bundle.
    include: [
      '@conform-to/react/future',
      '@conform-to/zod/v4/future',
      '@mermaid-js/layout-elk',
      '@mermaid-js/plugin-hand-drawn',
      '@mozilla/readability',
      'axe-core',
      '@phosphor-icons/react',
      'class-variance-authority',
      '@artifactshare/ui > clsx',
      'dompurify',
      'mermaid',
      'radix-ui',
      'react',
      'react-dom',
      'react-dom/client',
      'react-dom/server',
      'react/jsx-dev-runtime',
      'react/jsx-runtime',
      'react-router',
      'sonner',
      'stripe',
      '@artifactshare/ui > tailwind-merge',
      'turndown',
    ],
  },
  resolve: { alias: resolveAlias },
  plugins: [
    tailwindcss(),
    {
      name: 'browser-behavior-worker-modules',
      enforce: 'pre',
      resolveId(id) {
        return Object.hasOwn(WORKER_MODULES, id) ? `\0${id}` : null
      },
      load(id) {
        return WORKER_MODULES[id.slice(1)] ?? null
      },
    },
    {
      name: 'build-public-workers',
      configureVitest: buildPublicWorkers,
    },
    {
      name: 'close-sandbox-workers',
      configureVitest({ vitest }) {
        vitest.onClose(closeSandboxWorkers)
      },
    },
  ],
  test: {
    fileParallelism: false,
    sequence: { sequencer: BrowserDurationSequencer },
    include: ['app/**/*.behavior.browser.test.tsx'],
    api: { host: '127.0.0.1' },
    browser: {
      enabled: true,
      provider: playwright({ contextOptions: { locale: 'en-US' } }),
      commands: {
        settingsContrastCapture,
        settingsContrastReport,
        settingsRouteTree,
        previewSecurity,
        reproHoldDelay,
        reproHold,
        usercontentDelivery,
        projectPlacementDestinations,
        projectPlacementCandidates,
        selectAnchorText,
        anchorLifecycleScenario,
        staticSiteCommentSite,
        staticSiteFrame,
        setMermaidColorScheme,
        setReducedMotion,
        staticSiteWasm,
        staticSiteExtensions,
        staticSiteXmlEmbedding,
        cspDiagnostic,
        pdfViewerScenario,
        videoViewerScenario,
        sandboxHashDocument,
        sandboxHashDocumentLoads,
      },
      headless: true,
      instances: [
        {
          browser: 'chromium',
          // A sandboxed agent cannot start Chromium, so it can reach one that
          // runs outside the sandbox.
          ...(process.env.PLAYWRIGHT_WS
            ? {
                provider: playwright({
                  connectOptions: { wsEndpoint: process.env.PLAYWRIGHT_WS },
                  contextOptions: { locale: 'en-US' },
                }),
              }
            : {}),
        },
        {
          browser: 'firefox',
          provider: playwright({
            contextOptions: { locale: 'en-US' },
            launchOptions: {
              firefoxUserPrefs: {
                'network.cookie.cookieBehavior': 5,
                'network.cookie.cookieBehavior.pbmode': 5,
              },
            },
          }),
          include: [
            'app/routes/_protected/settings/_content/billing-states.behavior.browser.test.tsx',
            'app/routes/_protected/settings/_content/bots.behavior.browser.test.tsx',
            'app/routes/_protected/settings/cli-sessions.behavior.browser.test.tsx',
            'app/lib/usercontent-delivery.behavior.browser.test.tsx',
            'app/lib/*anchor*.behavior.browser.test.tsx',
            'app/lib/csp-reporter.behavior.browser.test.tsx',
            'app/lib/pdf-viewer.behavior.browser.test.tsx',
            'app/lib/video-viewer.behavior.browser.test.tsx',
            'app/lib/preview-security.behavior.browser.test.tsx',
            'app/routes/comment-frame-recovery.behavior.browser.test.tsx',
            'app/routes/comment-session.behavior.browser.test.tsx',
            'app/routes/pdf-page-comments.behavior.browser.test.tsx',
            'app/routes/sandbox-frame-recovery.behavior.browser.test.tsx',
            'app/routes/a.$id/viewer-revisit.behavior.browser.test.tsx',
            'app/routes/a.$id/hash-sync.behavior.browser.test.tsx',
            'app/routes/a.$id/+components/comment-submit-shortcut.behavior.browser.test.tsx',
          ],
        },
        {
          browser: 'webkit',
          include: [
            'app/routes/_home/upload-artifact-dialog.behavior.browser.test.tsx',
            'app/lib/rich-text-markdown.behavior.browser.test.tsx',
            'app/routes/_protected/settings/_content/billing-states.behavior.browser.test.tsx',
            'app/routes/_protected/settings/_content/bots.behavior.browser.test.tsx',
            'app/lib/usercontent-delivery.behavior.browser.test.tsx',
            'app/lib/*anchor*.behavior.browser.test.tsx',
            'app/lib/csp-reporter.behavior.browser.test.tsx',
            'app/lib/pdf-viewer.behavior.browser.test.tsx',
            'app/lib/video-viewer.behavior.browser.test.tsx',
            'app/lib/preview-security.behavior.browser.test.tsx',
            'app/routes/comment-frame-recovery.behavior.browser.test.tsx',
            'app/routes/comment-session.behavior.browser.test.tsx',
            'app/routes/pdf-page-comments.behavior.browser.test.tsx',
            'app/routes/sandbox-frame-recovery.behavior.browser.test.tsx',
            'app/routes/a.$id/viewer-revisit.behavior.browser.test.tsx',
            'app/routes/a.$id/hash-sync.behavior.browser.test.tsx',
            'app/routes/a.$id/+components/comment-submit-shortcut.behavior.browser.test.tsx',
          ],
        },
      ],
    },
  },
})
