import { createInterface, type Interface } from "node:readline";
import { Writable } from "node:stream";
import { configPath as resolveInConfig, loadCellConfig, type LoadedConfig } from "./node/config.js";
import { MODEL_KEY_ENV, writeModelKey } from "./node/model/adapters.js";
import { checkEndpointUrl, clearModel, declarePrice, describeModel, FORMAT_PATHS, parseHeaders, setModel, testModel, type ModelChoice, type ModelTest } from "./node/model/setup.js";
import { MODEL_PROTOCOLS, type ModelProtocol } from "./node/model/types.js";
import { OperationStore } from "./kernel/store.js";
import { fail } from "./util/log.js";

/**
 * `foga model` (2.1.1): the model a cell thinks with, entered by the one who runs it — a menu on a terminal, or the same
 * settings as flags. The program names no endpoint and no model: any model works whose endpoint speaks one of the two
 * open formats and whose key matches it. The key is kept in a file only its owner reads; the configuration keeps the
 * rest; nothing the cell shows the world names any of it.
 */
export const MODEL_USAGE = `  foga model --config <cell.config.json>        the menu (on a terminal): the format the model's endpoint speaks, the endpoint, the model's
                                                 name, the key (not shown; kept in keys/model.api-key, mode 0600), any other header the endpoint
                                                 asks for, a test request, the price — any model whose endpoint speaks chat-completions or messages
  foga model set --protocol chat-completions|messages --endpoint <base url> --model <name> [--key-stdin | --keyless]
                 [--key-header <name>] [--headers '<json>' | --headers none] [--max-tokens <n>] [--test] --config …
                                                 the same without questions: the key from standard input (or FOGA_MODEL_API_KEY at run time)
  foga model show --config …                     what is configured (the key only as set or not, and where from) and the label the world sees
  foga model test --config …                     one short request to the configured model, not metered (the metered one: foga inference probe)
  foga model price --input <per million> --output <per million> [--currency USD] [--source <text>] [--as-of <date>] --config …
                                                 the owner's price for the configured model: the cell's economics price its tokens at it; shown nowhere
  foga model clear --config …                    back to the program's deterministic runner (the key file stays; delete it yourself)`;

type Flags = Record<string, string | boolean>;
const str = (flags: Flags, key: string): string | undefined => (typeof flags[key] === "string" ? (flags[key] as string) : undefined);
const say = (line = ""): void => {
  process.stderr.write(line + "\n");
};

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

/** The cell's store, for the salt of the model's label (kept there, never shown). */
function withStore<T>(loaded: LoadedConfig, f: (store: OperationStore) => T): T {
  const store = OperationStore.open(resolveInConfig(loaded, loaded.config.store));
  try {
    return f(store);
  } finally {
    store.close();
  }
}

function view(loaded: LoadedConfig) {
  return withStore(loaded, (store) => describeModel(loaded, { store }));
}

function testLine(t: ModelTest): string {
  if (!t.ok) return `failed: ${t.error}`;
  const usage = t.usage ? `${t.usage.inputTokens} input and ${t.usage.outputTokens} output tokens reported` : "no usage reported (a metered request without one is released, never charged)";
  return `answered ${t.answer === null ? "(no text)" : JSON.stringify(t.answer)} (${t.stopReason}; ${usage}) in ${t.ms} ms`;
}

/** Questions on the terminal; a hidden one echoes nothing (the key). */
class Prompt {
  private muted = false;
  private readonly rl: Interface;
  constructor() {
    const out = new Writable({
      write: (chunk, enc, cb) => {
        if (!this.muted) process.stderr.write(chunk, enc as BufferEncoding);
        cb();
      },
    });
    this.rl = createInterface({ input: process.stdin, output: out, terminal: true });
    this.rl.on("SIGINT", () => {
      process.stderr.write("\nfoga model: stopped; nothing was saved\n");
      process.exit(130);
    });
  }
  ask(question: string, o: { hidden?: boolean } = {}): Promise<string> {
    return new Promise((resolveAnswer) => {
      this.rl.question(question, (a) => {
        if (o.hidden) {
          this.muted = false;
          process.stderr.write("\n");
        }
        resolveAnswer(a.trim());
      });
      if (o.hidden) this.muted = true;
    });
  }
  async yes(question: string, dflt: boolean): Promise<boolean> {
    const a = (await this.ask(`${question} [${dflt ? "Y/n" : "y/N"}]: `)).toLowerCase();
    return a ? a.startsWith("y") : dflt;
  }
  close(): void {
    this.rl.close();
  }
}

/** The menu on a terminal (also what `foga join --run model` opens when the cell has no model yet). */
export async function modelMenu(cfgPath: string): Promise<void> {
  if (!process.stdin.isTTY) fail("foga model asks its questions on a terminal; without one: foga model set --protocol … --endpoint … --model … --key-stdin --config …");
  const loaded = loadCellConfig(cfgPath);
  const now = view(loaded);
  say("foga model: the model this cell thinks with. Which model it is stays on this machine: the cell shows the world only");
  say("that it reaches a model at an endpoint, under an opaque label. Any model works whose endpoint speaks one of the two");
  say("open formats below and whose key matches it.");
  say();
  say(now.provider === "stub" ? "Now: the program's deterministic runner (no model)." : now.shown ? `Now: ${now.shown} — ${now.protocol} at ${now.endpoint}, model ${now.model}; key ${now.keyless ? "none (the endpoint takes none)" : now.key.set ? `set (${now.key.source === "env" ? MODEL_KEY_ENV : now.key.file})` : "not set"}.` : "Now: a model at an endpoint, not configured yet.");
  say();
  say("How does the cell reach its model?");
  say(`  1) chat-completions   POST <endpoint>${FORMAT_PATHS["chat-completions"]}   (the format most model servers, gateways and local runtimes speak)`);
  say(`  2) messages           POST <endpoint>${FORMAT_PATHS.messages}`);
  say("  3) stub               the program's deterministic runner: no model, no key (the drill)");
  const p = new Prompt();
  try {
    const dflt = now.protocol === "messages" ? "2" : "1";
    let pick = "";
    while (!["1", "2", "3"].includes(pick)) pick = (await p.ask(`Choose 1-3 [${dflt}]: `)) || dflt;
    if (pick === "3") {
      if (now.provider === "stub") return say("The cell already runs the deterministic runner; nothing changed.");
      if (!(await p.yes("Back to the deterministic runner (the endpoint, the model and its price leave the configuration)?", true))) return say("Nothing changed.");
      clearModel(cfgPath);
      return say(`Saved: the cell runs the deterministic runner. The key file stays at ${now.key.file}; delete it yourself if you no longer need it.`);
    }
    const protocol: ModelProtocol = pick === "2" ? "messages" : "chat-completions";
    const same = now.protocol === protocol;
    let endpoint = "";
    for (;;) {
      const a = (await p.ask(`Endpoint base URL (the program appends ${FORMAT_PATHS[protocol]})${same && now.endpoint ? ` [${now.endpoint}]` : ""}: `)) || (same ? (now.endpoint ?? "") : "");
      try {
        endpoint = checkEndpointUrl(a, protocol);
        break;
      } catch (e) {
        say(`  ${(e as Error).message}`);
      }
    }
    let model = "";
    while (!model) model = (await p.ask(`Model name, as the endpoint knows it${same && now.model ? ` [${now.model}]` : ""}: `)) || (same ? (now.model ?? "") : "");
    let key: string | null = null;
    let keyless = false;
    for (;;) {
      const kept = now.key.source === "file" ? `Enter keeps the key kept in ${now.key.file}` : now.key.source === "env" ? `Enter uses ${MODEL_KEY_ENV} of this shell` : "";
      const a = await p.ask(`Key (not shown; kept in ${now.key.file}, mode 0600)${kept ? ` — ${kept}` : ""}; none for an endpoint that takes no key: `, { hidden: true });
      if (a === "none") {
        keyless = true;
        break;
      }
      if (a) {
        key = a;
        break;
      }
      if (now.key.set) break;
      say(`  a key is needed (or none, for an endpoint of your own that takes no key); ${MODEL_KEY_ENV} in the environment also works at run time`);
    }
    let keyHeader = "authorization";
    if (!keyless) {
      const a = await p.ask(`The header the key goes in [${now.keyHeader}${now.keyHeader === "authorization" ? ", as Bearer" : ""}]: `);
      keyHeader = (a || now.keyHeader).toLowerCase();
    }
    say(`Other headers the endpoint asks for, one per line as name: value; an empty line ends${now.headers.length ? ` (Enter alone keeps ${now.headers.join(", ")}; - drops them)` : ""}:`);
    const lines: string[] = [];
    for (;;) {
      const a = await p.ask("  ");
      if (!a) break;
      if (a === "-" && !lines.length) {
        lines.push("-");
        break;
      }
      lines.push(a);
    }
    let headers: Record<string, string> = {};
    if (lines[0] === "-") headers = {};
    else if (lines.length) headers = parseHeaders(lines.join("\n"));
    else headers = { ...(loaded.config.runtime.model.headers ?? {}) };
    const choice: ModelChoice = { protocol, endpoint, model, keyHeader, keyless, headers };
    // the candidate, tested before anything is written: the key travels in the test's environment only
    const candidate: LoadedConfig = { ...loaded, config: { ...loaded.config, runtime: { ...loaded.config.runtime, model: { ...loaded.config.runtime.model, provider: "endpoint", protocol, endpoint, model, keyHeader, keyless, headers } } } };
    let tested: ModelTest | null = null;
    if (await p.yes("Test it with one short request now (not metered: your own check, a few tokens)?", true)) {
      tested = await testModel(candidate, { env: key ? { ...process.env, [MODEL_KEY_ENV]: key } : process.env });
      say(`  ${testLine(tested)}`);
    }
    const save = tested && !tested.ok ? await p.yes("The test failed. Save these settings anyway?", false) : await p.yes("Save this model for the cell?", true);
    if (!save) return say("Nothing changed.");
    const saved = setModel(cfgPath, choice);
    if (key) writeModelKey(saved, key);
    const after = view(saved);
    say(`Saved. In everything the cell shows the world, its model is ${after.shown}.${key ? ` The key is kept in ${after.key.file} (mode 0600).` : ""}`);
    if (after.price) say("The price declared for this model is kept.");
    else {
      say("Its price per million tokens, for the cell's own economics (kept in the configuration, shown nowhere) — Enter to skip:");
      const input = await p.ask("  input: ");
      if (input) {
        const output = await p.ask("  output: ");
        const currency = (await p.ask("  currency [USD]: ")) || "USD";
        try {
          declarePrice(cfgPath, { input, output, currency });
          say(`  declared: ${input} / ${output} ${currency.toUpperCase()} per million input / output tokens`);
        } catch (e) {
          say(`  not declared: ${(e as Error).message} (foga model price … declares it later)`);
        }
      }
    }
    say();
    say("Next:");
    say(`  foga node run --config ${cfgPath}                  the runner thinks with it (runtime.model.provider is endpoint now)`);
    say(`  foga inference issue --provider endpoint --config ${cfgPath} --wallet <dir>   a cell that meters its inference: the owner issues the series for it`);
    say(`  foga inference probe --provider endpoint --config ${cfgPath} --wallet <dir>   then one metered request, reconciled on the ledger`);
  } finally {
    p.close();
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) fail("--key-stdin reads the key from standard input: pipe it in (printf '%s' \"$KEY\" | foga model set … --key-stdin)");
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data.trim();
}

/** `foga model [verb]`: the menu, or set | show | test | price | clear. */
export async function modelCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  if (verb === "help" || flags.help) return console.log(MODEL_USAGE);
  const cfgPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  if (!verb) return modelMenu(cfgPath);
  if (verb === "show") return print(view(loadCellConfig(cfgPath)));
  if (verb === "test") {
    const t = await testModel(loadCellConfig(cfgPath));
    print(t);
    if (!t.ok) process.exitCode = 2;
    return;
  }
  if (verb === "clear") {
    clearModel(cfgPath);
    return print(view(loadCellConfig(cfgPath)));
  }
  if (verb === "price") {
    const input = str(flags, "input") ?? fail("--input <price per million input tokens> is required");
    const output = str(flags, "output") ?? fail("--output <price per million output tokens> is required");
    try {
      declarePrice(cfgPath, { input, output, currency: str(flags, "currency"), source: str(flags, "source"), asOf: str(flags, "as-of") });
    } catch (e) {
      fail((e as Error).message);
    }
    const v = view(loadCellConfig(cfgPath));
    return print({ shown: v.shown, price: v.price });
  }
  if (verb === "set") {
    const protocol = str(flags, "protocol") ?? fail(`--protocol ${MODEL_PROTOCOLS.join("|")} is required`);
    if (!MODEL_PROTOCOLS.includes(protocol as ModelProtocol)) fail(`--protocol is one of ${MODEL_PROTOCOLS.join(", ")}`);
    const endpoint = str(flags, "endpoint") ?? fail("--endpoint <base url> is required");
    const model = str(flags, "model") ?? fail("--model <name, as the endpoint knows it> is required");
    const key = flags["key-stdin"] ? await readStdin() : null;
    if (flags["key-stdin"] && !key) fail("standard input held no key");
    let headers: Record<string, string> | undefined;
    try {
      headers = str(flags, "headers") !== undefined ? parseHeaders(str(flags, "headers")!) : undefined;
    } catch (e) {
      fail((e as Error).message);
    }
    const before = loadCellConfig(cfgPath).config.runtime.model;
    let saved: LoadedConfig;
    try {
      saved = setModel(cfgPath, {
        protocol: protocol as ModelProtocol,
        endpoint,
        model,
        keyHeader: str(flags, "key-header"),
        keyless: Boolean(flags.keyless),
        headers: headers ?? (before.protocol === protocol ? before.headers : undefined),
        maxTokens: str(flags, "max-tokens") ? Number(str(flags, "max-tokens")) : undefined,
      });
    } catch (e) {
      fail((e as Error).message);
    }
    if (key) writeModelKey(saved, key);
    const v = view(saved);
    const test = flags.test ? await testModel(saved) : null;
    print({ ...v, test });
    if (!v.key.set && !v.keyless) console.error(`foga model: the key is not set: pipe it in with --key-stdin, or set ${MODEL_KEY_ENV} where the node runs`);
    if (test && !test.ok) process.exitCode = 2;
    return;
  }
  console.error(`unknown verb ${verb}`);
  console.log(MODEL_USAGE);
  process.exitCode = 2;
}
