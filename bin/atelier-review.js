#!/usr/bin/env node
'use strict';
const review = require('../src/main/agentreview');
const [checkout,page] = process.argv.slice(2);
if (!checkout || !page) throw Error('Run from the project root: node atelier-review.js CHECKOUT PAGE');
review.run(process.cwd(),checkout,page).then(r=>{
  console.log(r.id,r.result);
  if (r.result.includes('failed')) process.exitCode=1;
}).catch(err=>{console.error(err.message);process.exitCode=1;});
