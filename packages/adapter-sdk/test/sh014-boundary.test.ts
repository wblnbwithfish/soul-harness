/** SH-014 H17. Inspect direct adapter imports without executing untrusted fixtures. */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../src');
const external = ['@soul-harness/contracts', 'ajv', 'node:crypto'];

function violations(file: string, text: string) {
  const errors: string[] = [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      if (spec && ts.isStringLiteral(spec) && !external.includes(spec.text)) {
        const name = spec.text;
        // Permit local modules only. Reject paths into sibling packages and
        // encoded or absolute URLs that are not simple relative JS specifiers.
        const target = relative(root, resolve(dirname(file), name));
        if (!/^\.\.?\/(?:[\w.-]+\/)*[\w-]+\.js$/u.test(name) || target.startsWith('..' + sep))
          errors.push(name);
      }
    } else if (
      ts.isImportEqualsDeclaration(node) ||
      (ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require') ||
          (ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === 'getBuiltinModule')))
    ) {
      errors.push('indirect module access');
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return errors;
}

it('limits the adapter SDK to its own source, contracts, schema validation and nonce generation', () => {
  const manifest = JSON.parse(readFileSync(join(root, '../package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  expect(Object.keys(manifest.dependencies).sort()).toEqual(['@soul-harness/contracts', 'ajv']);
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) =>
    name.endsWith('.ts'),
  );
  expect(files).toContain('memory-client.ts');
  for (const name of files) {
    const file = join(root, name);
    expect(violations(file, readFileSync(file, 'utf8')), name).toEqual([]);
  }
});

it('rejects direct, re-exported, relative and dynamic storage dependencies', () => {
  const file = join(root, 'example.ts');
  for (const source of [
    "import 'node:sqlite'",
    "export * from '@soul-harness/persistence'",
    "import { openStore } from '../../persistence/src/index.js'",
    "import { readFile } from 'node:fs/promises'",
    "import('./../archive.js')",
    "require('node:fs')",
    "process.getBuiltinModule('fs')",
  ])
    expect(violations(file, source), source).toHaveLength(1);
});
