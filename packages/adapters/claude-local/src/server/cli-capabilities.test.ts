import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  claudeCommandSupportsEffortFlag,
  readClaudeCommandVersion,
  resetClaudeCliCapabilitiesCacheForTests,
  resolveBundledClaudeExecutable,
} from "./cli-capabilities.js";

const directories: string[] = [];

afterEach(() => {
  resetClaudeCliCapabilitiesCacheForTests();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function slowClaude() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "paperclip-slow-claude-"));
  directories.push(cwd);
  const command = path.join(cwd, "claude");
  writeFileSync(command, `#!${process.execPath}\nsetTimeout(() => {
  console.log(process.argv.includes("--version") ? "2.1.284 (test CLI)" : "Usage: claude --effort <level>");
}, 1500);\n`);
  chmodSync(command, 0o755);
  return { runId: "capability-probe", command, target: null, cwd, env: {}, graceSec: 1 };
}

// This fixture is a real executable. Windows does not use POSIX shebang files.
describe.skipIf(process.platform === "win32")("Claude CLI capability probe budgets", () => {
  it("allows a slow version and effort probe with an unlimited run timeout", async () => {
    const input = { ...slowClaude(), timeoutSec: 0 };
    await expect(readClaudeCommandVersion(input)).resolves.toBe("2.1.284");
    await expect(claudeCommandSupportsEffortFlag(input)).resolves.toBe(true);
  }, 30_000);

  it("retains an explicit shorter positive timeout", async () => {
    const input = { ...slowClaude(), timeoutSec: 1 };
    await expect(readClaudeCommandVersion(input)).resolves.toBeNull();
    await expect(claudeCommandSupportsEffortFlag(input)).resolves.toBeNull();
  }, 30_000);
});

describe.skipIf(process.platform === "win32")("bundled Claude executable", () => {
  function npmTree(withBinary: boolean) {
    const root = mkdtempSync(path.join(os.tmpdir(), "paperclip-bundled-claude-"));
    directories.push(root);
    const writePackage = (dir: string, manifest: Record<string, unknown>) => {
      mkdirSync(path.join(root, dir), { recursive: true });
      writeFileSync(path.join(root, dir, "package.json"), JSON.stringify(manifest));
    };
    writePackage("node_modules/@agentclientprotocol/claude-agent-acp", { exports: { "./*": "./*" } });
    writePackage("node_modules/@anthropic-ai/claude-agent-sdk", { exports: { ".": { default: "./sdk.mjs" } } });
    writeFileSync(path.join(root, "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs"), "");
    const glibc = process.platform !== "linux"
      || Boolean((process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime);
    const binaryDir = `node_modules/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${glibc ? "" : "-musl"}`;
    writePackage(binaryDir, {});
    if (withBinary) writeFileSync(path.join(root, binaryDir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    return { from: path.join(root, "index.js"), binary: path.join(root, binaryDir, "claude") };
  }

  it("resolves this platform's Claude binary through the ACP bridge's SDK", async () => {
    const tree = npmTree(true);
    await expect(resolveBundledClaudeExecutable(tree.from)).resolves.toBe(tree.binary);
  });

  it("returns null when the platform package has no executable", async () => {
    await expect(resolveBundledClaudeExecutable(npmTree(false).from)).resolves.toBeNull();
  });
});
