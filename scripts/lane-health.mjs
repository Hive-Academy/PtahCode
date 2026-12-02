#!/usr/bin/env node
// Run: npm run lane-health -- --days 7 (Electron's Node matches the SQLite ABI).
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readdirSync, readFileSync, statSync } from 'node:fs';
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const days = args.length === 0 ? 7 : args.length === 2 && args[0] === '--days' ? Number(args[1]) : NaN;
if (!Number.isFinite(days) || days <= 0) throw new Error('Usage: npm run lane-health -- [--days N]');
const Database = require('better-sqlite3');
const dbOverride = process.env.PTAH_DB_PATH?.trim();
const db = new Database(dbOverride ? resolve(dbOverride) : join(homedir(), '.ptah/state/ptah.sqlite'), { readonly: true, fileMustExist: true });
const since = Date.now() - days * 86400000;
console.log(`Provider totals (last ${days} days)`);
console.table(db.prepare(`SELECT coalesce(provider, family, lane_id) provider, sum(verdict = 'delivered') delivered, sum(verdict = 'failed') failed, sum(verdict = 'no-deliverable') no_deliverable, round(avg(duration_ms)/1000.0, 1) avg_seconds, round(max(duration_ms)/1000.0, 1) max_seconds, datetime(max(CASE WHEN verdict IN ('failed', 'no-deliverable') THEN created_at END)/1000, 'unixepoch') last_failure_utc FROM lane_outcome_records WHERE created_at >= ? GROUP BY 1 ORDER BY 1`).all(since));
console.log(`Lane outcomes (last ${days} days)`);
console.table(db.prepare(`SELECT coalesce(provider, family, lane_id) provider, verdict, coalesce(failure_class, '-') failure_class, count(*) count, round(avg(duration_ms)/1000.0, 1) avg_seconds, round(max(duration_ms)/1000.0, 1) max_seconds, datetime(max(CASE WHEN verdict != 'delivered' THEN created_at END)/1000, 'unixepoch') last_failure_utc FROM lane_outcome_records WHERE created_at >= ? GROUP BY 1,2,3 ORDER BY 1,2,3`).all(since));
console.log('Review failures');
console.table(db.prepare(`SELECT failure_stage, failure_code, count(*) count FROM review_attempts WHERE queued_at >= ? AND (failure_stage IS NOT NULL OR failure_code IS NOT NULL) GROUP BY 1,2 ORDER BY count DESC`).all(since));
db.close();
const dir = join(homedir(), '.gemini/antigravity-cli/log');
console.log('Latest agy quota/schema error counts (newest 40 logs; content omitted)');
try {
 const files = readdirSync(dir).filter(n => /^acp-server-.*\.log$/.test(n)).map(n => ({n, m: statSync(join(dir,n)).mtimeMs})).sort((a,b) => b.m-a.m).slice(0,40);
 const counts = Object.fromEntries(['RESOURCE_EXHAUSTED', 'quota reached', 'invalid parameter schema'].map(key => [key, { count: 0, newest_timestamp: null }]));
 for (const file of files) for (const line of readFileSync(join(dir,file.n),'utf8').split('\n')) for (const key of Object.keys(counts)) if (line.toLowerCase().includes(key.toLowerCase())) {
   counts[key].count++;
   const timestamp = line.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/);
   const glog = line.match(/^[IWEF](\d{2})(\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)/);
   const year = file.n.match(/^acp-server-(\d{4})/);
   const [hour, minute, second] = (glog?.[3] ?? '').split(':').map(Number);
   const value = timestamp ? Date.parse(timestamp[0]) : glog && year ? new Date(Number(year[1]), Number(glog[1]) - 1, Number(glog[2]), hour, minute, Math.floor(second), Math.round((second % 1) * 1000)).getTime() : NaN;
   if (Number.isFinite(value) && (counts[key].newest_timestamp === null || value > counts[key].newest_timestamp)) counts[key].newest_timestamp = value;
  }
 for (const count of Object.values(counts)) if (count.newest_timestamp !== null) count.newest_timestamp = new Date(count.newest_timestamp).toISOString();
 console.table(counts);
} catch (error) { console.log(`Log scan unavailable: ${error.code ?? 'read error'}`); }
