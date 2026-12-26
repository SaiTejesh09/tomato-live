import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
await mkdir('dist/web', { recursive: true });
await build({
  entryPoints: ['frontend/main.tsx'],
  outfile: 'dist/web/app.js',
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  jsx: 'automatic',
  loader: { '.woff2': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"' },
});
for (const file of ['index.html', 'tomato.svg']) await copyFile('frontend/' + file, 'dist/web/' + file);
await copyFile('node_modules/@fontsource-variable/dm-sans/LICENSE', 'dist/web/font-license.txt');
