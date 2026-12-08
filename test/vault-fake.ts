import type { Ran, Security } from "../src/vault.ts";

const STORE =
  /^add-generic-password -U -a dori -s (\S+) -T \/usr\/bin\/security (?:-X ([0-9a-f]*)|-w "((?:[^"\\]|\\.)*)")\n$/;

/** A recorder standing in for `security`: values by service, every line it was given. */
export const fakeSecurity = (
  stored: Record<string, string> = {},
): Security & { readonly lines: string[]; readonly calls: string[] } => {
  const lines: string[] = [];
  const calls: string[] = [];
  return {
    lines,
    calls,
    call: (args) => {
      calls.push(args.join(" "));
      if (args[0] === "add-generic-password") return { code: 1, out: "", err: "a value never goes on argv" } as Ran;
      if (args[0] === "find-generic-password") {
        const service = args[args.indexOf("-s") + 1] ?? "";
        const value = stored[service];
        if (value === undefined) return { code: 44, out: "", err: "The specified item could not be found" } as Ran;
        const quoted = /^[\x20-\x7e]*$/.test(value)
          ? `"${value}"`
          : `0x${Buffer.from(value).toString("hex").toUpperCase()}  "x"`;
        return { code: 0, out: args.includes("-g") ? "" : `${value}\n`, err: `password: ${quoted}\n` } as Ran;
      }
      const dump = Object.entries(stored)
        .map(
          ([service]) => `keychain: "/x/login.keychain-db"\n    "svce"<blob>="${service}"\n    "acct"<blob>="dori"\n`,
        )
        .join("");
      return { code: 0, out: dump, err: "" } as Ran;
    },
    script: (text) => {
      lines.push(text);
      // Like the real reader: a line past its 4 KB buffer runs the tail as a command and fails.
      if (text.length > 4096) return { code: 1, out: "", err: 'security: unknown command "5657"' } as Ran;
      const add = text.match(STORE);
      if (!add) return { code: 1, out: "", err: "bad line" } as Ran;
      stored[add[1] ?? ""] =
        add[2] !== undefined ? Buffer.from(add[2], "hex").toString("utf8") : (add[3] ?? "").replace(/\\(.)/g, "$1");
      return { code: 0, out: "", err: "" } as Ran;
    },
  };
};
