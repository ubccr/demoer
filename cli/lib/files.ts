import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Every file under dir, by its path in it; none when dir does not exist. */
export function listFiles(dir: string) {
  return fs.existsSync(dir) ? [...new Bun.Glob("**/*").scanSync({ cwd: dir, dot: true })] : [];
}

export function writeFully(fd: number, buffer: Buffer, at: number) {
  for (let done = 0; done < buffer.length; ) done += fs.writeSync(fd, buffer, done, buffer.length - done, at + done);
}

export const sha256 = (data: string | Uint8Array) => Bun.CryptoHasher.hash("sha256", data, "hex");

/** The files in dir that git does not ignore, by their path in it; every file when dir is not in a git repository or git is missing. */
export function sourceFiles(dir: string) {
  const git = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."], { cwd: dir, encoding: "utf8" });
  const files = git.status === 0 ? git.stdout.split("\0").filter(Boolean) : listFiles(dir);
  // git lists deleted files that are still in its index.
  return files.filter((file) => fs.existsSync(path.join(dir, file)));
}
