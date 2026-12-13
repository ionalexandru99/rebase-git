import type { PushDestination } from "#contracts/repository-push/repository-push.contract.ts";
import {
  type GitCommandRunner,
  gitFailed,
  runRepositoryGit,
} from "#server/adapters/local-git/git-commands.ts";

const reconcileTimeoutMilliseconds = 30_000;

export async function reconcileRemoteBranch(
  git: GitCommandRunner,
  directory: string,
  { remote, branch }: PushDestination,
  publish?: { branch: string; target: string },
) {
  const remoteRef = `refs/heads/${branch}`;
  const trackingRef = `refs/remotes/${remote}/${branch}`;
  const options = { timeoutMilliseconds: reconcileTimeoutMilliseconds };
  const url = (
    await runRepositoryGit(git, directory, [
      "remote",
      "get-url",
      "--push",
      "--all",
      "--",
      remote,
    ])
  ).replace(/\r?\n$/, "");
  if (url.includes("\n"))
    throw gitFailed("Failed", "The remote has multiple push URLs.");
  const listed = await runRepositoryGit(
    git,
    directory,
    ["ls-remote", "--refs", "--", url, remoteRef],
    options,
  );
  const listedTip = listed
    .split("\n")
    .find((line) => line.endsWith(`\t${remoteRef}`))
    ?.split("\t")[0];
  if (!listedTip) {
    await runRepositoryGit(
      git,
      directory,
      ["update-ref", "--no-deref", "-d", trackingRef],
      options,
    );
    return null;
  }
  const readTip = async (ref: string) =>
    (
      await runRepositoryGit(
        git,
        directory,
        ["rev-parse", "--verify", "--quiet", ref],
        { exitCodes: [0, 1] },
      )
    ).trim();
  const refspec = `+${remoteRef}:${trackingRef}`;
  let target = await readTip(trackingRef);
  if (target !== listedTip) {
    await runRepositoryGit(
      git,
      directory,
      ["fetch", "--no-tags", "--no-write-fetch-head", "--", url, refspec],
      options,
    );
    target = await readTip(trackingRef);
  }
  if (
    publish?.target === target &&
    (await readTip(`refs/heads/${publish.branch}`)) === target
  ) {
    const setting = (key: "remote" | "merge") =>
      runRepositoryGit(
        git,
        directory,
        ["config", "--get", `branch.${publish.branch}.${key}`],
        { exitCodes: [0, 1] },
      );
    if (!(await setting("remote")) || !(await setting("merge")))
      await runRepositoryGit(git, directory, [
        "-c",
        `remote.${remote}.fetch=${refspec}`,
        "branch",
        `--set-upstream-to=${trackingRef}`,
        "--",
        publish.branch,
      ]);
  }
  return target;
}
