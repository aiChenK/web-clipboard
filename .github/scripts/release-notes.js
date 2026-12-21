const { readFileSync } = require('node:fs');

const match = /^v(\d+\.\d+\.\d+)$/.exec(process.env.GITHUB_REF_NAME);
if (!match) {
  throw new Error('GITHUB_REF_NAME 应为 vX.Y.Z');
}

const [, version] = match;
const matches = readFileSync('CHANGELOG.md', 'utf8')
  .split(/^## /m)
  .slice(1)
  .map(section => section.split(/\r?\n/))
  .filter(([heading]) => heading.replace(/（\d{4}-\d{2}-\d{2}）$/, '') === version);

const body = matches[0]?.slice(1).join('\n').trim();
if (matches.length !== 1 || !body) {
  throw new Error(`CHANGELOG.md 中必须有且仅有一个非空的 ${version} 版本条目`);
}

console.log(body);
