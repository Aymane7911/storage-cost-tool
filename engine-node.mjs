import { DuckDBInstance } from "@duckdb/node-api";

// The database engine for Node. The browser will get its own version later.
export async function createNodeEngine() {
  const instance = await DuckDBInstance.create(":memory:");
  const conn = await instance.connect();
  return {
    query: async (sql) => (await conn.runAndReadAll(sql)).getRowObjects(),
    run: async (sql) => {
      await conn.run(sql);
    },
  };
}