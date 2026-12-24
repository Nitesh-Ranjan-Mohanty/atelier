'use strict';
// The outline for files that no language server reads.
const test = require('node:test');
const assert = require('node:assert');

const outline = async (path, text) => (await import('../src/renderer/symbols.mjs')).fallbackSymbols(path, text).map((s) => `${'  '.repeat(s.depth)}${s.kind}:${s.name}@${s.line}`);

test('Markdown headings nest by level, and code fences are skipped', async () => {
  assert.deepStrictEqual(await outline('a.md', '# One\ntext\n## Two ##\n```sh\n# not a heading\n```\n### Three\n# Four\n'), [
    'Heading:One@1', '  Heading:Two@3', '    Heading:Three@7', 'Heading:Four@8',
  ]);
});

test('Python classes and functions nest by indentation', async () => {
  assert.deepStrictEqual(await outline('a.py', 'import os\nclass A:\n    def f(self):\n        def inner(): pass\n    async def g(self): pass\ndef top():\n    pass\n'), [
    'Class:A@2', '  Function:f@3', '    Function:inner@4', '  Function:g@5', 'Function:top@6',
  ]);
});

test('JavaScript and TypeScript: classes, functions, arrow functions and methods', async () => {
  const found = await outline('a.ts', [
    'export class Box<T> {',
    '  constructor(a: number) {',
    '    if (a) {',
    '    }',
    '  }',
    '  public async load(id: string): Promise<void> {',
    '  }',
    '}',
    'export interface Shape { }',
    'export default async function main() {}',
    'const add = (a, b) => a + b;',
    'const f = async function () {};',
    'type Id = string;',
  ].join('\n'));
  assert.deepStrictEqual(found, [
    'Class:Box@1', '  Method:constructor@2', '  Method:load@6', 'Interface:Shape@9', 'Function:main@10', 'Function:add@11', 'Function:f@12', 'Interface:Id@13',
  ]);
});

test('Go, Rust, shell, YAML and others', async () => {
  assert.deepStrictEqual(await outline('a.go', 'package a\ntype S struct {\n}\ntype I interface{}\nfunc (s *S) Run() {}\nfunc Main() {}\n'),
    ['Struct:S@2', 'Interface:I@4', 'Method:S.Run@5', 'Function:Main@6']);
  assert.deepStrictEqual(await outline('a.rs', 'pub struct A;\nimpl A {\n    pub fn new() -> A { A }\n    async fn go(&self) {}\n}\nmod m { }\nenum E { X }\n'),
    ['Struct:A@1', 'Class:A@2', '  Function:new@3', '  Function:go@4', 'Module:m@6', 'Enum:E@7']);
  assert.deepStrictEqual(await outline('run.sh', 'build() {\n  echo\n}\nfunction deploy {\n}\n'), ['Function:build@1', 'Function:deploy@4']);
  assert.deepStrictEqual(await outline('c.yaml', 'name: x\nspec:\n  replicas: 2\n  deep:\n    skipped: 1\n'), ['Key:name@1', 'Key:spec@2', '  Key:replicas@3', '  Key:deep@4']);
  assert.deepStrictEqual(await outline('Dockerfile', 'FROM node:20 AS build\nRUN x\nFROM nginx\n'), ['Module:stage build@1', 'Module:from nginx@3']);
  assert.deepStrictEqual(await outline('Makefile', '.PHONY: all\nall: build\nbuild:\n\tgo build\nX := 1\n'), ['Function:all@2', 'Function:build@3']);
  assert.deepStrictEqual(await outline('a.toml', '[package]\nname = "x"\n[[bin]]\n'), ['Module:package@1', 'Module:bin@3']);
  assert.deepStrictEqual(await outline('main.tf', 'resource "aws_s3_bucket" "b" {\n}\nvariable "x" {}\n'), ['Module:resource aws_s3_bucket b@1', 'Module:variable x@3']);
  assert.deepStrictEqual(await outline('a.sql', 'CREATE TABLE IF NOT EXISTS users (id int);\ncreate or replace function f() returns int as $$ $$;\n'), ['Struct:users@1', 'Function:f@2']);
  assert.deepStrictEqual(await outline('a.rb', 'module M\n  class C\n    def run\n    end\n  end\nend\n'), ['Module:M@1', '  Class:C@2', '    Method:run@3']);
});

test('Java and Kotlin: types and members', async () => {
  const found = await outline('A.java', 'public class A {\n  private int n;\n  public static void main(String[] args) {\n  }\n  int size() {\n    return 1;\n  }\n}\ninterface I {}\n');
  assert.deepStrictEqual(found, ['Class:A@1', '  Method:main@3', 'Interface:I@9']);
  assert.deepStrictEqual(await outline('a.kt', 'data class P(val x: Int)\nfun main() {\n}\n'), ['Class:P@1', 'Method:main@2']);
});

test('files without a known shape have no outline, and a huge file is cut off', async () => {
  assert.deepStrictEqual(await outline('notes.txt', '# Not markdown\n'), []);
  assert.deepStrictEqual(await outline('a.unknown', 'x'), []);
  const many = Array.from({ length: 5000 }, (_, i) => `# H${i}`).join('\n');
  assert.strictEqual((await outline('big.md', many)).length, 2000);
});
