import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  // No `treeshake`: tsup runs that pass through Rollup, which strips the
  // module-level "use client" directive from the bundle. `sideEffects: false`
  // already lets downstream bundlers tree-shake this package.
  target: 'es2020',
  external: ['react', 'react-dom'],
  // Every export in this package touches browser APIs or React state, so the
  // whole entrypoint is a client module in the Next.js App Router.
  banner: { js: '"use client";' },
});
