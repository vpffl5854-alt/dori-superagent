/**
 * A secrets file is checked before it is read, the same rule as `chmod 600`: a 0644 token in `~/.dori-superagent/secrets`
 * is readable by anyone who can reach the directory, and a link placed at the name is followed wherever it points. The
 * check is on the descriptor that is read, so a file swapped between the check and the read is never the one used.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";

/** A secret file that exists but fails the check: other users' bits, another owner, or not a plain file. */
export class SecretFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretFileError";
  }
}

/**
 * The trimmed text of the secret file `path`, or undefined when there is nothing to read (no file, a dangling link, an
 * empty file). A link is followed to its target and the target is what is checked. A real file with group or other bits,
 * or owned by another user, is a SecretFileError naming the path; so is a named pipe, which would block the read.
 * Windows has no mode bits or uid to check (the NTFS ACL is the owner's job), so there it is only read.
 */
export const readSecretFile = (path: string): string | undefined => {
  let target = path;
  try {
    if (lstatSync(path).isSymbolicLink()) target = realpathSync(path);
  } catch {
    return undefined;
  }
  const posix = process.platform !== "win32";
  let fd: number;
  try {
    fd = openSync(target, constants.O_RDONLY | (posix ? constants.O_NONBLOCK : 0));
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new SecretFileError(`${path} is not a regular file (a secrets file is a plain 0600 file)`);
    if (posix) checkOwnerAndMode(path, st.uid, st.mode);
    return readFileSync(fd, "utf8").trim() || undefined;
  } finally {
    closeSync(fd);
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
