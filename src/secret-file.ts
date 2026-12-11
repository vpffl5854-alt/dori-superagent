/**
 * A secrets file is checked before it is read, the same rule as `chmod 600`: a 0644 token in `~/.dori-superagent/secrets`
 * is readable by anyone who can reach the directory, and a link placed at the name is followed wherever it points. The
 * check is on the descriptor that is read, so a file swapped between the check and the read is never the one used.
 * `ops/secrets-file` is the same rule for the shell readers (no group or other bits, this user's own file, never a link,
 * 0600 or 0400), but a shell reader checks by name and reads by name, so only this side is safe against a swap.
 */
import type { BigIntStats, Stats } from "node:fs";
import { closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync } from "node:fs";

/** A secret file that exists but fails the check: other users' bits, another owner, a link, or not a plain file. */
export class SecretFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretFileError";
  }
}

/**
 * The trimmed text of the secret file `path`, or undefined when there is nothing to read (no file, an empty file, or a
 * file the kernel will not open for this user, a token locked to mode 000 on purpose). A link at the name is a
 * SecretFileError, as it is for the shell check, whatever it points at; so is a file with group or other bits, one owned
 * by another user, and a named pipe, which would block the read. Windows has no mode bits or uid to check (the NTFS ACL is
 * the owner's job), so there it is only read.
 */
export const readSecretFile = (path: string): string | undefined => {
  const fd = openSecret(path);
  if (fd === undefined) return undefined;
  try {
    const { st, loose } = checkDescriptor(path, fd);
    if (loose) refuseLoose(path, st.mode);
    return readFileSync(fd, "utf8").trim() || undefined;
  } finally {
    closeSync(fd);
  }
};

/**
 * The same read with this user's loose mode (0644) turned to 0600 first: the chmod is `fchmod` on the descriptor that is
 * read as a plain file this user owns, so a link is never followed and another user's file never chmodded. `repaired`
 * says a chmod happened. With `write` false (a dry run) the file is left as it is.
 */
export const readSecretFileTightened = (
  path: string,
  write = true,
): { readonly value: string; readonly repaired: boolean } | undefined => {
  const fd = openSecret(path);
  if (fd === undefined) return undefined;
  try {
    const { st, loose } = checkDescriptor(path, fd);
    if (loose && !write) refuseLoose(path, st.mode);
    if (loose) fchmodSync(fd, 0o600);
    return { value: readFileSync(fd, "utf8"), repaired: loose };
  } finally {
    closeSync(fd);
  }
};

/** The descriptor of `path` for reading, or undefined when the kernel will not open it for this user (mode 000, or a file
 * gone since the check). O_NOFOLLOW refuses a link with ELOOP whatever the lstat saw, so the descriptor is never a link's. */
const openSecret = (path: string): number | undefined => {
  try {
    return openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | (process.platform === "win32" ? 0 : constants.O_NONBLOCK),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ELOOP") return undefined;
    throw new SecretFileError(`${path} is a symbolic link; replace it with a plain 0600 file (a secrets file is 600)`);
  }
};

/** The descriptor's file, refused unless it is a plain file of this user; `loose` is the group/other bits still on. */
const checkDescriptor = (path: string, fd: number): { st: BigIntStats | Stats; loose: boolean } => {
  const st = fstatSync(fd);
  if (!st.isFile()) throw new SecretFileError(`${path} is not a regular file (a secrets file is a plain 0600 file)`);
  const me = process.getuid?.();
  if (me !== undefined && st.uid !== me)
    throw new SecretFileError(`${path} is owned by uid ${st.uid}, not by this user (${me}); a secrets file is 600`);
  return { st, loose: process.platform !== "win32" && (st.mode & 0o077) !== 0 };
};

const refuseLoose = (path: string, mode: number | bigint): never => {
  throw new SecretFileError(
    `${path} is open to group or others (mode ${(Number(mode) & 0o777).toString(8)}); chmod 600 it (a secrets file is 600)`,
  );
};
