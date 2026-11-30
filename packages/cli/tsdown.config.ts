import { defineConfig } from 'tsdown'

export default defineConfig({
  deps: {
    alwaysBundle: [
      /^@artifactshare\/viewer-kit\//,
      '@artifactshare/contract',
      'ts-pattern',
    ],
  },
  clean: true,
  dts: true,
  entry: ['src/index.ts', 'src/cli.ts', 'src/cursor-acp-entry.ts'],
  format: ['esm'],
  outExtensions: () => ({ js: '.js' }),
  platform: 'node',
})
