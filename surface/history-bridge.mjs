import { createInterface } from "node:readline";
import { once } from "node:events";
import { connect } from "orbit-swarm/client";
import { historyRequest } from "./history-client.mjs";

using client = await connect();
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let reply;
  try {
    const { v, method, params } = JSON.parse(line);
    if (v !== 1) throw Error("unsupported history protocol");
    reply = { result: await historyRequest(client, method, params) };
  } catch (e) {
    reply = { error: e.message, status: e.status ?? 500 };
  }
  if (!process.stdout.write(JSON.stringify(reply) + "\n")) await once(process.stdout, "drain");
}
