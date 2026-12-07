#!/usr/bin/env node

// apps/companion/launcher.mjs
import { spawn } from "node:child_process";
import { existsSync as existsSync2 } from "node:fs";
import { createHash as createHash2 } from "node:crypto";
import {
  access as access2,
  lstat as lstat2,
  mkdir as mkdir2,
  mkdtemp,
  readFile as readFile2,
  readdir as readdir2,
  readlink as readlink2,
  rename as rename2,
  rm as rm2,
  symlink as symlink2,
  unlink as unlink2,
  writeFile as writeFile2
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as join2, resolve as resolve2 } from "node:path";
import { fileURLToPath } from "node:url";

// apps/companion/companion-update.mjs
function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(value ?? "").trim());
  return match === null ? void 0 : [Number(match[1]), Number(match[2]), Number(match[3])];
}
function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (a === void 0 || b === void 0) return void 0;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}
function validateCompanionManifest(manifest) {
  if (manifest?.schema !== 1 || manifest?.name !== "she-companion") throw new Error("invalid companion manifest");
  if (parseVersion(manifest.version) === void 0) throw new Error("companion manifest version is invalid");
  if (typeof manifest.bundle?.file !== "string" || manifest.bundle.file.trim() === "") throw new Error("companion manifest bundle.file is missing");
  if (manifest.bundle.url !== void 0 && (typeof manifest.bundle.url !== "string" || manifest.bundle.url.trim() === "")) {
    throw new Error("companion manifest bundle.url is invalid");
  }
  if (manifest.bundle.fallbackUrl !== void 0 && (typeof manifest.bundle.fallbackUrl !== "string" || manifest.bundle.fallbackUrl.trim() === "")) {
    throw new Error("companion manifest bundle.fallbackUrl is invalid");
  }
  if (!/^[a-f0-9]{64}$/i.test(String(manifest.bundle?.sha256 ?? ""))) throw new Error("companion manifest bundle.sha256 is invalid");
  return manifest;
}
function resolveCompanionAssetUrl(manifestUrl2, asset, label = "asset") {
  if (typeof asset?.file !== "string" || asset.file.trim() === "") throw new Error(`companion manifest ${label}.file is missing`);
  const declared = typeof asset.url === "string" ? asset.url.trim() : "";
  let url;
  try {
    url = new URL(declared === "" ? asset.file : declared, manifestUrl2);
  } catch {
    throw new Error(`companion manifest ${label}.url is invalid`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:" && url.protocol !== "file:") {
    throw new Error(`companion manifest ${label}.url must use http(s) or file://`);
  }
  return url.href;
}
function resolveCompanionAssetFallbackUrl(manifestUrl2, asset, label = "asset") {
  const declared = typeof asset?.fallbackUrl === "string" ? asset.fallbackUrl.trim() : "";
  if (declared === "") return void 0;
  let url;
  try {
    url = new URL(declared, manifestUrl2);
  } catch {
    throw new Error(`companion manifest ${label}.fallbackUrl is invalid`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:" && url.protocol !== "file:") {
    throw new Error(`companion manifest ${label}.fallbackUrl must use http(s) or file://`);
  }
  return url.href;
}
function companionAssetUrls(manifestUrl2, asset, label = "asset") {
  const primary = resolveCompanionAssetUrl(manifestUrl2, asset, label);
  const fallback = resolveCompanionAssetFallbackUrl(manifestUrl2, asset, label);
  return fallback === void 0 || fallback === primary ? [primary] : [primary, fallback];
}
var SHE_COMPANION_CHANNEL_MANIFEST = "https://pancong0711.github.io/she/companion-release-manifest.json";
function validateCompanionManifestUrl(value) {
  const text = String(value ?? "").trim();
  if (text.startsWith("file://")) return text;
  if (text === SHE_COMPANION_CHANNEL_MANIFEST) return text;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error("companion manifest URL is invalid");
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") {
    throw new Error("companion manifest URL must be the SHE Pages channel or an https://github.com release URL");
  }
  if (!url.pathname.startsWith("/pancong0711/she/releases/download/")) {
    throw new Error("companion manifest URL must point to the SHE GitHub release downloads");
  }
  return text;
}

// apps/companion/companion-installer.mjs
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  access,
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
  unlink,
  writeFile
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
var execFileAsync = promisify(execFile);
function isSafeCompanionVersion(value) {
  return /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(String(value ?? "").trim());
}
async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
async function sha256File(path) {
  const hash = createHash("sha256");
  await new Promise((resolvePromise, reject) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolvePromise);
  });
  return hash.digest("hex");
}
async function removePath(path) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || info.isFile()) {
      await unlink(path);
      return;
    }
    await rm(path, { recursive: true, force: true });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}
async function replaceCurrentPointer(installRoot2, version, platform = process.platform) {
  const current = join(installRoot2, "current");
  const destination = join(installRoot2, "versions", version);
  const previousTarget = await readlink(current).catch(() => void 0);
  if (platform === "win32") {
    try {
      await execFileAsync("cmd", ["/c", "rmdir", current]);
    } catch {
      await removePath(current);
    }
    await symlink(destination, current, "junction");
  } else {
    await removePath(current);
    await symlink(join("versions", version), current, "dir");
  }
  return previousTarget;
}
async function extractArchive(archivePath, targetDir) {
  await mkdir(targetDir, { recursive: true, mode: 448 });
  await execFileAsync("tar", ["-xzf", resolve(archivePath), "-C", resolve(targetDir)], {
    timeout: 12e4,
    maxBuffer: 4 * 1024 * 1024,
    encoding: "utf8"
  });
}
async function findExtractedBundle(tempDir) {
  const entries = await readdir(tempDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("she-companion-")) continue;
    const candidate = join(tempDir, entry.name);
    if (await pathExists(join(candidate, "VERSION")) && await pathExists(join(candidate, "apps/companion/server.mjs"))) {
      return candidate;
    }
  }
  return void 0;
}
async function installCompanionBundle(options) {
  const installRoot2 = resolve(String(options.installRoot ?? ""));
  if (installRoot2 === "") throw new Error("companion install root is required");
  const archivePath = resolve(String(options.archivePath ?? ""));
  const expectedVersion = String(options.expectedVersion ?? "").trim();
  if (!isSafeCompanionVersion(expectedVersion)) throw new Error("companion version is invalid");
  if (!await pathExists(archivePath)) throw new Error(`companion archive does not exist: ${archivePath}`);
  if (options.expectedSha256 !== void 0) {
    const actual = await sha256File(archivePath);
    if (actual !== String(options.expectedSha256).toLowerCase()) {
      throw new Error(`companion bundle SHA-256 mismatch: expected ${String(options.expectedSha256)} got ${actual}`);
    }
  }
  const staging = join(installRoot2, "staging");
  await mkdir(staging, { recursive: true, mode: 448 });
  const tempDir = join(staging, `extract-${randomUUID()}`);
  try {
    await extractArchive(archivePath, tempDir);
    const bundleDir = await findExtractedBundle(tempDir);
    if (bundleDir === void 0) throw new Error("invalid companion bundle: missing version/server entrypoint");
    const bundledVersion = (await readFile(join(bundleDir, "VERSION"), "utf8")).trim();
    if (bundledVersion !== expectedVersion) {
      throw new Error(`companion bundle version mismatch: expected ${expectedVersion} got ${bundledVersion}`);
    }
    const destination = join(installRoot2, "versions", expectedVersion);
    await mkdir(join(installRoot2, "versions"), { recursive: true, mode: 448 });
    if (await pathExists(destination)) await rm(destination, { recursive: true, force: true });
    await rename(bundleDir, destination);
    const previousTarget = await replaceCurrentPointer(installRoot2, expectedVersion, options.platform ?? process.platform);
    await writeFile(join(installRoot2, "state.json"), `${JSON.stringify({
      schema: 1,
      current: expectedVersion,
      installedAt: (/* @__PURE__ */ new Date()).toISOString(),
      ...options.sourceArchive === void 0 ? {} : { sourceArchive: options.sourceArchive }
    }, null, 2)}
`, { mode: 384 });
    await writeCompanionCommand({ installRoot: installRoot2, binDir: options.binDir, platform: options.platform ?? process.platform });
    await pruneCompanionVersions(installRoot2, [expectedVersion, previousTarget]);
    return { version: expectedVersion, previousTarget, destination };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => void 0);
  }
}
async function pruneCompanionVersions(installRoot2, keepTargets = []) {
  const versionsDir = join(resolve(String(installRoot2 ?? "")), "versions");
  const keep = new Set(keepTargets.filter((value) => typeof value === "string" && value.trim() !== "").map((value) => value.replace(/\\/g, "/").split("/").pop()));
  let entries;
  try {
    entries = await readdir(versionsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const removed = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || keep.has(entry.name)) continue;
    await rm(join(versionsDir, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }
  return removed;
}
async function writeCompanionCommand(options) {
  const installRoot2 = resolve(String(options.installRoot ?? ""));
  const launcherPath = join(installRoot2, "launcher.mjs");
  if (!await pathExists(launcherPath)) return;
  const binDir2 = options.binDir === void 0 || String(options.binDir).trim() === "" ? join(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".local", "bin") : resolve(String(options.binDir));
  await mkdir(binDir2, { recursive: true, mode: 448 });
  if ((options.platform ?? process.platform) === "win32") {
    const command2 = join(binDir2, "she.cmd");
    const legacy2 = join(binDir2, "she-companion.cmd");
    const sheHome2 = resolve(installRoot2, "..");
    const body2 = `@echo off\r
set "SHE_HOME=${sheHome2}"\r
set "SHE_COMPANION_ROOT=${installRoot2}"\r
set "SHE_BIN_DIR=${binDir2}"\r
node "%SHE_COMPANION_ROOT%\\launcher.mjs" %*\r
`;
    await writeFile(command2, body2, { mode: 384 });
    await writeFile(legacy2, body2, { mode: 384 });
    return command2;
  }
  const command = join(binDir2, "she");
  const legacy = join(binDir2, "she-companion");
  const sheHome = resolve(installRoot2, "..");
  const body = `#!/usr/bin/env bash
set -euo pipefail
export SHE_HOME=${JSON.stringify(sheHome)}
export SHE_COMPANION_ROOT=${JSON.stringify(installRoot2)}
export SHE_BIN_DIR=${JSON.stringify(binDir2)}
export SHE_CORE_ROOT="\${SHE_CORE_ROOT:-$SHE_HOME/core}"
export SHE_CONFIG_HOME="\${SHE_CONFIG_HOME:-$SHE_HOME/config}"
export SHE_STATE_HOME="\${SHE_STATE_HOME:-$SHE_HOME/state}"
export SHE_RUNTIME_DIR="\${SHE_RUNTIME_DIR:-$SHE_HOME/run}"
export SHE_WORKSPACE_ROOT="\${SHE_WORKSPACE_ROOT:-$SHE_HOME/workspaces}"
exec node "$SHE_COMPANION_ROOT/launcher.mjs" "$@"
`;
  await writeFile(command, body, { mode: 448 });
  await chmod(command, 493);
  await writeFile(legacy, body, { mode: 448 });
  await chmod(legacy, 493);
  return command;
}

// apps/companion/paths.mjs
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
function valueOf(env, key) {
  const value = env?.[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : void 0;
}
function pathApi(platform) {
  return platform === "win32" ? win32 : posix;
}
function resolveSheHome(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  const api = pathApi(platform);
  const home = options.home ?? valueOf(env, "HOME") ?? valueOf(env, "USERPROFILE") ?? homedir();
  const explicit = valueOf(env, "SHE_HOME");
  if (explicit !== void 0) return api.resolve(explicit);
  if (platform === "win32") {
    const localAppData = valueOf(env, "LOCALAPPDATA") ?? api.join(home, "AppData", "Local");
    return api.resolve(localAppData, "SHE");
  }
  const dataHome = valueOf(env, "XDG_DATA_HOME") ?? api.join(home, ".local", "share");
  return api.resolve(dataHome, "she");
}
function legacyShePaths(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  const api = pathApi(platform);
  const home = options.home ?? valueOf(env, "HOME") ?? valueOf(env, "USERPROFILE") ?? homedir();
  const localAppData = valueOf(env, "LOCALAPPDATA") ?? api.join(home, "AppData", "Local");
  const dataHome = valueOf(env, "XDG_DATA_HOME") ?? api.join(home, ".local", "share");
  const configHome = valueOf(env, "XDG_CONFIG_HOME") ?? api.join(home, ".config");
  const stateHome = valueOf(env, "XDG_STATE_HOME") ?? api.join(home, ".local", "state");
  const appRoot = platform === "win32" ? api.resolve(localAppData, "she", "companion") : api.resolve(dataHome, "she", "companion");
  return {
    appRoot,
    coreRoot: api.resolve(dataHome, "she", "core"),
    configRoot: api.resolve(configHome, "she"),
    stateRoot: api.resolve(stateHome, "she"),
    binDir: platform === "win32" ? api.resolve(localAppData, "she", "bin") : api.resolve(home, ".local", "bin"),
    workspaceRoot: api.resolve(dataHome, "she", "workspaces"),
    sandboxRoot: api.resolve(dataHome, "she", "sandboxes"),
    migrationRecordRoot: api.resolve(dataHome, "she", "migrations")
  };
}
function existingOr(defaultPath, legacyPath, exists) {
  return exists(defaultPath) || !exists(legacyPath) ? defaultPath : legacyPath;
}
var UNIX_SOCKET_PATH_MAX_BYTES = 100;
function runtimeDirectoryFits(api, directory) {
  if (!api.isAbsolute(directory)) return false;
  const sockets = [
    api.join(directory, "model-proxy.sock"),
    api.join(directory, "control.sock"),
    api.join(directory, "broker.sock"),
    api.join(directory, "agent-sockets", `${"x".repeat(20)}.sock`)
  ];
  return sockets.every((path) => Buffer.byteLength(path, "utf8") <= UNIX_SOCKET_PATH_MAX_BYTES);
}
function chooseRuntimeRoot(api, candidate, home, platform) {
  if (platform === "win32" || runtimeDirectoryFits(api, candidate)) return candidate;
  const uid = typeof process.getuid === "function" ? process.getuid() : void 0;
  const fallbacks = [
    uid === void 0 ? void 0 : api.join(`/run/user/${uid}`, "she"),
    api.join(home, ".she-runtime")
  ].filter((value) => value !== void 0);
  for (const fallback of fallbacks) {
    if (runtimeDirectoryFits(api, fallback) && (existsSync(fallback) || existsSync(api.dirname(fallback)))) return fallback;
  }
  return candidate;
}
function resolveShePaths(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  const api = pathApi(platform);
  const exists = options.exists ?? existsSync;
  const home = options.home ?? valueOf(env, "HOME") ?? valueOf(env, "USERPROFILE") ?? homedir();
  const sheHome = resolveSheHome(env, { platform, home });
  const legacy = legacyShePaths(env, { platform, home });
  const envPath = (key, fallback) => {
    const override = valueOf(env, key);
    return override === void 0 ? fallback : api.resolve(override);
  };
  const appRoot = envPath("SHE_COMPANION_ROOT", existingOr(api.join(sheHome, "app"), legacy.appRoot, exists));
  const coreRoot = envPath("SHE_CORE_ROOT", existingOr(api.join(sheHome, "core"), legacy.coreRoot, exists));
  const configRoot = envPath("SHE_CONFIG_HOME", existingOr(api.join(sheHome, "config"), legacy.configRoot, exists));
  const stateRoot = envPath("SHE_STATE_HOME", existingOr(api.join(sheHome, "state"), legacy.stateRoot, exists));
  const workspaceRoot = envPath("SHE_WORKSPACE_ROOT", existingOr(api.join(sheHome, "workspaces"), legacy.workspaceRoot, exists));
  const sandboxRoot = envPath("SHE_SANDBOX_ROOT", existingOr(api.join(sheHome, "sandboxes"), legacy.sandboxRoot, exists));
  const migrationRecordRoot = envPath("SHE_MIGRATION_RECORD_ROOT", existingOr(api.join(sheHome, "migrations"), legacy.migrationRecordRoot, exists));
  const runtimeOverride = valueOf(env, "SHE_RUNTIME_DIR");
  const xdgRuntime = valueOf(env, "XDG_RUNTIME_DIR");
  const runtimeCandidate = runtimeOverride !== void 0 ? api.resolve(runtimeOverride) : xdgRuntime !== void 0 ? api.resolve(xdgRuntime, "she") : api.join(sheHome, "run");
  const runtimeRoot = chooseRuntimeRoot(api, runtimeCandidate, home, platform);
  const legacyAppSelected = appRoot === legacy.appRoot;
  const binDir2 = envPath("SHE_BIN_DIR", legacyAppSelected && exists(legacy.binDir) ? legacy.binDir : api.join(sheHome, "bin"));
  return {
    home: sheHome,
    appRoot,
    coreRoot,
    configRoot,
    stateRoot,
    runtimeRoot,
    workspaceRoot,
    sandboxRoot,
    migrationRecordRoot,
    binDir: binDir2,
    legacy
  };
}
function defaultSheHomePointerPath(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  const api = pathApi(platform);
  const home = options.home ?? valueOf(env, "HOME") ?? valueOf(env, "USERPROFILE") ?? homedir();
  const explicit = valueOf(env, "SHE_HOME_POINTER");
  if (explicit !== void 0) return api.resolve(explicit);
  if (platform === "win32") {
    const appData = valueOf(env, "APPDATA") ?? api.join(home, "AppData", "Roaming");
    return api.resolve(appData, "SHE", "home.json");
  }
  const configHome = valueOf(env, "XDG_CONFIG_HOME") ?? api.join(home, ".config");
  return api.resolve(configHome, "she", "home.json");
}
function readSheHomePointer(env = process.env, options = {}) {
  try {
    const parsed = JSON.parse(readFileSync(defaultSheHomePointerPath(env, options), "utf8"));
    if (parsed?.schema !== 1 || typeof parsed?.sheHome !== "string" || parsed.sheHome.trim() === "") return void 0;
    return pathApi(options.platform ?? process.platform).resolve(parsed.sheHome);
  } catch {
    return void 0;
  }
}

// apps/companion/launcher.mjs
var LAUNCHER_VERSION = "2";
var RESTART_EXIT_CODE = 75;
var STARTUP_GRACE_MS = 2e4;
var paths = resolveShePaths(process.env);
var pointerPath = defaultSheHomePointerPath(process.env);
var installRoot = resolve2(process.env.SHE_COMPANION_ROOT?.trim() || paths.appRoot);
var binDir = resolve2(process.env.SHE_BIN_DIR?.trim() || paths.binDir);
var currentPath = join2(installRoot, "current");
var pendingPath = join2(installRoot, "update-pending.json");
var port = Number(process.env.SHE_PWA_PORT ?? 8787);
var manifestUrl = process.env.SHE_COMPANION_MANIFEST_URL?.trim() || "https://pancong0711.github.io/she/companion-release-manifest.json";
function refreshInstallRootFromPointer() {
  const pointerHome = readSheHomePointer();
  if (pointerHome === void 0) return false;
  const nextRoot = resolve2(pointerHome, "app");
  if (!existsSync2(join2(nextRoot, "current"))) return false;
  installRoot = nextRoot;
  binDir = resolve2(pointerHome, "bin");
  currentPath = join2(installRoot, "current");
  pendingPath = join2(installRoot, "update-pending.json");
  return true;
}
var checkUpdateOnStart = process.env.SHE_LAUNCHER_UPDATE_ON_START !== "0";
var child;
var shuttingDown = false;
var restarts = 0;
function log(message) {
  process.stdout.write(`[she-launcher] ${message}
`);
}
function describeNetworkError(error) {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  return cause instanceof Error ? `${error.message} (${cause.message})` : error.message;
}
function runCurl(args, timeoutMs) {
  return new Promise((resolvePromise) => {
    const stdout = [];
    const stderr = [];
    let settled = false;
    const child2 = spawn("curl", args, { stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      child2.kill("SIGKILL");
    }, timeoutMs);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(result);
    };
    child2.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child2.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child2.on("error", (error) => finish({ ok: false, detail: error.message }));
    child2.on("close", (code) => finish({
      ok: code === 0,
      detail: Buffer.concat(stderr).toString("utf8").trim() || Buffer.concat(stdout).toString("utf8").trim() || `curl exited ${String(code)}`
    }));
  });
}
async function downloadBytesWithCurlFallback(url, timeoutMs) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  } catch (fetchError) {
    const tempDir = await mkdtemp(join2(tmpdir(), "she-launcher-download-"));
    const target = join2(tempDir, "download");
    try {
      const curl = await runCurl([
        "-fL",
        "--retry",
        "3",
        "--connect-timeout",
        "20",
        "--max-time",
        String(Math.max(1, Math.ceil(timeoutMs / 1e3))),
        "-o",
        target,
        url
      ], timeoutMs + 1e4);
      if (!curl.ok) {
        throw new Error(`fetch failed for ${url}: ${describeNetworkError(fetchError)}; curl fallback failed: ${curl.detail}`);
      }
      return await readFile2(target);
    } finally {
      await rm2(tempDir, { recursive: true, force: true }).catch(() => void 0);
    }
  }
}
async function readCurrentVersion() {
  try {
    return (await readFile2(join2(currentPath, "VERSION"), "utf8")).trim();
  } catch {
    return void 0;
  }
}
async function fetchManifest(url) {
  const validated = validateCompanionManifestUrl(url);
  const bytes = validated.startsWith("file://") ? await readFile2(new URL(validated)) : await downloadBytesWithCurlFallback(validated, 2e4);
  return validateCompanionManifest(JSON.parse(bytes.toString("utf8")));
}
async function downloadBundle(manifest) {
  const file = String(manifest.bundle.file).replace(/\\/g, "/").split("/").pop();
  if (!file) throw new Error("invalid companion bundle file name");
  const staging = join2(installRoot, "staging");
  await mkdir2(staging, { recursive: true, mode: 448 });
  const target = join2(staging, file);
  let lastError;
  for (const href of companionAssetUrls(manifestUrl, manifest.bundle, "bundle")) {
    const url = new URL(href);
    try {
      const bytes = url.protocol === "file:" ? await readFile2(url) : await downloadBytesWithCurlFallback(url.href, 12e4);
      const actual = createHash2("sha256").update(bytes).digest("hex");
      if (actual !== String(manifest.bundle.sha256).toLowerCase()) {
        throw new Error(`companion bundle SHA-256 mismatch: expected ${String(manifest.bundle.sha256)} got ${actual}`);
      }
      await writeFile2(target, bytes, { mode: 384 });
      return { path: target, sha256: actual };
    } catch (error) {
      lastError = error;
      log(`companion bundle download failed from ${url.href}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("companion bundle download failed");
}
async function cleanupStaging() {
  const staging = join2(installRoot, "staging");
  let entries;
  try {
    entries = await readdir2(staging);
  } catch {
    return;
  }
  for (const entry of entries) {
    await rm2(join2(staging, entry), { recursive: true, force: true }).catch(() => void 0);
  }
}
async function ensureInstalled(targetManifest) {
  const currentVersion = await readCurrentVersion();
  if (currentVersion === targetManifest.version) return currentVersion;
  log(`installing companion ${targetManifest.version}${currentVersion === void 0 ? "" : ` (current ${currentVersion})`}`);
  let download;
  try {
    download = await downloadBundle(targetManifest);
    await installCompanionBundle({
      archivePath: download.path,
      expectedVersion: targetManifest.version,
      expectedSha256: download.sha256,
      installRoot,
      binDir,
      platform: process.platform,
      sourceArchive: download.path.split(/[\\/]/).pop()
    });
    await writeCompanionCommand({ installRoot, binDir, platform: process.platform });
    return targetManifest.version;
  } finally {
    if (download !== void 0) await rm2(download.path, { force: true }).catch(() => void 0);
    await cleanupStaging();
  }
}
async function removeCurrentPointer() {
  try {
    const info = await lstat2(currentPath);
    if (info.isSymbolicLink() || info.isFile()) {
      if (process.platform === "win32") {
        try {
          await unlink2(currentPath);
        } catch {
          await rm2(currentPath, { recursive: true, force: true });
        }
      } else {
        await unlink2(currentPath);
      }
      return;
    }
    await rm2(currentPath, { recursive: true, force: true });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}
async function switchToTarget(target) {
  const resolvedTarget = process.platform === "win32" ? resolve2(installRoot, target) : target;
  await removeCurrentPointer();
  await symlink2(resolvedTarget, currentPath, process.platform === "win32" ? "junction" : "dir");
}
async function readPending() {
  try {
    return JSON.parse(await readFile2(pendingPath, "utf8"));
  } catch {
    return void 0;
  }
}
async function clearPending(reason) {
  const pending = await readPending();
  if (pending === void 0) return;
  await writeFile2(join2(installRoot, "last-update.json"), `${JSON.stringify({
    schema: 1,
    ...pending,
    result: reason,
    finishedAt: (/* @__PURE__ */ new Date()).toISOString()
  }, null, 2)}
`, { mode: 384 }).catch(() => void 0);
  await unlink2(pendingPath).catch(() => void 0);
}
async function rollbackIfPending(reason = "rolled-back") {
  const pending = await readPending();
  if (pending === void 0 || typeof pending.previousTarget !== "string") return false;
  log(`rolling back companion to ${pending.previousTarget}`);
  await switchToTarget(pending.previousTarget);
  await clearPending(reason);
  return true;
}
async function spawnCompanion() {
  refreshInstallRootFromPointer();
  const activeHome = resolve2(installRoot, "..");
  const entry = join2(currentPath, "apps/companion/server.mjs");
  const startedAt = Date.now();
  child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      SHE_HOME: activeHome,
      SHE_COMPANION_ROOT: installRoot,
      SHE_BIN_DIR: binDir,
      SHE_CORE_ROOT: join2(activeHome, "core"),
      SHE_CONFIG_HOME: join2(activeHome, "config"),
      SHE_STATE_HOME: join2(activeHome, "state"),
      SHE_WORKSPACE_ROOT: join2(activeHome, "workspaces"),
      SHE_RUNTIME_DIR: process.env.SHE_RUNTIME_DIR?.trim() || join2(activeHome, "run"),
      SHE_COMPANION_SUPERVISED: "1",
      SHE_SUPERVISOR_PID: String(process.pid),
      SHE_LAUNCHER_VERSION: LAUNCHER_VERSION
    },
    stdio: "inherit"
  });
  const pendingTimer = setTimeout(() => {
    void clearPending("accepted");
  }, STARTUP_GRACE_MS);
  pendingTimer.unref();
  const stableTimer = setTimeout(() => {
    restarts = 0;
  }, 6e4);
  stableTimer.unref();
  child.on("error", (error) => {
    clearTimeout(pendingTimer);
    clearTimeout(stableTimer);
    log(`failed to start companion: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", async (code, signal) => {
    clearTimeout(pendingTimer);
    clearTimeout(stableTimer);
    if (shuttingDown) {
      process.exit(code ?? 0);
      return;
    }
    if (code === 0) {
      log("companion requested shutdown");
      process.exit(0);
    }
    if (code === RESTART_EXIT_CODE) {
      restarts += 1;
      if (restarts > 5) {
        log("too many restart requests; exiting");
        process.exit(1);
      }
      log("restarting companion from current version");
      await spawnCompanion();
      return;
    }
    const uptime = Date.now() - startedAt;
    if (uptime < STARTUP_GRACE_MS && await rollbackIfPending()) {
      log("new companion exited during startup; restarted previous version");
      await spawnCompanion();
      return;
    }
    log(`companion exited unexpectedly: code=${String(code)} signal=${String(signal)}`);
    process.exit(code ?? 1);
  });
}
async function probeRunningCompanion() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2e3) });
    if (!response.ok) return void 0;
    const payload = await response.json();
    return payload?.value ?? void 0;
  } catch {
    return void 0;
  }
}
async function updateRunningCompanion(existing, manifest) {
  const comparison = compareVersions(manifest.version, String(existing.version ?? ""));
  if (comparison === void 0 || comparison <= 0) return false;
  if (existing.supervised !== true) {
    throw new Error(`companion ${existing.version} is running without a supervisor; start the new launcher after stopping it once`);
  }
  log(`requesting running companion ${existing.version} update to ${manifest.version}`);
  const response = await fetch(`http://127.0.0.1:${port}/api/companion/update/apply`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "x-she-local-action": "1" },
    body: JSON.stringify({ manifestUrl }),
    signal: AbortSignal.timeout(3e4)
  });
  const payload = await response.json().catch(() => void 0);
  if (!response.ok || payload?.ok !== true) {
    throw new Error(payload?.error?.message ?? `running companion rejected update: HTTP ${response.status}`);
  }
  const deadline = Date.now() + 6e4;
  while (Date.now() < deadline) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 750));
    const next = await probeRunningCompanion();
    if (next !== void 0 && next.version === manifest.version) return true;
  }
  throw new Error(`companion update to ${manifest.version} did not become reachable within 60 seconds`);
}
function openBrowser() {
  if (process.env.SHE_NO_BROWSER === "1") return;
  const url = `http://127.0.0.1:${port}`;
  const command = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const opener = spawn(command, args, { detached: true, stdio: "ignore" });
    opener.unref();
  } catch {
  }
}
async function main() {
  refreshInstallRootFromPointer();
  await mkdir2(installRoot, { recursive: true, mode: 448 });
  await writeCompanionCommand({ installRoot, binDir, platform: process.platform });
  const existing = await probeRunningCompanion();
  if (existing !== void 0) {
    if (checkUpdateOnStart) {
      try {
        log(`checking companion updates from ${manifestUrl}`);
        const manifest = await fetchManifest(manifestUrl);
        if (await updateRunningCompanion(existing, manifest)) {
          log(`running companion updated to ${manifest.version}`);
          openBrowser();
          return;
        }
      } catch (error) {
        log(`running companion update skipped: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    log(`companion ${existing.version ?? "unknown"} is already running at http://127.0.0.1:${port}`);
    openBrowser();
    return;
  }
  let currentVersion = await readCurrentVersion();
  if (currentVersion === void 0) {
    const manifest = await fetchManifest(manifestUrl);
    currentVersion = await ensureInstalled(manifest);
  } else if (checkUpdateOnStart) {
    try {
      log(`checking companion updates from ${manifestUrl}`);
      const manifest = await fetchManifest(manifestUrl);
      const comparison = compareVersions(manifest.version, currentVersion);
      if (comparison !== void 0 && comparison > 0) currentVersion = await ensureInstalled(manifest);
    } catch (error) {
      log(`update check unavailable; using installed companion ${currentVersion}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (await readPending() !== void 0) {
    log("found pending companion update marker; validating new version at startup");
  }
  log(`starting companion ${currentVersion} from ${installRoot}`);
  openBrowser();
  await spawnCompanion();
}
function forwardSignal(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (child !== void 0) child.kill(signal);
  setTimeout(() => process.exit(0), 5e3).unref();
}
process.once("SIGINT", () => forwardSignal("SIGINT"));
process.once("SIGTERM", () => forwardSignal("SIGTERM"));
if (process.argv[1] !== void 0 && resolve2(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    log(`fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exit(1);
  });
}
export {
  LAUNCHER_VERSION
};
