import { readFileSync } from 'node:fs';

const rows = readFileSync(process.argv[2], 'utf8').split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
const escapeCell = value => String(value).replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
console.log('| ID | Metric | Baseline | Target | Value | Pass |');
console.log('| --- | --- | --- | --- | --- | --- |');
for (let id = 1; id <= 12; id++) {
  const matches = rows.filter(row => Number(row.id) === id);
  if (!matches.length) {
    console.error(`Missing scoring row ${id}`);
    process.exitCode = 1;
  }
  for (const row of matches) {
    console.log('| ' + [id, row.metric, row.baseline, row.target, row.value, row.pass].map(escapeCell).join(' | ') + ' |');
    if (row.pass !== true) process.exitCode = 1;
  }
}
