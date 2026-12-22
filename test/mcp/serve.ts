import { registerHooks } from 'node:module';

function sourceImport(specifier: string, parentURL: string | undefined): string {
  return parentURL?.endsWith('.ts') ? specifier.replace(/^(\.{1,2}\/.*)\.js$/, '$1.ts') : specifier;
}

registerHooks({
  resolve: (specifier, context, nextResolve) => nextResolve(sourceImport(specifier, context.parentURL), context),
});

const { serve } = await import('../../src/mcp.js');
serve(process.argv.slice(2));
