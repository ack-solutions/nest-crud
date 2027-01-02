import { defineConfig } from 'vitepress';

// Docs site for @ackplus/nest-crud. Deployed to GitHub Pages at
// https://ack-solutions.github.io/nest-crud/ (base must match the repo name).
export default defineConfig({
  title: 'nest-crud',
  description: 'Powerful CRUD for NestJS + TypeORM — @ackplus/nest-crud',
  base: '/nest-crud/',
  lastUpdated: true,
  cleanUrls: true,
  srcExclude: ['README.md', 'ROADMAP.md', 'ARCHITECTURE-PLAN.md', 'COMPATIBILITY-2.7.md'],
  themeConfig: {
    nav: [
      { text: 'Getting started', link: '/getting-started' },
      { text: 'Querying', link: '/querying' },
      {
        text: 'Packages',
        items: [
          { text: 'Overview', link: '/packages' },
          { text: '@ackplus/nest-crud (npm)', link: 'https://www.npmjs.com/package/@ackplus/nest-crud' },
          { text: '@ackplus/nest-crud-request (npm)', link: 'https://www.npmjs.com/package/@ackplus/nest-crud-request' },
          { text: 'nest_crud_request (pub.dev)', link: 'https://pub.dev/packages/nest_crud_request' },
        ],
      },
      { text: 'Migration', link: '/migration' },
      { text: 'Changelog', link: 'https://github.com/ack-solutions/nest-crud/blob/main/CHANGELOG.md' },
    ],
    sidebar: [
      {
        text: 'Introduction',
        items: [
          { text: 'Getting started', link: '/getting-started' },
          { text: 'Configuration', link: '/configuration' },
          { text: 'AI assistants', link: '/ai-assistants' },
        ],
      },
      {
        text: 'Guides',
        items: [
          { text: 'Querying', link: '/querying' },
          { text: 'Large queries', link: '/large-queries' },
          { text: 'Custom routes & overrides', link: '/custom-routes' },
          { text: 'Lifecycle hooks', link: '/lifecycle-hooks' },
          { text: 'Soft delete', link: '/soft-delete' },
          { text: 'Auth & guards', link: '/auth-and-guards' },
          { text: 'Scope (tenants, ownership)', link: '/scope' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'Packages & links', link: '/packages' },
          { text: 'Migration (v1 → v2)', link: '/migration' },
          { text: 'Error handling', link: '/error-handling' },
          { text: 'Troubleshooting', link: '/troubleshooting' },
        ],
      },
      {
        text: 'Client frameworks',
        items: [
          { text: 'React', link: '/frameworks/react' },
          { text: 'Angular', link: '/frameworks/angular' },
          { text: 'Vue', link: '/frameworks/vue' },
          { text: 'Flutter / Dart', link: '/frameworks/flutter' },
        ],
      },
    ],
    socialLinks: [{ icon: 'github', link: 'https://github.com/ack-solutions/nest-crud' }],
    search: { provider: 'local' },
    editLink: {
      pattern: 'https://github.com/ack-solutions/nest-crud/edit/main/docs/:path',
    },
  },
});
