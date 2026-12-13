import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import { join } from "node:path";
import { isMissingPath } from "#server/error-inspection.ts";

export function fingerprint(...values: readonly (string | Buffer)[]) {
  const hash = createHash("sha256");
  for (const value of values) {
    hash.update(value);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export async function worktreeEntry(directory: string, path: string) {
  let current = "";
  for (const part of path.split("/")) {
    current = current ? `${current}/${part}` : part;
    const info = await lstat(join(directory, current)).catch((error) => {
      if (isMissingPath(error)) return null;
      throw error;
    });
    if (!info) return;
    if (!info.isDirectory() || current === path) return { path: current, info };
  }
}

export async function contentIdentity(directory: string, path: string) {
  const entry = await worktreeEntry(directory, path);
  if (entry?.path !== path) return "missing";
  const file = join(directory, path);
  const hash = createHash("sha256");
  if (entry.info.isSymbolicLink())
    hash.update(await readlink(file, { encoding: "buffer" }));
  else if (entry.info.isFile())
    for await (const chunk of createReadStream(file)) hash.update(chunk);
  return `${entry.info.mode}:${hash.digest("hex")}`;
}
