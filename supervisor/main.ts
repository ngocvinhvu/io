/** Supervisor (PID 1): seeds the workspace, runs the app, watches it, and hosts the control plane. */
import { heal } from "./agents/healer";
import { config, runtime } from "./config";
import { startControl } from "./control";
import { Observer } from "./observer";
import { ManagedProcess } from "./process";
import { ensureWorkspace } from "./workspace";

await ensureWorkspace();

const observer = new Observer();
const app = new ManagedProcess("app", {
  cwd: config.workspace,
  port: config.appPort,
  env: { DATABASE_URL: config.databaseUrl },
  hot: true,
  autoRestart: true,
  onLine: (line, stream) => {
    observer.push("app", stream, line);
    (stream === "stderr" ? process.stderr : process.stdout).write(`[app] ${line}\n`);
  },
});
app.start();

// Give the app a moment to boot before healthchecks count.
setTimeout(
  () => observer.startHealthcheck(`http://127.0.0.1:${config.appPort}/healthz`, () => app.status === "running"),
  15_000,
);

observer.onIncident((inc) => {
  if (runtime.autoHeal && inc.status === "open" && inc.count >= config.healThreshold) {
    console.log(`[observer] auto-healing incident ${inc.id}: ${inc.title}`);
    heal(inc, observer);
  }
});

startControl({ app, observer });
console.log(
  `[supervisor] app :${config.appPort} | workspace ${config.workspace} | db ${config.databaseUrl.split(":")[0]} | llm ${config.llm.provider}/${config.llm.model || "(unset)"} | autoHeal ${runtime.autoHeal}`,
);

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    console.log(`[supervisor] ${sig}: stopping`);
    await app.stop();
    process.exit(0);
  });
}
