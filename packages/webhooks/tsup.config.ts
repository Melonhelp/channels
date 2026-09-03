import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  treeshake: true,
  target: 'es2022',
  platform: 'neutral',
  // `node:crypto` is loaded opportunistically at runtime; never bundle it, so the
  // package stays usable on Workers/Deno/browsers where the module does not exist.
  external: ['node:crypto'],
});
