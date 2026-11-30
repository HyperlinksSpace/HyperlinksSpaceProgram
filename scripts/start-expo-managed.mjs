import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

const EXPO_PORT = "8081";

function killProcessTree(pid) {
  return new Promise((resolve) => {
    if (!pid) {
      resolve();
      return;
    }

    if (process.platform === "win32") {
      const killer = spawn("cmd", ["/c", "taskkill", "/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
      killer.on("close", () => resolve());
      return;
    }

    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Ignore: process may already be gone.
    }
    resolve();
  });
}

function killProcessTreeSync(pid) {
  if (!pid) return;

  if (process.platform === "win32") {
    spawnSync("cmd", ["/c", "taskkill", "/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
    });
    return;
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Ignore: process may already be gone.
  }
}

function resolveVercelSpawn() {
  // Prefer a global `vercel` binary. `npm start` prepends node_modules/.bin, so a
  // bare `vercel` often hits local CLI 38, which rejects tokens from CLI 58+ login.
  const which = spawnSync(process.platform === "win32" ? "where" : "which", ["vercel"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const candidates = (which.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const nodeModulesMarker = `${path.sep}node_modules${path.sep}`;
  const globalCandidates = candidates.filter((line) => !line.includes(nodeModulesMarker));
  const fromPath =
    (process.platform === "win32"
      ? globalCandidates.find((line) => /\.(cmd|bat)$/i.test(line))
      : null) ??
    globalCandidates[0] ??
    candidates[0];
  if (fromPath && !fromPath.includes(nodeModulesMarker)) {
    const needsShell = process.platform === "win32" || /\.(cmd|bat)$/i.test(fromPath);
    return {
      command: fromPath,
      args: ["dev", "--yes"],
      shell: needsShell,
    };
  }
  // Last resort: run the newest vercel via npx so auth matches `vercel login`.
  return {
    command: process.platform === "win32" ? "npx.cmd" : "npx",
    args: ["--yes", "vercel@58", "dev", "--yes"],
    shell: process.platform === "win32",
  };
}

function withDevHeap(env) {
  const heapFlag = "--max-old-space-size=8192";
  const existing = typeof env.NODE_OPTIONS === "string" ? env.NODE_OPTIONS : "";
  if (/\b--max-old-space-size=\d+\b/.test(existing)) {
    return {
      ...env,
      NODE_OPTIONS: existing.replace(
        /\b--max-old-space-size=\d+\b/g,
        heapFlag,
      ),
    };
  }
  return {
    ...env,
    NODE_OPTIONS: `${existing} ${heapFlag}`.trim(),
  };
}

async function main() {
  const expoCliPath = path.resolve(process.cwd(), "node_modules", "expo", "bin", "cli");
  const vercelSpawn = resolveVercelSpawn();
  const childEnv = withDevHeap(process.env);
  const expo = spawn(process.execPath, [expoCliPath, "start", "--port", EXPO_PORT], {
    stdio: "inherit",
    env: childEnv,
  });
  const vercel = spawn(vercelSpawn.command, vercelSpawn.args, {
    stdio: "inherit",
    shell: vercelSpawn.shell,
    env: {
      ...childEnv,
      TS_NODE_PROJECT: "api/tsconfig.json",
    },
  });
  const children = [expo, vercel];

  let shuttingDown = false;
  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    await Promise.all(children.map((child) => killProcessTree(child.pid)));
    process.exit(exitCode);
  };

  process.on("exit", () => {
    for (const child of children) {
      killProcessTreeSync(child.pid);
    }
  });
  process.on("SIGINT", () => {
    void shutdown(130);
  });
  process.on("SIGTERM", () => {
    void shutdown(143);
  });

  expo.on("exit", (code) => {
    if (shuttingDown) return;
    void shutdown(code ?? 0);
  });
  vercel.on("exit", (code) => {
    if (shuttingDown) return;
    void shutdown(code ?? 0);
  });
}

void main();
