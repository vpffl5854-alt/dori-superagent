// bun test loads this first (bunfig.toml): no test finds the owner's real ~/macson by accident, so the result is the
// same on the Mac and in the public CI. A test that wants 맥손 sets DORI_MACSON_DIR to its own (macson-fake.ts).
process.env["DORI_MACSON_DIR"] = "/nonexistent/macson-off-in-tests";
