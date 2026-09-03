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
  // Types and the verifier come from the sibling package; never inline it.
  external: ['@melonhelp/channels-webhooks', 'node:crypto'],
});
