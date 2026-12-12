/**
 * One document-store API over SQLite, Postgres or MongoDB, chosen by DATABASE_URL:
 *   sqlite:///data/app.db | sqlite://:memory: | postgres://user:pass@host/db | mongodb://host/db
 *
 *   const notes = db.collection<{ text: string }>("notes");
 *   await notes.insert({ text: "hi" });  await notes.find({ text: "hi" });
 */
import { Database } from "bun:sqlite";
import { SQL } from "bun";

export type WithId<T> = T & { id: string };

export interface Collection<T extends object> {
  find(filter?: Partial<T>): Promise<WithId<T>[]>;
  get(id: string): Promise<WithId<T> | null>;
  insert(doc: T): Promise<WithId<T>>;
  update(id: string, patch: Partial<T>): Promise<WithId<T> | null>;
  remove(id: string): Promise<boolean>;
}

export interface Db {
  kind: "sqlite" | "postgres" | "mongodb";
  collection<T extends object>(name: string): Collection<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

const NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const checkName = (n: string) => {
  if (!NAME_RE.test(n)) throw new Error(`invalid collection name: ${n}`);
  return n;
};
const newId = () => Bun.randomUUIDv7();
const parse = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);

export async function openDb(url: string): Promise<Db> {
  if (url.startsWith("sqlite:")) return openSqlite(url.replace(/^sqlite:\/\//, "") || ":memory:");
  if (url.startsWith("postgres:") || url.startsWith("postgresql:")) return openPostgres(url);
  if (url.startsWith("mongodb:") || url.startsWith("mongodb+srv:")) return openMongo(url);
  throw new Error(`Unsupported DATABASE_URL scheme: ${url.split(":")[0]}`);
}

function openSqlite(path: string): Db {
  const sqlite = new Database(path, { create: true });
  sqlite.run("PRAGMA journal_mode = WAL");
  const ready = new Set<string>();
  const table = (name: string) => {
    checkName(name);
    if (!ready.has(name)) {
      sqlite.run(`CREATE TABLE IF NOT EXISTS "${name}" (id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
      ready.add(name);
    }
    return name;
  };
  return {
    kind: "sqlite",
    collection<T extends object>(name: string): Collection<T> {
      const t = table(name);
      const get = async (id: string) => {
        const row = sqlite.query(`SELECT id, data FROM "${t}" WHERE id = ?`).get(id) as { id: string; data: string } | null;
        return row ? ({ ...JSON.parse(row.data), id: row.id } as WithId<T>) : null;
      };
      return {
        async find(filter = {}) {
          const keys = Object.keys(filter);
          keys.forEach(checkName);
          const where = keys.length ? `WHERE ${keys.map((k) => `json_extract(data, '$.${k}') = ?`).join(" AND ")}` : "";
          const values = keys.map((k) => {
            const v = (filter as any)[k];
            return typeof v === "boolean" ? Number(v) : v;
          });
          const rows = sqlite.query(`SELECT id, data FROM "${t}" ${where} ORDER BY id`).all(...values) as { id: string; data: string }[];
          return rows.map((r) => ({ ...JSON.parse(r.data), id: r.id }));
        },
        get,
        async insert(doc) {
          const id = newId();
          sqlite.query(`INSERT INTO "${t}" (id, data) VALUES (?, ?)`).run(id, JSON.stringify(doc));
          return { ...doc, id };
        },
        async update(id, patch) {
          const cur = await get(id);
          if (!cur) return null;
          const { id: _, ...rest } = { ...cur, ...patch } as any;
          sqlite.query(`UPDATE "${t}" SET data = ? WHERE id = ?`).run(JSON.stringify(rest), id);
          return { ...rest, id };
        },
        async remove(id) {
          return sqlite.query(`DELETE FROM "${t}" WHERE id = ?`).run(id).changes > 0;
        },
      };
    },
    async ping() {
      sqlite.query("SELECT 1").get();
    },
    async close() {
      sqlite.close();
    },
  };
}

function openPostgres(url: string): Db {
  const sql = new SQL(url);
  const ready = new Map<string, Promise<unknown>>();
  const table = async (name: string) => {
    checkName(name);
    if (!ready.has(name)) ready.set(name, sql.unsafe(`CREATE TABLE IF NOT EXISTS "${name}" (id TEXT PRIMARY KEY, data JSONB NOT NULL)`));
    await ready.get(name);
    return name;
  };
  const toDoc = (r: any) => ({ ...parse(r.data), id: r.id });
  return {
    kind: "postgres",
    collection<T extends object>(name: string): Collection<T> {
      const get = async (id: string) => {
        const t = await table(name);
        const rows = await sql.unsafe(`SELECT id, data FROM "${t}" WHERE id = $1`, [id]);
        return rows.length ? (toDoc(rows[0]) as WithId<T>) : null;
      };
      return {
        async find(filter = {}) {
          const t = await table(name);
          const rows = await sql.unsafe(`SELECT id, data FROM "${t}" WHERE data @> $1::jsonb ORDER BY id`, [JSON.stringify(filter)]);
          return [...rows].map(toDoc);
        },
        get,
        async insert(doc) {
          const t = await table(name);
          const id = newId();
          await sql.unsafe(`INSERT INTO "${t}" (id, data) VALUES ($1, $2::jsonb)`, [id, JSON.stringify(doc)]);
          return { ...doc, id };
        },
        async update(id, patch) {
          const t = await table(name);
          const rows = await sql.unsafe(`UPDATE "${t}" SET data = data || $2::jsonb WHERE id = $1 RETURNING id, data`, [id, JSON.stringify(patch)]);
          return rows.length ? (toDoc(rows[0]) as WithId<T>) : null;
        },
        async remove(id) {
          const t = await table(name);
          const rows = await sql.unsafe(`DELETE FROM "${t}" WHERE id = $1 RETURNING id`, [id]);
          return rows.length > 0;
        },
      };
    },
    async ping() {
      await sql`SELECT 1`;
    },
    async close() {
      await sql.close();
    },
  };
}

async function openMongo(url: string): Promise<Db> {
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(url).connect();
  const mdb = client.db();
  const toDoc = ({ _id, ...rest }: any) => ({ ...rest, id: _id });
  return {
    kind: "mongodb",
    collection<T extends object>(name: string): Collection<T> {
      const c = mdb.collection<any>(checkName(name));
      return {
        async find(filter = {}) {
          return (await c.find(filter).sort({ _id: 1 }).toArray()).map(toDoc);
        },
        async get(id) {
          const d = await c.findOne({ _id: id });
          return d ? toDoc(d) : null;
        },
        async insert(doc) {
          const id = newId();
          await c.insertOne({ ...doc, _id: id });
          return { ...doc, id };
        },
        async update(id, patch) {
          const d = await c.findOneAndUpdate({ _id: id }, { $set: patch }, { returnDocument: "after" });
          return d ? toDoc(d) : null;
        },
        async remove(id) {
          return (await c.deleteOne({ _id: id })).deletedCount > 0;
        },
      };
    },
    async ping() {
      await mdb.command({ ping: 1 });
    },
    async close() {
      await client.close();
    },
  };
}

/** Shared app-wide connection. */
export const db = await openDb(process.env.DATABASE_URL ?? "sqlite://:memory:");
