'use strict';
// The analysis that costs CPU: parsing source and comparing tokens. It runs in a worker thread
// so the window stays responsive, and keeps each file's tokens for the duplication pass.
const { parentPort } = require('node:worker_threads');
const { analyzeJs } = require('./js');
const { findDuplicates } = require('./dup');

function createAnalysis() {
  const tokens = new Map();
  return {
    analyze({ rel, text, test, sonar }) {
      const result = analyzeJs(rel, text, { test, sonar });
      if (result.tokens) {
        // Tests are not held to the duplication limit.
        if (test) tokens.delete(rel);
        else tokens.set(rel, result.tokens);
        delete result.tokens;
      }
      return result;
    },
    tokens({ rel, l, h }) { tokens.set(rel, { l, h }); },
    drop({ rel }) { tokens.delete(rel); },
    dups(options) {
      const found = findDuplicates(tokens, options);
      return { pairs: found.pairs, dupLines: [...found.dupLines] };
    },
  };
}

if (parentPort) {
  const analysis = createAnalysis();
  parentPort.on('message', ({ id, op, args }) => {
    try {
      parentPort.postMessage({ id, result: analysis[op](args) });
    } catch (err) {
      parentPort.postMessage({ id, error: err.message });
    }
  });
}

module.exports = { createAnalysis };
