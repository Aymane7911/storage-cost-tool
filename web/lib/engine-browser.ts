import * as duckdb from "@duckdb/duckdb-wasm";

let dbPromise: Promise<duckdb.AsyncDuckDB> | null = null;

// The database is created once and reused, because loading it takes a few seconds
function getDb() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const bundle = await duckdb.selectBundle({
        mvp: {
          mainModule: "/duckdb/duckdb-mvp.wasm",
          mainWorker: "/duckdb/duckdb-browser-mvp.worker.js",
        },
        eh: {
          mainModule: "/duckdb/duckdb-eh.wasm",
          mainWorker: "/duckdb/duckdb-browser-eh.worker.js",
        },
      });
      const worker = new Worker(bundle.mainWorker!);
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      return db;
    })().catch((err) => {
      dbPromise = null; // allow a retry after a failure
      throw err;
    });
  }
  return dbPromise;
}

// Turn the result into plain objects with normal numbers (not BigInt)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toRows(table: any) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return table.toArray().map((row: any) => {
    const obj = row.toJSON();
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === "bigint") obj[key] = Number(obj[key]);
    }
    return obj;
  });
}

export async function createBrowserEngine(file: File) {
  const db = await getDb();
  const conn = await db.connect();
  const fileName = `inventory-${Date.now()}.csv`;

  // DuckDB reads the selected file directly from disk, without loading it all into memory first
  await db.registerFileHandle(fileName, file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);

  return {
    fileName,
    engine: {
      query: async (sql: string) => toRows(await conn.query(sql)),
      run: async (sql: string) => {
        await conn.query(sql);
      },
    },
    close: async () => {
      await conn.close();
      await db.dropFile(fileName);
    },
  };
}
// Starts loading the database early, so the first analysis feels faster
export function warmUp() {
  return getDb().then(() => undefined);
}