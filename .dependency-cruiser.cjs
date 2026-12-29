module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment:
        'Runtime imports form no cycles, so module load order stays defined.',
      severity: 'error',
      from: {},
      to: {
        circular: true,
        viaOnly: { dependencyTypesNot: ['type-only', 'type-import'] },
      },
    },
    {
      name: 'lib-to-higher',
      comment:
        'lib/ stays a leaf that services, routes, components, and modules build on.',
      severity: 'error',
      from: { path: '^apps/web/app/lib/' },
      to: { path: '^apps/web/app/(services|routes|components|modules)/' },
    },
    {
      name: 'services-to-ui',
      comment: 'Services stay independent of routes, components, and hooks.',
      severity: 'error',
      from: { path: '^apps/web/app/services/' },
      to: { path: '^apps/web/app/(routes|components|hooks)/' },
    },
    {
      name: 'components-to-routes',
      comment:
        'Components stay reusable across routes and never reach into a route module.',
      severity: 'error',
      from: { path: '^apps/web/app/components/' },
      to: { path: '^apps/web/app/routes/' },
    },
    {
      name: 'modules-to-ui',
      comment:
        'Domain modules stay independent of routes, components, and hooks.',
      severity: 'error',
      from: { path: '^apps/web/app/modules/' },
      to: { path: '^apps/web/app/(routes|components|hooks)/' },
    },
    {
      name: 'ui-to-other-code',
      comment:
        'The shared UI package holds no app or domain code, so any app can use it.',
      severity: 'error',
      from: { path: '^packages/ui/' },
      to: { path: '^(apps/|packages/(?!ui/))' },
    },
    {
      name: 'cli-to-web',
      comment:
        'The CLI shares code with the web app only through packages, never apps/web.',
      severity: 'error',
      from: { path: '^packages/cli/' },
      to: { path: '^apps/web/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: {
      path: [
        'node_modules',
        '\\.(test|spec)\\.tsx?$',
        '/test/',
        'd1-tests',
        '\\.react-router',
        'dist/',
      ],
    },
    tsConfig: { fileName: 'apps/web/tsconfig.cloudflare.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.json'],
      conditionNames: ['import', 'require', 'node', 'default'],
      exportsFields: ['exports'],
    },
  },
}
