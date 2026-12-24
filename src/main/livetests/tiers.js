'use strict';
// Which tests are integration tests, by the conventions most projects share. Nothing here knows
// about a particular project or tool; both lists can be changed in the settings.

// Go build tags and folder or file names that mean "this needs more than the code itself".
const DEFAULT_TAGS = ['integration', 'e2e', 'functional', 'acceptance', 'system'];
const DEFAULT_PATTERNS = [
  '**/integration/**', '**/integration-tests/**', '**/integration_tests/**', '**/e2e/**', '**/functional/**', '**/acceptance/**',
  '**/*.integration.*', '**/*.int.*', '**/*.e2e.*', '**/*.functional.*', '**/*_integration_test.go', '**/*_e2e_test.go', '**/test_integration*.py', '**/*_integration.py',
];

// "**/" matches any folders (or none), "*" stays within a name, "**" matches anything.
function matcher(pattern) {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const rest = pattern.slice(i);
    if (rest.startsWith('**/')) { source += '(?:.*/)?'; i += 2; } else if (rest.startsWith('**')) { source += '.*'; i += 1; } else if (pattern[i] === '*') source += '[^/]*';
    else if (pattern[i] === '?') source += '[^/]';
    else source += pattern[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

function tierOf({ tags = DEFAULT_TAGS, patterns = DEFAULT_PATTERNS } = {}) {
  const wantedTags = new Set(tags.map((t) => t.toLowerCase()));
  const tests = patterns.map(matcher);
  return {
    byPath: (rel) => tests.some((r) => r.test(rel)),
    // A file is integration if it asks for one of the tags, or lives where such tests live.
    isIntegration: (rel, fileTags = []) => fileTags.some((t) => wantedTags.has(t.toLowerCase())) || tests.some((r) => r.test(rel)),
    integrationTags: (fileTags) => fileTags.filter((t) => wantedTags.has(t.toLowerCase())),
    isIntegrationTag: (tag) => wantedTags.has(String(tag).toLowerCase()),
  };
}

// What a test seems to need, from its source: shown before it is run, never relied on.
/** @type {[RegExp, string][]} */
const HINTS = [
  [/testcontainers|docker\.sock|DockerClient|docker-compose|compose\.ya?ml/i, 'starts containers (Docker)'],
  [/\b(?:DATABASE_URL|DB_URL|POSTGRES|MYSQL|MONGO_?URI|REDIS_URL|jdbc:|sql\.Open|createConnection|psycopg|sqlalchemy)\b/i, 'talks to a database'],
  [/\b(?:KUBECONFIG|kubectl|kubernetes|client-go|k8s\.io)\b/i, 'may reach a Kubernetes cluster'],
  [/\b(?:AWS_|S3Client|boto3|azure|gcloud|BigQuery)\b/i, 'may call a cloud service'],
  [/\bhttps?:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])[\w.-]+\.[a-z]{2,}/i, 'may call a network address'],
  [/\b(?:process\.env|os\.Getenv|os\.environ|System\.getenv)\b/i, 'reads environment settings'],
];
const hintsOf = (text) => HINTS.filter(([re]) => re.test(text)).map(([, label]) => label);

module.exports = { DEFAULT_TAGS, DEFAULT_PATTERNS, tierOf, matcher, hintsOf };
