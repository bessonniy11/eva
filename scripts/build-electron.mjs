import { build } from 'esbuild';
for (const [entry, outfile] of [
  ['src/main/main.ts', 'dist-electron/main.cjs'],
  ['src/preload.ts', 'dist-electron/preload.cjs']
]) {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    sourcemap: false
  });
}
