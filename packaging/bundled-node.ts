import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { createMessage, readKey, readSignature, verify } from "openpgp";
import { tarCommand } from "#server/cli/self-update.ts";

const execute = promisify(execFile);
const nodeVersion = "24.22.2";
const nodeSigner = "5BE8A3F6C8A5C01D106C0AD820B1A390B168D356";
const windows = process.platform === "win32";

export async function installNode(stage: string, arch: string) {
  const name = `node-v${nodeVersion}-${windows ? "win" : process.platform}-${arch}`;
  const file = `${name}.${windows ? "zip" : "tar.gz"}`;
  const release = `https://nodejs.org/dist/v${nodeVersion}`;
  const [checksums, download] = await Promise.all([
    signedNodeChecksums(release),
    fetchBytes(`${release}/${file}`),
  ]);
  const expected = checksums
    .split("\n")
    .find((line) => line.endsWith(`  ${file}`))
    ?.split(" ")[0];
  if (createHash("sha256").update(download).digest("hex") !== expected)
    throw new Error(`The checksum of ${file} does not match SHASUMS256.txt.`);

  const downloads = resolve("release", `node-${process.platform}-${arch}`);
  const binary = windows ? "node.exe" : "bin/node";
  await rm(downloads, { force: true, recursive: true });
  await mkdir(downloads, { recursive: true });
  await writeFile(join(downloads, file), download);
  await execute(
    tarCommand(),
    ["-xf", file, `${name}/${binary}`, `${name}/LICENSE`],
    { cwd: downloads },
  );
  await cp(
    join(downloads, name, binary),
    join(stage, windows ? "node.exe" : "node"),
  );
  await cp(join(downloads, name, "LICENSE"), join(stage, "LICENSE.node"));
  await rm(downloads, { force: true, recursive: true });
}

async function signedNodeChecksums(release: string) {
  const [checksums, signature, key] = await Promise.all([
    fetchBytes(`${release}/SHASUMS256.txt`),
    fetchBytes(`${release}/SHASUMS256.txt.sig`),
    fetchBytes(
      `https://raw.githubusercontent.com/nodejs/release-keys/55afc97b126f104b8d265b4501f0b945230a33f0/keys/${nodeSigner}.asc`,
    ),
  ]);
  const signer = await readKey({ armoredKey: key.toString("utf8") });
  if (signer.getFingerprint().toUpperCase() !== nodeSigner)
    throw new Error("Unexpected Node.js release signing key.");
  await verify({
    message: await createMessage({ binary: checksums }),
    signature: await readSignature({ binarySignature: signature }),
    verificationKeys: signer,
    expectSigned: true,
    format: "binary",
  });
  return checksums.toString("utf8");
}

async function fetchBytes(url: string) {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(`Could not download ${url}: HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}
