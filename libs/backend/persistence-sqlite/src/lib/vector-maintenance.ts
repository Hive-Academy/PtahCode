import { Worker } from 'node:worker_threads';
export interface MaintenanceStatement {
  sql: string;
  params: readonly (number | string | null)[];
}

export interface MaintenanceFile {
  dbPath: string;
  extension: string;
}

type Task =
  | { read: string; params: readonly number[] }
  | {
      guard: { sql: string; params: Record<string, string | number | null> };
      ddl: string;
      retire: MaintenanceStatement[];
      namespaceId: number;
      expires: number;
    };

// Keep the entry point self-contained across the bundled Electron, extension
// and CLI hosts. Only static source executes. Paths and SQL travel as data.
const source = String.raw`
const { workerData: data, parentPort } = require('node:worker_threads');
const Database = require(data.driver);
const db = new Database(data.dbPath, {fileMustExist:true, timeout:100, readonly:!!data.read});
try {
  db.loadExtension(data.extension);
  if (data.read) {
    parentPort.postMessage(db.prepare(data.read).all(...data.params));
  } else {
    db.pragma('wal_autocheckpoint = 0');
    const install = db.transaction(() => {
      if (!db.prepare(data.guard.sql).get({...data.guard.params,now:Date.now()})) return false;
      db.exec(data.ddl);
      for(const step of data.retire) db.prepare(step.sql).run(...step.params);
      const now = Date.now();
      if (now>=data.expires) throw new Error('Vector lease expired');
      db.prepare("UPDATE embedding_index_meta SET schema_state='ready',updated_at=? WHERE namespace_id=?")
        .run(now,data.namespaceId);
      return true;
    });
    parentPort.postMessage(install.immediate());
  }
} catch (error) {
  parentPort.postMessage({error: error.message, code:error.code});
} finally { db.close(); }
`;

export function runMaintenance<T>(
  file: MaintenanceFile,
  task: Task,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(source, {
      eval: true,
      workerData: {
        ...file,
        ...task,
        driver: require.resolve('better-sqlite3'),
      },
    });
    worker.once('message', (result) => {
      if (result?.error)
        reject(Object.assign(new Error(result.error), { code: result.code }));
      else resolve(result);
    });
    worker.once('error', reject);
    worker.once('exit', () =>
      reject(new Error('Vector maintenance exited without a result')),
    );
  });
}
