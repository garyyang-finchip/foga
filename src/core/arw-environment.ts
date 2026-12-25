import { createServer, type Server } from "node:http";
import { jcs } from "./canonical.js";
import { descriptorDigest, type Descriptor, type EntryResponse, type EnvRef, type InteractionHint, type Link, type PlaceRef, type PlaceResponse, type Visibility } from "./arw.js";

/**
 * The environment a FOGA cell serves (ERC-8584 Section 4; docs/walk.md): the descriptor the entry commits to, the entry
 * batch, and one place per piece of the cell's public material. Built from a `material` description, so the node builds
 * it from its state and the genesis from a world's facts with one code path; served under the https-json transport by
 * the node's HTTP server, or by the small local server below for a world on anvil.
 *
 * Places show what the cell already publishes — its card, its skills, the tenders it took or published, the swarms it
 * sits in, its channels, the summaries of its documents — and nothing made for the walk. Every list is complete; a
 * restricted place answers ADMISSION_REQUIRED, and the hint beside a channel says where to ask (an ERC-8489 channel the
 * walker must already hold a grant in: a hint is never a grant).
 */
export interface PlaceMaterial {
  localId: string;
  /** The relation under which the front links to it (RFC 8288 type or a URI). */
  rel: string;
  summary: string;
  visibility?: Visibility;
  /** The state of the full content when only a summary shows: open, admission_required or unavailable. */
  body?: "open" | "admission_required" | "unavailable";
  content?: { mediaType: string; data?: string; uri?: string; digest?: string }[];
  /** Onward links of this place beyond the one back to the front. */
  links?: Link[];
  interaction?: InteractionHint[];
  /** A place the environment shows only to requesters it has admitted: read without admission it answers ADMISSION_REQUIRED. */
  restricted?: boolean;
  navigationOnly?: boolean;
  version?: string;
  /** A place that leads nowhere: its complete list of exits is empty (not even the way back to the front). */
  deadEnd?: boolean;
}

export interface EnvironmentMaterial {
  env: EnvRef;
  name: string;
  /** Where the documents are served: `${baseUrl}/arw/descriptor.json`, `/arw/entry.json`, `/arw/place/{localId}.json`. */
  baseUrl: string;
  front: { summary: string; content?: PlaceMaterial["content"] };
  places: PlaceMaterial[];
  /** The places the entry shows (default: the front alone; the rest is reached from it). */
  showcase?: string[];
}

export interface BuiltEnvironment {
  descriptor: Descriptor;
  /** The octets the entry commits to: the descriptor in RFC 8785 form, UTF-8, no byte order mark. */
  descriptorOctets: Buffer;
  descriptorDigest: string;
  descriptorURI: string;
  entry: EntryResponse;
  places: Map<string, PlaceResponse>;
  restricted: Set<string>;
}

const FRONT = "front";

export function buildEnvironment(m: EnvironmentMaterial): BuiltEnvironment {
  const base = m.baseUrl.replace(/\/$/, "");
  const descriptor: Descriptor = {
    arw: "1",
    environment: m.env,
    name: m.name,
    transports: [{ type: "https-json", version: "1", entry: `${base}/arw/entry.json`, place: `${base}/arw/place/{localId}.json` }],
  };
  const octets = Buffer.from(jcs(descriptor), "utf8");
  const showcase = m.showcase ?? [FRONT];
  const entry: EntryResponse = { arw: "1", status: "OK", environment: m.env, view: { id: "v1", selection: "showcase", coverage: "complete" }, places: showcase.map((localId) => ({ localId })) };
  const places = new Map<string, PlaceResponse>();
  const restricted = new Set<string>();
  const frontLinks: Link[] = m.places.map((p) => ({ rel: p.rel, to: { localId: p.localId }, origin: "native" }));
  places.set(FRONT, {
    arw: "1",
    status: "OK",
    environment: m.env,
    place: { localId: FRONT, version: "1" },
    observation: { visibility: "full", summary: m.front.summary, ...(m.front.content ? { content: m.front.content } : {}) },
    exits: { view: { id: "v1", coverage: "complete" }, links: frontLinks },
  });
  for (const p of m.places) {
    if (p.restricted) restricted.add(p.localId);
    const links: Link[] = p.deadEnd ? [] : [{ rel: "up", to: { localId: FRONT }, origin: "native" }, ...(p.links ?? []).map((l) => ({ origin: "native", ...l }))];
    places.set(p.localId, {
      arw: "1",
      status: "OK",
      environment: m.env,
      place: { localId: p.localId, ...(p.version ? { version: p.version } : {}) },
      observation: {
        visibility: p.visibility ?? (p.content ? "full" : "summary"),
        ...(p.navigationOnly ? { navigationOnly: true } : {}),
        summary: p.summary,
        ...(p.content ? { content: p.content } : {}),
        ...(p.body ? { body: p.body } : {}),
      },
      exits: { view: { id: "v1", coverage: "complete" }, links },
      ...(p.interaction?.length ? { interaction: p.interaction } : {}),
    });
  }
  return { descriptor, descriptorOctets: octets, descriptorDigest: descriptorDigest(octets), descriptorURI: `${base}/arw/descriptor.json`, entry, places, restricted };
}

/** A "not found" response of the transport for a place the environment does not hold (Section 4.4: it says the place was not obtained now). */
export function notFound(env: EnvRef): PlaceResponse {
  return { arw: "1", status: "NOT_FOUND", environment: env };
}

/**
 * Answer one read of the environment: the path under `/arw/`, the admission the requester holds (the node's signed
 * access decides; the genesis admits nobody). Returns the HTTP status, the content type and the body octets.
 */
export function answer(built: BuiltEnvironment, path: string, admitted: boolean): { status: number; type: string; body: Buffer } {
  const json = (status: number, doc: unknown) => ({ status, type: "application/json; charset=utf-8", body: Buffer.from(JSON.stringify(doc), "utf8") });
  if (path === "/arw/descriptor.json") return { status: 200, type: "application/json; charset=utf-8", body: built.descriptorOctets };
  if (path === "/arw/entry.json") return json(200, built.entry);
  const m = /^\/arw\/place\/(.+)\.json$/.exec(path);
  if (m) {
    const localId = decodeURIComponent(m[1]);
    const place = built.places.get(localId);
    if (!place) return json(404, notFound(built.descriptor.environment));
    if (built.restricted.has(localId) && !admitted) return json(403, { arw: "1", status: "ADMISSION_REQUIRED", environment: built.descriptor.environment });
    return json(200, place);
  }
  return json(404, notFound(built.descriptor.environment));
}

/**
 * A local server for environments of a world on anvil (the genesis; `foga demo`): several environments under one
 * listener, each under its own path prefix, answering as a cell's node would. On a public chain the cells' nodes serve
 * their own over https; this server serves http on the loopback interface only.
 */
export class LocalEnvironments {
  private server: Server | null = null;
  private readonly mounted = new Map<string, { built: BuiltEnvironment; admitted: (headers: Record<string, string | string[] | undefined>) => boolean }>();
  port = 0;

  /** Mount an environment under `/<prefix>`: its documents answer at `http://127.0.0.1:<port>/<prefix>/arw/…`. */
  mount(prefix: string, built: BuiltEnvironment, admitted: (headers: Record<string, string | string[] | undefined>) => boolean = () => false): void {
    this.mounted.set(prefix, { built, admitted });
  }
  /** Replace what a prefix serves (an environment that changed, or one that now serves a tampered descriptor). */
  replace(prefix: string, built: BuiltEnvironment): void {
    const have = this.mounted.get(prefix);
    this.mounted.set(prefix, { built, admitted: have?.admitted ?? (() => false) });
  }
  async listen(port = 0): Promise<number> {
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const seg = url.pathname.split("/").filter(Boolean);
      const entry = seg.length ? this.mounted.get(seg[0]) : undefined;
      if (!entry || req.method !== "GET") {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "no such environment" }));
        return;
      }
      const a = answer(entry.built, "/" + seg.slice(1).join("/"), entry.admitted(req.headers));
      res.writeHead(a.status, { "content-type": a.type, "content-length": a.body.length });
      res.end(a.body);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, "127.0.0.1", () => resolve());
    });
    const addr = this.server.address();
    this.port = typeof addr === "object" && addr ? addr.port : port;
    return this.port;
  }
  baseUrl(prefix: string): string {
    return `http://127.0.0.1:${this.port}/${prefix}`;
  }
  async close(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }
}

/** The place references a walker may start from in an environment it knows: the entry's showcase, read without a query (Section 4.5). */
export function showcaseOf(e: EntryResponse): PlaceRef[] {
  return e.places ?? [];
}
