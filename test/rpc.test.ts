import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { JsonRpcProvider } from "ethers";
import { Node } from "../src/node/node.js";
import { defaultCatalog, OPERATOR_CALLER } from "../src/tools/index.js";
import { rpcLabel, withoutRpcs } from "../src/util/rpc.js";
import { anvilPath, bornCell, fogaAsync, startAnvil } from "./helpers/anvil-cell.js";

/**
 * An RPC endpoint as FOGA shows it (2.1.4, src/util/rpc.ts): a hosted endpoint carries its key in the address, and
 * ethers writes the address of a failed request into the error's message. The doctor, the logs and everything a node
 * answers name the endpoint by its scheme and host.
 */
const KEY = "k3y-0f-the-account-7f3a9c";
const PORT = 8604;
const ENDPOINT_PORT = 8605;

test("rpcLabel: the scheme and the host, and /… where the address goes on", () => {
  assert.equal(rpcLabel(`https://eth-sepolia.g.alchemy.com/v2/${KEY}`), "https://eth-sepolia.g.alchemy.com/…");
  assert.equal(rpcLabel(`https://sepolia.infura.io/v3/${KEY}`), "https://sepolia.infura.io/…");
  assert.equal(rpcLabel(`https://rpc.example/?apikey=${KEY}`), "https://rpc.example/…");
  assert.equal(rpcLabel(`https://user:${KEY}@rpc.example`), "https://rpc.example/…");
  assert.equal(rpcLabel(`https://rpc.example:8443/#${KEY}`), "https://rpc.example:8443/…");
  assert.equal(rpcLabel("https://ethereum-sepolia-rpc.publicnode.com"), "https://ethereum-sepolia-rpc.publicnode.com", "an address that ends at the host is shown as it is");
  assert.equal(rpcLabel("http://127.0.0.1:8545"), "http://127.0.0.1:8545");
  assert.equal(rpcLabel("http://127.0.0.1:8545/"), "http://127.0.0.1:8545");
  assert.equal(rpcLabel("not an address"), "(rpc)");
  assert.equal(rpcLabel(undefined), "-");
});

test("withoutRpcs: every occurrence of each endpoint, the others left as they are", () => {
  const rpc = `https://eth-sepolia.g.alchemy.com/v2/${KEY}`;
  const text = `server response 429 (info={ "requestUrl": "${rpc}" }); asked ${rpc} and https://ethereum-sepolia-rpc.publicnode.com`;
  assert.equal(
    withoutRpcs(text, rpc, undefined, "https://ethereum-sepolia-rpc.publicnode.com"),
    `server response 429 (info={ "requestUrl": "https://eth-sepolia.g.alchemy.com/…" }); asked https://eth-sepolia.g.alchemy.com/… and https://ethereum-sepolia-rpc.publicnode.com`,
  );
  assert.equal(withoutRpcs("nothing to hide", rpc), "nothing to hide");
});

test("ethers writes a failed request's address, key and all, into the message; withoutRpcs takes it out", async () => {
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(403, { "content-type": "application/json" });
      res.end('{"error":"forbidden"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(ENDPOINT_PORT + 90, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${ENDPOINT_PORT + 90}/v2/${KEY}`;
  const provider = new JsonRpcProvider(url, 31337, { staticNetwork: true });
  try {
    const e = await provider.getBlockNumber().then(
      () => null,
      (x: Error) => x,
    );
    assert.ok(e, "a 403 is an error");
    assert.ok(e.message.includes(KEY), "the message carries the key: what 2.1.4 keeps from leaving the node");
    const shown = withoutRpcs(e.message, url);
    assert.ok(!shown.includes(KEY));
    assert.ok(shown.includes(`http://127.0.0.1:${ENDPOINT_PORT + 90}/…`));
  } finally {
    provider.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

/** An endpoint in front of anvil at a keyed path, as a hosted one is; `down` answers 403, as a hosted one does a refused key. */
function keyedEndpoint(upstream: string): Promise<{ server: Server; url: string; down: (v: boolean) => void }> {
  let isDown = false;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.url !== `/v2/${KEY}` || isDown) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end('{"error":"forbidden"}');
      return;
    }
    const r = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.concat(chunks) });
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  return new Promise((resolve) => server.listen(ENDPOINT_PORT, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${ENDPOINT_PORT}/v2/${KEY}`, down: (v) => (isDown = v) })));
}

test("a keyed endpoint: the doctor, the relay and the node name it by scheme and host", { timeout: 600_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const rpc = `http://127.0.0.1:${PORT}`;
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-rpc-"));
  const endpoint = await keyedEndpoint(rpc);
  const label = `http://127.0.0.1:${ENDPOINT_PORT}/…`;
  let node: Node | null = null;
  try {
    const cell = await bornCell(rpc, dir);

    // --- the doctor, live through the keyed endpoint (served by this process: the CLI runs without blocking it)
    const reportPath = join(dir, "doctor.json");
    const doc = await fogaAsync(endpoint.url, ["doctor", "--world", cell.worldPath, "--rpc", endpoint.url, "--out", reportPath]);
    assert.ok(doc.code === 0 || doc.code === 3, `doctor ran (exit ${doc.code}):\n${doc.stderr.slice(-2000)}`);
    assert.ok(doc.stdout.includes(`live via ${label}`), doc.stdout.slice(0, 400));
    assert.ok(!doc.stdout.includes(KEY) && !doc.stderr.includes(KEY), "the key is not printed");
    const report = readFileSync(reportPath, "utf8");
    assert.equal(JSON.parse(report).source.rpc, label);
    assert.ok(!report.includes(KEY), "the key is not in the report");

    // --- the plan through scripts/relay.mjs, replayed: the results file and the report made from it
    const planPath = join(dir, "probe.json");
    const exported = await fogaAsync(endpoint.url, ["doctor", "--world", cell.worldPath, "--export-probe", planPath]);
    assert.equal(exported.code, 0, exported.stderr.slice(-1000));
    const results = (await promisify(execFile)(process.execPath, ["scripts/relay.mjs", endpoint.url, planPath], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout;
    assert.ok(!results.includes(KEY), "the key is not in the results file");
    assert.equal(JSON.parse(results).rpc, label);

    // --- the node: its log, and what an entrance gets back when the endpoint refuses
    const lines: string[] = [];
    node = await Node.open({ configPath: cell.configPath, rpc: endpoint.url, keys: {}, log: (line) => lines.push(line) });
    node.log(`asking ${endpoint.url}`);
    assert.deepEqual(lines, [`asking ${label}`]);
    assert.equal(node.redact(`x ${endpoint.url} y`), `x ${label} y`);
    endpoint.down(true);
    const catalog = defaultCatalog();
    const answered = await catalog.invoke(node, "cell_status", {}, OPERATOR_CALLER).then(
      (r) => (r.ok ? JSON.stringify(r.output) : r.reason),
      (e: Error) => e.message,
    );
    assert.ok(!answered.includes(KEY), `the key is not answered: ${answered.slice(0, 300)}`);
    assert.ok(answered.includes(label), `the endpoint is named by scheme and host: ${answered.slice(0, 300)}`);
  } finally {
    node?.close();
    await new Promise((resolve) => endpoint.server.close(resolve));
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
