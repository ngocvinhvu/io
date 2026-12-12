import { db } from "./db";
import index from "./public/index.html";

interface Note {
  text: string;
  createdAt: string;
}

const notes = db.collection<Note>("notes");

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  development: false,
  routes: {
    "/": index,

    // Required by the supervisor. Keep it cheap and always 200 when healthy.
    "/healthz": async () => {
      await db.ping();
      return Response.json({ ok: true, db: db.kind });
    },

    "/api/notes": {
      GET: async () => Response.json(await notes.find()),
      POST: async (req) => {
        const body = (await req.json().catch(() => null)) as { text?: unknown } | null;
        const text = typeof body?.text === "string" ? body.text.trim() : "";
        if (!text) return Response.json({ error: "text is required" }, { status: 400 });
        const note = await notes.insert({ text, createdAt: new Date().toISOString() });
        return Response.json(note, { status: 201 });
      },
    },

    "/api/notes/:id": {
      DELETE: async (req) =>
        (await notes.remove(req.params.id))
          ? new Response(null, { status: 204 })
          : Response.json({ error: "not found" }, { status: 404 }),
    },
  },
  fetch: () => Response.json({ error: "not found" }, { status: 404 }),
  // Unhandled errors are logged with a stack trace; the supervisor's observer picks them up.
  error(err) {
    console.error(err);
    return Response.json({ error: "internal error" }, { status: 500 });
  },
});

console.log(`app listening on :${server.port} (db=${db.kind})`);
