import { withoutRpcs } from "./rpc.js";

const prefix = "foga";

/** The RPC endpoints this process was given (2.1.4): every line below names them by scheme and host (util/rpc.ts). */
const endpoints = new Set<string>();

export function hideEndpoints(...rpcs: (string | null | undefined)[]): void {
  for (const rpc of rpcs) if (rpc) endpoints.add(rpc);
}

const shown = (msg: string): string => (endpoints.size ? withoutRpcs(msg, ...endpoints) : msg);

export const log = {
  info: (msg: string) => console.log(`${prefix}: ${shown(msg)}`),
  warn: (msg: string) => console.warn(`${prefix}: warning: ${shown(msg)}`),
  error: (msg: string) => console.error(`${prefix}: error: ${shown(msg)}`),
  step: (msg: string) => console.log(`  - ${shown(msg)}`),
};

export function fail(msg: string): never {
  log.error(msg);
  process.exit(1);
}
