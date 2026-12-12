import { expect, test } from "bun:test";
import { openDb } from "../db";

test("collection CRUD and filtering", async () => {
  const db = await openDb("sqlite://:memory:");
  const c = db.collection<{ text: string; done: boolean }>("items");

  const a = await c.insert({ text: "a", done: false });
  await c.insert({ text: "b", done: true });

  expect((await c.find()).length).toBe(2);
  expect((await c.find({ done: true })).map((d) => d.text)).toEqual(["b"]);
  expect((await c.get(a.id))?.text).toBe("a");

  expect((await c.update(a.id, { done: true }))?.done).toBe(true);
  expect(await c.remove(a.id)).toBe(true);
  expect(await c.get(a.id)).toBeNull();
  await db.close();
});

test("rejects unsafe collection names", async () => {
  const db = await openDb("sqlite://:memory:");
  expect(() => db.collection('x"; drop table y; --')).toThrow();
  await db.close();
});
