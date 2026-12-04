/**
 * An RPC endpoint as FOGA shows it (2.1.4): its scheme and host, and `/…` where the address goes on. A hosted endpoint
 * carries the account's key in its path (`/v2/<key>`), its query (`?apikey=…`) or its user part, and what FOGA prints
 * or answers is pasted, committed and read by callers: a doctor report, a log line, a refusal's reason. What a reader
 * needs of it is which service answered. The full address stays where it is used: the cell's configuration, the join
 * record, the provider.
 */
export function rpcLabel(rpc: string | null | undefined): string {
  if (!rpc) return "-";
  let u: URL;
  try {
    u = new URL(rpc);
  } catch {
    return "(rpc)";
  }
  const more = (u.pathname !== "" && u.pathname !== "/") || u.search !== "" || u.hash !== "" || u.username !== "" || u.password !== "";
  return `${u.protocol}//${u.host}${more ? "/…" : ""}`;
}

/**
 * A text that may quote endpoints, with each of them as rpcLabel shows it: ethers writes the URL of a failed request,
 * key and all, into the error's message. Applied before a text is cut short, so a cut never leaves part of an address.
 */
export function withoutRpcs(text: string, ...rpcs: (string | null | undefined)[]): string {
  let out = text;
  for (const rpc of rpcs) {
    if (!rpc) continue;
    const label = rpcLabel(rpc);
    if (label !== rpc && out.includes(rpc)) out = out.split(rpc).join(label);
  }
  return out;
}
