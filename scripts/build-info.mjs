import {writeFileSync} from 'node:fs';

const builtAt = new Date().toISOString();
writeFileSync(
  new URL('../src/app/build-info.ts', import.meta.url),
  `export const BUILT_AT = '${builtAt}';\n`,
);
