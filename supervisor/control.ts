/** Control UI + API on CONTROL_PORT. Treat it as admin access: it can rewrite and run code. */
import { timingSafeEqual } from "node:crypto";
import { draftPrd, implementPrd } from "./agents/builder";
import { heal } from "./agents/healer";
import { config, runtime } from "./config";
import { getJob, listJobs } from "./jobs";
import type { Observer } from "./observer";
import type { ManagedProcess } from "./process";
import ui from "./ui/index.html";
import { history, rollback } from "./workspace";

type Handler = (req: Request & { params: Record<string, string> }) => Response | Promise<Response>;

function authorized(req: Request): boolean {
  if (!config.controlToken) return true;
  const given = Buffer.from(req.headers.get("x-control-token") ?? "");
  const want = Buffer.from(config.controlToken);
  return given.length === want.length && timingSafeEqual(given, want);
}

const api =
  (fn: Handler): Handler =>
  async (req) => {
    if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
    try {
      return await fn(req);
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 400 });
    }
  };

const body = async (req: Request) => (await req.json().catch(() => ({}))) as Record<string, any>;

export function startControl({ app, observer }: { app: ManagedProcess; observer: Observer }) {
  const server = Bun.serve({
    port: config.controlPort,
    development: false,
    routes: {
      "/": ui,
      "/api/status": api(() =>
        Response.json({
          app: { status: app.status, restarts: app.restarts, port: config.appPort },
          llm: { provider: config.llm.provider, model: config.llm.model },
          db: config.databaseUrl.split(":")[0],
          autoHeal: runtime.autoHeal,
          authRequired: !!config.controlToken,
        }),
      ),
      "/api/settings": {
        POST: api(async (req) => {
          const b = await body(req);
          if (typeof b.autoHeal === "boolean") runtime.autoHeal = b.autoHeal;
          return Response.json({ autoHeal: runtime.autoHeal });
        }),
      },
      "/api/logs": api((req) => {
        const since = Number(new URL(req.url).searchParams.get("since") ?? 0);
        return Response.json(observer.since(since));
      }),
      "/api/incidents": api(() =>
        Response.json([...observer.incidents.values()].sort((a, b) => b.lastSeen - a.lastSeen)),
      ),
      "/api/incidents/:id/heal": {
        POST: api((req) => {
          const inc = observer.incidents.get(req.params.id);
          if (!inc) return Response.json({ error: "not found" }, { status: 404 });
          if (inc.status === "healing") return Response.json({ error: "already healing" }, { status: 409 });
          return Response.json(heal(inc, observer));
        }),
      },
      "/api/incidents/:id/ignore": {
        POST: api((req) => {
          const inc = observer.incidents.get(req.params.id);
          if (!inc) return Response.json({ error: "not found" }, { status: 404 });
          inc.status = "ignored";
          return Response.json(inc);
        }),
      },
      "/api/prd": {
        POST: api(async (req) => {
          const { request } = await body(req);
          if (!request?.trim()) throw new Error("request is required");
          return Response.json(draftPrd(String(request)));
        }),
      },
      "/api/build": {
        POST: api(async (req) => {
          const { prd } = await body(req);
          if (!prd?.trim()) throw new Error("prd is required");
          return Response.json(implementPrd(String(prd)));
        }),
      },
      "/api/jobs": api(() => Response.json(listJobs())),
      "/api/jobs/:id": api((req) => {
        const job = getJob(req.params.id);
        return job ? Response.json(job) : Response.json({ error: "not found" }, { status: 404 });
      }),
      "/api/history": api(async () => Response.json(await history())),
      "/api/rollback": {
        POST: api(async (req) => {
          const { commit } = await body(req);
          return Response.json({ head: await rollback(String(commit)) });
        }),
      },
    },
    fetch: () => new Response("Not found", { status: 404 }),
  });
  console.log(`[control] UI on http://localhost:${server.port}${config.controlToken ? "" : "  (WARNING: CONTROL_TOKEN not set)"}`);
  return server;
}
