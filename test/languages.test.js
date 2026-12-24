'use strict';
// Which language a file is, and that the small tokenizers colour what they should.
const test = require('node:test');
const assert = require('node:assert');

// The names of the highlighted nodes in a parsed text, with the text each covers.
async function tokens(path, text) {
  const { langOf } = await import('../src/renderer/languages.mjs');
  const { EditorState } = await import('@codemirror/state');
  const { ensureSyntaxTree } = await import('@codemirror/language');
  const state = EditorState.create({ doc: text, extensions: [langOf(path)[1]()] });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  const found = [];
  tree.iterate({ enter: (node) => { if (node.name !== 'Document' && node.from < node.to) found.push([node.name, text.slice(node.from, node.to)]); } });
  return found;
}
const has = (found, name, text) => found.some(([n, t]) => n === name && (text === undefined || t === text));

test('files are told apart by name and extension', async () => {
  const { languageKey, langOf } = await import('../src/renderer/languages.mjs');
  assert.strictEqual(languageKey('src/Dockerfile'), 'dockerfile');
  assert.strictEqual(languageKey('docker/Dockerfile.prod'), 'dockerfile');
  assert.strictEqual(languageKey('build/app.Dockerfile'), 'dockerfile');
  assert.strictEqual(languageKey('Makefile'), 'makefile');
  assert.strictEqual(languageKey('.env.local'), 'env');
  assert.strictEqual(languageKey('lib/main.RS'), 'rs');
  assert.strictEqual(languageKey('notes.unknown'), null);
  assert.strictEqual(languageKey('noextension'), null);
  assert.deepStrictEqual(['a.rs', 'a.java', 'a.cpp', 'a.cs', 'a.sh', 'a.toml', 'main.tf', 'a.rb', 'a.php', 'a.kt', 'x.xml', 'x.scss'].map((p) => langOf(p)[0]),
    ['Rust', 'Java', 'C++', 'C#', 'Shell Script', 'TOML', 'Terraform', 'Ruby', 'PHP', 'Kotlin', 'XML', 'SCSS']);
  assert.strictEqual(langOf('a.nope')[0], 'Plain Text');
  assert.deepStrictEqual(langOf('a.nope')[1](), []);
});

test('Rust: keywords, macros, lifetimes, attributes, strings and comments', async () => {
  const found = await tokens('a.rs', '#[derive(Debug)]\nfn main<\'a>(x: &\'a str) { println!("hi {}", 1_000); /* note */ } // end\n');
  assert.ok(has(found, 'meta', '#[derive(Debug)]'));
  assert.ok(has(found, 'keyword', 'fn'));
  assert.ok(has(found, 'macroName', 'println'));
  assert.ok(has(found, 'atom', "'a"));
  assert.ok(has(found, 'string', '"hi {}"'));
  assert.ok(has(found, 'number', '1_000'));
  assert.ok(has(found, 'comment', '/* note */'));
  assert.ok(has(found, 'comment', '// end'));
});

test('C family: directives, block comments across lines, annotations and text blocks', async () => {
  const c = await tokens('a.c', '#include <stdio.h>\nint main(void) {\n  /* one\n two */ return 0; }\n');
  assert.ok(has(c, 'meta', '#include <stdio.h>'));
  assert.ok(has(c, 'typeName', 'int'));
  assert.ok(has(c, 'comment', '/* one'));
  assert.ok(has(c, 'comment', ' two */'));
  assert.ok(has(c, 'keyword', 'return'));
  const java = await tokens('A.java', '@Override\npublic class A { String s = """\n  text\n  """; }\n');
  assert.ok(has(java, 'meta', '@Override'));
  assert.ok(has(java, 'keyword', 'class'));
  assert.ok(has(java, 'string', '  text'));
  assert.ok(has(java, 'typeName', 'A'));
});

test('PHP variables and both comment styles; C# keywords', async () => {
  const php = await tokens('a.php', '$name = strtoupper("x"); # one\n// two\nFUNCTION f() {}\n');
  assert.ok(has(php, 'variableName.special', '$name'));
  assert.ok(has(php, 'comment', '# one'));
  assert.ok(has(php, 'comment', '// two'));
  assert.ok(has(php, 'keyword', 'FUNCTION'), 'PHP keywords ignore case');
  const cs = await tokens('a.cs', 'public async Task<int> Run() => await x;\n');
  assert.ok(has(cs, 'keyword', 'async'));
  assert.ok(has(cs, 'keyword', 'await'));
});

test('shell: variables, options, strings, comments and keywords', async () => {
  const found = await tokens('run.sh', '#!/bin/sh\nif [ -n "$HOME" ]; then echo ${HOME} --force; fi # done\nNAME=x\n');
  assert.ok(has(found, 'comment', '#!/bin/sh'));
  assert.ok(has(found, 'keyword', 'if'));
  assert.ok(has(found, 'keyword', 'fi'));
  assert.ok(has(found, 'string', '"$HOME"'));
  assert.ok(has(found, 'variableName.special', '${HOME}'));
  assert.ok(has(found, 'attributeName', '--force'));
  assert.ok(has(found, 'propertyName', 'NAME'));
  assert.ok(has(found, 'comment', '# done'));
});

test('TOML, INI and env files', async () => {
  const toml = await tokens('Cargo.toml', '[package]\nname = "x" # c\nversion = 1\nok = true\n"quoted key" = 2\n');
  assert.ok(has(toml, 'heading', '[package]'));
  assert.ok(has(toml, 'propertyName', 'name'));
  assert.ok(has(toml, 'string', '"x"'));
  assert.ok(has(toml, 'comment', '# c'));
  assert.ok(has(toml, 'atom', 'true'));
  assert.ok(has(toml, 'propertyName', '"quoted key"'));
  const env = await tokens('.env', '# secret\nexport KEY=value\nPORT=3000\n');
  assert.ok(has(env, 'comment', '# secret'));
  assert.ok(has(env, 'propertyName', 'export KEY'));
  assert.ok(has(env, 'number', '3000'));
});

test('Dockerfile and Makefile', async () => {
  const docker = await tokens('Dockerfile', '# base\nFROM node:20 AS build\nRUN npm ci --omit=dev\nENV A=${B}\n');
  assert.ok(has(docker, 'comment', '# base'));
  assert.ok(has(docker, 'keyword', 'FROM'));
  assert.ok(has(docker, 'keyword', 'AS'));
  assert.ok(has(docker, 'keyword', 'RUN'));
  assert.ok(has(docker, 'attributeName', '--omit'));
  assert.ok(has(docker, 'variableName.special', '${B}'));
  const make = await tokens('Makefile', '# c\nbuild: deps\n\tgo build -o $@ ./...\nCC := gcc\n');
  assert.ok(has(make, 'comment', '# c'));
  assert.ok(has(make, 'variableName.definition', 'build'));
  assert.ok(has(make, 'variableName.special', '$@'));
  assert.ok(has(make, 'operator', ':='));
});

test('Ruby, Lua and diffs', async () => {
  const ruby = await tokens('a.rb', '=begin\nnote\n=end\nclass Foo\n  def bar; @x = :sym; end\nend # done\n');
  assert.ok(has(ruby, 'comment', '=begin'));
  assert.ok(has(ruby, 'comment', 'note'));
  assert.ok(has(ruby, 'keyword', 'class'));
  assert.ok(has(ruby, 'typeName', 'Foo'));
  assert.ok(has(ruby, 'variableName.special', '@x'));
  assert.ok(has(ruby, 'atom', ':sym'));
  const lua = await tokens('a.lua', '-- one\n--[[ two\nthree ]] local x = 1\n');
  assert.ok(has(lua, 'comment', '-- one'));
  assert.ok(has(lua, 'comment', '--[[ two'));
  assert.ok(has(lua, 'keyword', 'local'));
  const diff = await tokens('a.patch', '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same\n');
  assert.ok(has(diff, 'meta', '--- a/x'));
  assert.ok(has(diff, 'heading', '@@ -1 +1 @@'));
  assert.ok(has(diff, 'deleted', '-old'));
  assert.ok(has(diff, 'inserted', '+new'));
});

test('Terraform and Protocol Buffers', async () => {
  const tf = await tokens('main.tf', '# c\nresource "aws_s3_bucket" "b" {\n  count = 2 // two\n}\n');
  assert.ok(has(tf, 'comment', '# c'));
  assert.ok(has(tf, 'keyword', 'resource'));
  assert.ok(has(tf, 'string', '"aws_s3_bucket"'));
  assert.ok(has(tf, 'keyword', 'count'));
  const proto = await tokens('a.proto', 'syntax = "proto3";\nmessage M { int64 id = 1; }\n');
  assert.ok(has(proto, 'keyword', 'message'));
  assert.ok(has(proto, 'typeName', 'int64'));
});

test('every tokenizer advances on any input, so the editor never stalls', async () => {
  const { LANGS } = await import('../src/renderer/languages.mjs');
  const { EditorState } = await import('@codemirror/state');
  const { ensureSyntaxTree } = await import('@codemirror/language');
  const nasty = '\\ " \' ` /* // # -- =begin\n\t\u0000 é 日本 $ ${ [[ ]] \'\'\' """ \r\n<?php ?> @ :: \n'.repeat(5);
  for (const [ext, [, make]] of Object.entries(LANGS)) {
    const state = EditorState.create({ doc: nasty, extensions: [make()] });
    assert.ok(ensureSyntaxTree(state, state.doc.length, 5000), `${ext} did not finish parsing`);
  }
});
