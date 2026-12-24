'use strict';
// How a SonarQube / SonarCloud scanner would treat a finding, for projects that have a
// sonar-project.properties. This follows Sonar's default "Sonar way" profile; a team's own
// profile on the server is not visible from here.

// Checks Atelier has that the default profile does not turn on, by kind of file. Verified
// against SonarSource's published Go profile and the recommended set of eslint-plugin-sonarjs.
const NOT_IN_PROFILE = {
  js: new Set(['function-length', 'duplicate-string', 'deep-nesting', 'file-length']),
  go: new Set(['function-length', 'deep-nesting', 'file-length', 'nested-ternary']),
};
// Sonar rule numbers -> Atelier rules, for sonar.issue.ignore.multicriteria.
const RULE = {
  S104: 'file-length', S106: 'console-log', S107: 'too-many-params', S108: 'empty-block', S134: 'deep-nesting', S138: 'function-length',
  S1135: 'todo', S1192: 'duplicate-string', S1313: 'hardcoded-ip', S3358: 'nested-ternary', S3776: 'cognitive-complexity',
};
const LANGUAGE = { go: 'go', godre: 'go', javascript: 'js', typescript: 'js', python: 'python', docker: 'docker', css: 'css', shelldre: 'shell' };

// The ignore entries of the properties file as (rule, file) -> boolean. A rule Atelier has no
// equivalent of simply matches nothing.
function ignores(map, glob) {
  const entries = (map['sonar.issue.ignore.multicriteria'] ?? '').split(',').map((x) => x.trim()).filter(Boolean).flatMap((name) => {
    const key = map[`sonar.issue.ignore.multicriteria.${name}.ruleKey`];
    const resource = map[`sonar.issue.ignore.multicriteria.${name}.resourceKey`];
    if (!key || !resource) return [];
    const [language, number] = key.includes(':') ? key.split(':') : ['*', key];
    return [{ kind: language === '*' ? null : LANGUAGE[language] ?? language, rule: number === '*' ? null : RULE[number] ?? number, file: glob(resource) }];
  });
  return (rule, rel, kind) => entries.some((e) => (!e.kind || e.kind === kind) && (!e.rule || e.rule === rule) && e.file.test(rel));
}

const inProfile = (rule, kind) => !NOT_IN_PROFILE[kind]?.has(rule);

module.exports = { ignores, inProfile };
