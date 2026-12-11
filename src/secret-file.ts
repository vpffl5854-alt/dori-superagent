/**
 * A secrets file is checked before it is read, the same rule as `chmod 600`: a 0644 token in `~/.dori-superagent/secrets`
 * is readable by anyone who can reach the directory, and a link placed at the name is followed wherever it points. The
 * check is on the descriptor that is read, so a file swapped between the check and the read is never the one used.
 * `ops/secrets-file` is the same rule for the shell readers: group or other bits, another owner and a link are refused.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";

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
  let seen: ReturnType<typeof lstatSync>;
  try {
    seen = lstatSync(path);
  } catch {
    return undefined;
  }
  if (seen.isSymbolicLink())
    throw new SecretFileError(`${path} is a symbolic link; replace it with a plain 0600 file (a secrets file is 600)`);
  const posix = process.platform !== "win32";
  const fd = openSecret(path, posix);
  if (fd === undefined) return undefined;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new SecretFileError(`${path} is not a regular file (a secrets file is a plain 0600 file)`);
    if (posix) checkOwnerAndMode(path, st.uid, st.mode);
    return readFileSync(fd, "utf8").trim() || undefined;
  } finally {
    closeSync(fd);
  }
};

/** The descriptor of `path` for reading, or undefined when the kernel will not open it for this user (mode 000, or a file
 * gone since the check). O_NOFOLLOW refuses a link with ELOOP whatever the lstat saw, so the descriptor is never a link's. */
const openSecret = (path: string, posix: boolean): number | undefined => {
  try {
    return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (posix ? constants.O_NONBLOCK : 0));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ELOOP") return undefined;
    throw new SecretFileError(`${path} is a symbolic link; replace it with a plain 0600 file (a secrets file is 600)`);
  }
};

const checkOwnerAndMode = (path: string, uid: number, mode: number): void => {
  const me = process.getuid?.();
  if (me !== undefined && uid !== me)
    throw new SecretFileError(`${path} is owned by uid ${uid}, not by this user (${me}); a secrets file is 600`);
  if ((mode & 0o077) !== 0)
    throw new SecretFileError(
      `${path} is open to group or others (mode ${(mode & 0o777).toString(8)}); chmod 600 it (a secrets file is 600)`,
    );
};
