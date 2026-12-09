import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative as relativePath, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "..");
const relative = (from: string, to: string) => relativePath(from, to).replaceAll("\\", "/");

/** Packages that only run on the server: a client bundle that reaches one is broken or leaks secrets. */
const SERVER_PACKAGES = [/^node:/, /^next\/headers$/, /^postgres$/, /^@electric-sql\//, /^drizzle-orm(\/|$)/, /^@anthropic-ai\//];

/** Every source file, listed once: the walk below then resolves against this set and never touches the disk. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}
const FILES = new Set(sourceFiles(SRC));
const text = new Map([...FILES].map((f) => [f, readFileSync(f, "utf8")]));

function resolveLocal(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(SRC, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((c) => FILES.has(c)) ?? null;
}

/** Value imports only: `import type` and all-type specifier lists are erased and cost the bundle nothing. */
const imports = new Map<string, string[]>();
function valueImports(file: string): string[] {
  const known = imports.get(file);
  if (known) return known;
  const source = ts.createSourceFile(file, text.get(file)!, ts.ScriptTarget.Latest, true);
  const specs: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = ts.isImportDeclaration(node)
        ? node.importClause?.isTypeOnly ||
          (node.importClause && !node.importClause.name && node.importClause.namedBindings && ts.isNamedImports(node.importClause.namedBindings) && node.importClause.namedBindings.elements.length > 0 && node.importClause.namedBindings.elements.every((e) => e.isTypeOnly))
        : node.isTypeOnly || (node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 && node.exportClause.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) specs.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  imports.set(file, specs);
  return specs;
}

const isClient = (file: string) => /^\s*["']use client["']/.test(text.get(file)!);

describe("client and server code stay apart", () => {
  it("no client component reaches server-only code, directly or through other modules", () => {
    const problems: string[] = [];
    for (const entry of [...FILES].filter(isClient)) {
      const seen = new Map<string, string[]>([[entry, [entry]]]);
      const queue = [entry];
      while (queue.length > 0) {
        const file = queue.shift()!;
        const path = seen.get(file)!;
        for (const spec of valueImports(file)) {
          const local = resolveLocal(file, spec);
          if (local) {
            if (local.startsWith(join(SRC, "db"))) problems.push([...path, local].map((p) => relative(SRC, p)).join(" -> "));
            else if (!seen.has(local)) {
              seen.set(local, [...path, local]);
              queue.push(local);
            }
          } else if (SERVER_PACKAGES.some((p) => p.test(spec))) {
            problems.push([...path.map((p) => relative(SRC, p)), spec].join(" -> "));
          }
        }
      }
    }
    expect(problems, "Load server data in a server component or route and pass it down as props").toEqual([]);
  });
});
