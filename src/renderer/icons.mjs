// File type icons, and the small helper for VS Code's codicons.

const BY_EXT = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'react', tsx: 'react_ts', ts: 'typescript',
  json: 'json', go: 'go', py: 'python', css: 'css', scss: 'css', html: 'html', md: 'markdown',
  yaml: 'yaml', yml: 'yaml', sql: 'database', sh: 'console', png: 'image', jpg: 'image', svg: 'image', mmd: 'mermaid', mermaid: 'mermaid',
};
const BY_NAME = {
  'package.json': 'nodejs', 'package-lock.json': 'lock', 'go.sum': 'lock', 'readme.md': 'readme',
  '.gitignore': 'git', '.gitattributes': 'git', dockerfile: 'docker',
};

export function fileIcon(path) {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const test = /\.(test|spec)\.(m?js|jsx|tsx?)$/.exec(name);
  const icon = BY_NAME[name] ?? (test ? `test-${test[2].startsWith('t') ? 'ts' : 'js'}` : BY_EXT[name.split('.').pop()]) ?? 'document';
  return Object.assign(document.createElement('img'), { className: 'icon', src: `../../dist/icons/${icon}.svg`, alt: '', draggable: false });
}

export const codicon = (name) => Object.assign(document.createElement('i'), { className: `codicon codicon-${name}` });
