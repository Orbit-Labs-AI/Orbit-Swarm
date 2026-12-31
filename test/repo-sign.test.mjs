import "./home.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fixture, git } from "./repo-fixture.mjs";
import { commitTree } from "../modules/repo/git.mjs";
import * as proof from "../modules/repo/provenance.mjs";

function word(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function field(data) {
  const b = Buffer.from(data);
  return Buffer.concat([word(b.length), b]);
}

async function agent(t, root) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const type = field("ssh-ed25519"), raw = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const key = Buffer.concat([type, field(raw)]);
  const path = join(root, "socket");
  const server = createServer(socket => {
    let bytes = Buffer.alloc(0);
    socket.on("data", data => {
      bytes = Buffer.concat([bytes, data]);
      while (bytes.length >= 4 && bytes.length >= bytes.readUInt32BE() + 4) {
        const end = 4 + bytes.readUInt32BE(), msg = bytes.subarray(4, end);
        bytes = bytes.subarray(end);
        if (msg[0] === 11) socket.write(field(Buffer.concat([Buffer.of(12), word(1), field(key), field("test")])));
        else if (msg[0] === 13 && msg.subarray(5, 5 + key.length).equals(key)) {
          const start = 5 + key.length, body = msg.subarray(start + 4, start + 4 + msg.readUInt32BE(start));
          const signature = sign(null, body, privateKey);
          socket.write(field(Buffer.concat([Buffer.of(14), field(Buffer.concat([type, field(signature)]))])));
        } else socket.write(field(Buffer.of(5)));
      }
    });
  });
  server.listen(path);
  await once(server, "listening", { signal: AbortSignal.timeout(2000) });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return path;
}

test("S119 an unavailable signing agent and an unrecognized identity are operator errors", async t => {
  const { store, root } = await fixture(t);
  await assert.rejects(proof.signer(store, "missing", ""), { code: "state" });
  const socket = await agent(t, root);
  await assert.rejects(proof.signer(store, "missing", socket), { code: "usage" });
});

test("S119 isolated SSH agent signs the landed tree and its retained note; retries never overwrite another note", async t => {
  const { root, user, store, base } = await fixture(t);
  const socket = await agent(t, root);
  const ssh = await proof.signer(store, "test", socket);
  await assert.rejects(proof.signer(store, "another", socket), /signing key/);
  const tree = git(user, "rev-parse", "HEAD^{tree}");
  const commit = await commitTree(store.dir, tree, [base], "tested\n", { ssh });
  assert.match(git(store.dir, "cat-file", "-p", commit), /gpgsig -----BEGIN SSH SIGNATURE-----/);
  const item = { task: "T1", landing: 4, round: 2, epoch: [1, 2], proof_digest: "a".repeat(64), head: base, landed_commit: commit };
  const packet = await proof.note(item, ssh.sign);
  await proof.restoreNotes(store, [item], [packet]);
  assert.match(Buffer.from(JSON.parse(packet).signatures[0].sig, "base64").toString(), /BEGIN SSH SIGNATURE/);
  const before = git(store.dir, "rev-parse", "refs/notes/swarm");
  await proof.restoreNotes(store, [item], [packet]);
  assert.equal(git(store.dir, "rev-parse", "refs/notes/swarm"), before);
  await proof.transferNotes(store, user);
  assert.equal(git(user, "notes", "--ref=swarm", "show", commit), packet);
  git(store.dir, "update-ref", "-d", "refs/notes/swarm", before);
  await proof.restoreNotes(store, [item], [packet]);
  assert.equal(git(store.dir, "notes", "--ref=swarm", "show", commit), packet);
  await assert.rejects(proof.restoreNotes(store, [{ ...item, task: "T9" }], [packet]), /attestation/);
  const other = { ...item, task: "T9" };
  await assert.rejects(proof.restoreNotes(store, [other], [await proof.note(other, ssh.sign)]), /attestation/);
});
