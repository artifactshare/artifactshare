import { defineConfig } from 'tsdown'

export default defineConfig({
  clean: true,
  dts: true,
  entry: ['src/*.ts', 'src/*.tsx'],
  format: ['esm'],
  outExtensions: () => ({ js: '.js' }),
  platform: 'neutral',
  unbundle: true,
})
