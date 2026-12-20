import assert from "node:assert/strict";
import { test } from "node:test";
import { checkLink, isPrivateAddress } from "../demos.mjs";

test("private, loopback and metadata addresses are never fetched", async () => {
  for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.20.0.1", "192.168.1.1", "100.100.1.1", "::1", "fd00::1", "::ffff:10.0.0.1"]) {
    assert.ok(isPrivateAddress(ip), ip);
  }
  assert.ok(!isPrivateAddress("8.8.8.8"));
  assert.deepEqual(await checkLink("http://169.254.169.254/latest/meta-data/"), { url: "http://169.254.169.254/latest/meta-data/", result: "down", why: "not a public address" });
  assert.equal((await checkLink("http://localhost:3000")).why, "not a public address");
  assert.equal((await checkLink("ftp://example.com")).why, "not a web address");
});
