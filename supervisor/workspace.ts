/** Git-backed workspace: seeding, candidate worktrees, promotion, history, rollback. */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { config } from "./config";

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const p = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed: ${(err || out).trim()}`);
  return out.trim();
}

const BOT = ["-c", "user.name=self-aware-bot", "-c", "user.email=bot@self-aware.local"];

export async function ensureWorkspace() {
  mkdirSync(config.workspace, { recursive: true });
  mkdirSync(config.dataDir, { recursive: true });
  if (existsSync(join(config.workspace, ".git"))) return;

  console.log(`[workspace] seeding ${config.workspace} from ${config.seedDir}`);
  cpSync(config.seedDir, config.workspace, {
    recursive: true,
    filter: (src) => !src.split(/[\\/]/).includes(".git"),
  });
  await git(config.workspace, "init", "-b", "main");
  await git(config.workspace, "add", "-A");
  await git(config.workspace, ...BOT, "commit", "-m", "seed: initial application");
}

/** Reject anything that could escape the project or touch tooling directories. */
export function safeRelPath(p: string): string {
  const n = normalize(p).replace(/\\/g, "/").replace(/^\.\//, "");
  if (!n || isAbsolute(p) || n.startsWith("../") || n === ".." || n.includes("/../")) {
    throw new Error(`Unsafe path from LLM: ${p}`);
  }
  if (/^(\.git|node_modules)(\/|$)/.test(n)) throw new Error(`Path not editable: ${p}`);
  return n;
}

const TEXT_EXT = /\.(ts|tsx|js|jsx|mjs|html|css|json|md|sql|txt|yaml|yml)$/i;
const SKIP = /(^|\/)(bun\.lockb?|package-lock\.json)$/;

export interface SourceFile {
  path: string;
  content: string;
}

/** Tracked text files of a checkout, capped at contextCharLimit. */
export async function readSources(dir: string): Promise<{ files: SourceFile[]; omitted: string[] }> {
  const list = (await git(dir, "ls-files")).split("\n").filter((f) => f && TEXT_EXT.test(f) && !SKIP.test(f));
  const files: SourceFile[] = [];
  const omitted: string[] = [];
  let total = 0;
  for (const path of list) {
    const content = readFileSync(join(dir, path), "utf8");
    if (total + content.length > config.contextCharLimit) {
      omitted.push(path);
      continue;
    }
    total += content.length;
    files.push({ path, content });
  }
  return { files, omitted };
}

export interface FileChange {
  path: string;
  content?: string;
  delete?: boolean;
}

export function applyFiles(dir: string, changes: FileChange[]) {
  for (const c of changes) {
    const target = join(dir, safeRelPath(c.path));
    if (c.delete) {
      rmSync(target, { force: true });
    } else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, c.content ?? "");
    }
  }
}

/** Fresh detached worktree of workspace HEAD, sharing the workspace's node_modules. */
export async function createCandidate(): Promise<string> {
  const dir = config.candidateDir;
  await git(config.workspace, "worktree", "remove", "--force", dir).catch(() => {});
  rmSync(dir, { recursive: true, force: true });
  await git(config.workspace, "worktree", "prune");
  mkdirSync(dirname(dir), { recursive: true });
  await git(config.workspace, "worktree", "add", "--detach", dir, "HEAD");
  const nm = join(config.workspace, "node_modules");
  if (existsSync(nm)) symlinkSync(nm, join(dir, "node_modules"), "junction");
  return dir;
}

/** Commit in the candidate worktree, then fast-forward the live workspace (triggers hot reload). */
export async function promoteCandidate(dir: string, message: string): Promise<string> {
  await git(dir, "add", "-A");
  await git(dir, ...BOT, "commit", "-m", message);
  const hash = await git(dir, "rev-parse", "HEAD");
  await git(config.workspace, "merge", "--ff-only", hash);
  return hash;
}

export async function history(limit = 30) {
  const out = await git(config.workspace, "log", `-n${limit}`, "--date=iso-strict", "--pretty=format:%H%x1f%ad%x1f%s");
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [hash, date, subject] = l.split("\x1f");
      return { hash, date, subject };
    });
}

export async function rollback(hash: string): Promise<string> {
  if (!/^[0-9a-f]{7,40}$/.test(hash)) throw new Error("invalid commit hash");
  await git(config.workspace, ...BOT, "revert", "--no-edit", hash);
  return git(config.workspace, "rev-parse", "HEAD");
}
