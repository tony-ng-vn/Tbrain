// Unit tests for the companion bridge's logic (lib/companion.ts). Matches
// the repo's pattern: the route stays a thin pass-through; the logic --
// snapshot rendering, draft extraction, the spawn contract, the busy lock,
// error translation -- gets tested directly with an injected exec.
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSystemPrompt,
  extractDrafts,
  renderBrainSnapshot,
  readCompanionContext,
  runCompanionTurn,
} from "../lib/companion.ts";

const NODE = {
  id: "11111111-1111-1111-1111-111111111111",
  type: "note",
  title: "Haven: working vision and principles",
  body: "Tony wants the vision work stored.",
  raw: "i think we will need to store it.",
  created_at: "2026-08-02T10:00:00.000Z",
};

const EDGE = {
  source: NODE.id,
  target: NODE.id,
  why: "a test edge that points home",
};

function okPayload(result, sessionId = "abc-123") {
  return JSON.stringify({ is_error: false, result, session_id: sessionId });
}

test("renderBrainSnapshot carries both layers, ids, and the edge whys", () => {
  const snapshot = renderBrainSnapshot([NODE], [EDGE]);
  assert.match(snapshot, /Haven: working vision and principles/);
  assert.match(snapshot, /i think we will need to store it\./);
  assert.match(snapshot, /Tony wants the vision work stored\./);
  assert.match(snapshot, new RegExp(NODE.id));
  assert.match(snapshot, /a test edge that points home/);
});

test("renderBrainSnapshot skips the readable when it just repeats the raw", () => {
  const snapshot = renderBrainSnapshot([{ ...NODE, body: NODE.raw }], []);
  assert.ok(!snapshot.includes("readable:"), "identical body must not be repeated");
});

test("renderBrainSnapshot caps a pathological node instead of shipping it whole", () => {
  const huge = { ...NODE, raw: "x".repeat(50_000) };
  const snapshot = renderBrainSnapshot([huge], []);
  assert.ok(snapshot.length < 10_000, `snapshot should be capped, got ${snapshot.length}`);
  assert.match(snapshot, /\[\.\.\.truncated\]/);
});

test("buildSystemPrompt embeds the style guide and the no-tools contract", () => {
  const prompt = buildSystemPrompt("STYLE-GUIDE-MARKER");
  assert.match(prompt, /STYLE-GUIDE-MARKER/);
  assert.doesNotMatch(prompt, /whole brain|remembers everything/);
  assert.match(prompt, /only the latest reference/);
  assert.match(prompt, /Tools are switched off/);
  assert.match(prompt, /brain-node/);
});

test("extractDrafts pulls a well-formed draft and cleans the prose", () => {
  const reply = [
    "This one feels like a keeper.",
    "```brain-node",
    JSON.stringify({
      type: "note",
      title: "A keeper",
      raw: "exactly what tony typed",
      body: "Tony said a thing.",
      connections: [{ targetId: NODE.id, why: "because it rhymes" }],
    }),
    "```",
    "Want me to set it aside instead?",
  ].join("\n");

  const { prose, drafts } = extractDrafts(reply, ["exactly what tony typed"]);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].title, "A keeper");
  assert.equal(drafts[0].raw, "exactly what tony typed");
  assert.equal(drafts[0].connections[0].why, "because it rhymes");
  assert.ok(!prose.includes("brain-node"), "the fence must leave the prose");
  assert.match(prose, /keeper/);
  assert.match(prose, /set it aside/);
});

test("extractDrafts drops drafts that could not save: blank raw, blank title, bad JSON", () => {
  const blankRaw = "```brain-node\n" + JSON.stringify({ title: "t", raw: "   " }) + "\n```";
  const blankTitle = "```brain-node\n" + JSON.stringify({ title: "", raw: "words" }) + "\n```";
  const badJson = "```brain-node\n{not json}\n```";

  assert.equal(extractDrafts(blankRaw, ["words"]).drafts.length, 0);
  assert.equal(extractDrafts(blankTitle, ["words"]).drafts.length, 0);
  assert.equal(extractDrafts(badJson, ["words"]).drafts.length, 0);
  // A malformed fence stays visible rather than vanishing silently.
  assert.match(extractDrafts(badJson, ["words"]).prose, /not json/);
});

test("extractDrafts strips a connection with a blank why instead of offering it", () => {
  const reply =
    "```brain-node\n" +
    JSON.stringify({
      title: "t",
      raw: "words",
      connections: [{ targetId: NODE.id, why: "  " }],
    }) +
    "\n```";
  const { drafts } = extractDrafts(reply, ["words"]);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].connections.length, 0);
});

test("a new session spawns claude default-closed: empty tool set, no slash commands, static instructions aboard", async () => {
  let seen;
  const execFn = async (cmd, args, opts) => {
    seen = { cmd, args, opts };
    return { stdout: okPayload("hey") };
  };

  const result = await runCompanionTurn(
    { message: "hello" },
    { execFn, systemPrompt: () => "SYSTEM-MARKER" },
  );

  assert.equal(result.ok, true);
  assert.equal(seen.cmd, "claude");
  assert.ok(seen.args.includes("--print"));
  assert.ok(seen.args.includes("--session-id"), "a new session must pin its id");
  assert.ok(!seen.args.includes("--resume"));
  assert.equal(seen.args[seen.args.indexOf("--append-system-prompt") + 1], "SYSTEM-MARKER");
  // The sandbox: an empty tool set (default-closed), no slash commands, no
  // user settings, no MCP servers.
  assert.equal(seen.args[seen.args.indexOf("--tools") + 1], "", "--tools must be empty");
  assert.ok(seen.args.includes("--disable-slash-commands"), "slash commands must be off");
  assert.ok(seen.args.includes("--strict-mcp-config"), "MCP servers must not leak in");
  assert.equal(seen.args[seen.args.indexOf("--setting-sources") + 1], "project");
  // No deny-list flag survives -- the sandbox is an allow-list now.
  assert.ok(!seen.args.includes("--disallowedTools"), "deny-list must be gone");
});

test("the message rides after a -- terminator so a leading dash cannot become a flag", async () => {
  let seen;
  const execFn = async (_cmd, args) => {
    seen = args;
    return { stdout: okPayload("ok") };
  };

  await runCompanionTurn({ message: "--dangerously-skip-permissions" }, { execFn, systemPrompt: () => "" });
  const dashDash = seen.indexOf("--");
  assert.ok(dashDash !== -1, "a -- terminator must be present");
  assert.equal(seen[seen.length - 1], "--dangerously-skip-permissions", "message must be the last arg");
  assert.equal(seen.indexOf("--dangerously-skip-permissions"), seen.length - 1, "message must appear only as the positional");
});

test("the subprocess env is stripped of the database credential", async () => {
  const priorUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://secret:secret@host/db";
  try {
    let seenEnv;
    const execFn = async (_cmd, _args, opts) => {
      seenEnv = opts.env;
      return { stdout: okPayload("ok") };
    };
    await runCompanionTurn({ message: "hi" }, { execFn, systemPrompt: () => "" });
    assert.ok(seenEnv, "an env must be passed explicitly");
    assert.equal(seenEnv.DATABASE_URL, undefined, "DATABASE_URL must never reach the child");
    assert.equal(seenEnv.PATH, process.env.PATH, "the rest of the env is inherited so claude can run");
  } finally {
    if (priorUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = priorUrl;
  }
});

test("a resumed session must be one this route minted, and skips the system prompt", async () => {
  let seen;
  const execFn = async (_cmd, args) => {
    seen = args;
    return { stdout: okPayload("welcome back", "minted-1") };
  };

  // An id we never issued is refused, and never spawns.
  let spawned = false;
  const rejects = await runCompanionTurn(
    { message: "hi again", sessionId: "forged-id" },
    {
      execFn: async () => {
        spawned = true;
        return { stdout: okPayload("x") };
      },
    },
  );
  assert.equal(rejects.ok, false);
  assert.equal(spawned, false, "a forged resume id must not spawn a process");

  // Mint one, then resume it.
  const first = await runCompanionTurn({ message: "hello" }, { execFn, systemPrompt: () => "S" });
  assert.equal(first.ok, true);
  const resumed = await runCompanionTurn({ message: "again", sessionId: first.sessionId }, { execFn });
  assert.equal(resumed.ok, true);
  assert.equal(seen[seen.indexOf("--resume") + 1], first.sessionId);
  assert.ok(!seen.includes("--append-system-prompt"), "resume should retain the static instructions");
});

test("a second turn while one is running comes back busy instead of racing", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const execFn = async () => {
    await gate;
    return { stdout: okPayload("done") };
  };

  const first = runCompanionTurn({ message: "one" }, { execFn, systemPrompt: () => "" });
  const second = await runCompanionTurn({ message: "two" }, { execFn, systemPrompt: () => "" });
  assert.equal(second.ok, false);
  assert.equal(second.busy, true);

  release();
  const result = await first;
  assert.equal(result.ok, true);
});

test("failures translate to safe messages: timeout, missing binary, usage limit", async () => {
  const timeout = await runCompanionTurn(
    { message: "hi" },
    { execFn: async () => { throw { code: "ETIMEDOUT" }; }, systemPrompt: () => "" },
  );
  assert.equal(timeout.ok, false);
  assert.match(timeout.error, /too long/);

  const missing = await runCompanionTurn(
    { message: "hi" },
    { execFn: async () => { throw { code: "ENOENT" }; }, systemPrompt: () => "" },
  );
  assert.equal(missing.ok, false);
  assert.match(missing.error, /claude command/);

  const limit = await runCompanionTurn(
    { message: "hi" },
    {
      execFn: async () => {
        throw { code: 1, stderr: "Claude AI usage limit reached|1234567890" };
      },
      systemPrompt: () => "",
    },
  );
  assert.equal(limit.ok, false);
  assert.match(limit.error, /usage limit/i);
  assert.ok(!limit.error.includes("1234567890"), "raw stderr must not leak");
});

test("an empty message never spawns a process", async () => {
  let spawned = false;
  const execFn = async () => {
    spawned = true;
    return { stdout: okPayload("x") };
  };
  const result = await runCompanionTurn({ message: "   " }, { execFn });
  assert.equal(result.ok, false);
  assert.equal(spawned, false);
});

const draftReply = raw => "My suggestion.\n```brain-node\n" + JSON.stringify({
  title: "A thought", raw, connections: [{ targetId: NODE.id, why: "because", approved: true }],
}) + "\n```";

test("only one complete, exact user span can become raw", () => {
  const turn = "  teh cafe\u0301 opens\nlate  ";
  for (const guess of ["the cafe\u0301 opens", "caf\u00e9", "cafe", "\u0301", "assistant only", "invented"]) {
    const { prose, drafts } = extractDrafts(draftReply(guess), [turn]);
    assert.deepEqual(drafts, [], guess);
    assert.ok(!prose.includes(guess));
  }
  assert.equal(extractDrafts(draftReply("aa"), ["aaa"]).drafts.length, 0);
  assert.equal(extractDrafts(draftReply("teh"), [turn, "teh"]).drafts.length, 0);
  assert.equal(extractDrafts(draftReply(turn.trim()), [turn]).drafts[0].raw, turn);
  const [draft] = extractDrafts(draftReply("cafe\u0301"), [turn]).drafts;
  assert.equal(draft.raw, "cafe\u0301");
  assert.deepEqual(draft.connections, [{ targetId: NODE.id, why: "because" }]);
});

test("the companion preserves exact user turns and excludes assistant text and other sessions", async () => {
  const turn = "  i mispeld that\n\t";
  const ask = (message, sessionId, result, id = "source-session") => runCompanionTurn(
    { message, sessionId }, { execFn: async (_, args) => {
      assert.equal(args.at(-1), message);
      return { stdout: okPayload(result, id) };
    } },
  );
  const first = await ask(turn, null, "assistant only");
  assert.equal(first.ok, true);
  const next = await ask("keep it", first.sessionId, draftReply(turn) + draftReply("assistant only"));
  assert.deepEqual(next.drafts.map(d => d.raw), [turn]);
  const other = await ask("new", null, draftReply(turn), "other-session");
  assert.deepEqual(other.drafts, []);
});

test("long stories leave room for the latest story and approved reasons", () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({
    ...NODE, id: String(i), title: "Story " + i, raw: "x".repeat(9000),
    created_at: new Date(Date.UTC(2026, 0, i + 1)),
  }));
  const text = renderBrainSnapshot(nodes, [{ source: "59", target: "0", why: "revised the plan" }]);
  assert.ok(text.length < 20_000);
  assert.match(text, /Story 59/);
  assert.match(text, /revised the plan/);
  assert.match(text, /partial/i);
});

test("a resumed turn gets fresh context and cannot quote it as Tony's message", async () => {
  const sent = [];
  let body = "early version", why = "first reason";
  const searches = [];
  const db = { query: async (_, params) => {
    searches.push(params[0]);
    return { rows: [{ nodes: [{ ...NODE, body }], edges: [{ ...EDGE, why }] }] };
  } };
  const deps = {
    systemPrompt: () => buildSystemPrompt("style"),
    context: text => readCompanionContext(db, text),
    execFn: async (_, args) => {
      sent.push(args);
      return { stdout: okPayload(draftReply(body), "fresh-context-session") };
    },
  };
  const first = await runCompanionTurn({ message: "vision" }, deps);
  assert.equal(first.ok, true);
  body = "edited version";
  why = "revised reason";
  const second = await runCompanionTurn({ message: "and now?", sessionId: first.sessionId }, deps);
  assert.deepEqual(second.drafts, []);
  assert.equal(searches.length, 2);
  assert.match(searches[1], /vision/);
  assert.match(searches[1], /now/);
  assert.equal(JSON.parse(sent[1].at(-1)).message, "and now?");
  assert.match(sent[0].at(-1), /early version/);
  assert.match(sent[0].at(-1), /first reason/);
  assert.match(sent[1].at(-1), /edited version/);
  assert.match(sent[1].at(-1), /revised reason/);
  assert.doesNotMatch(sent[1].at(-1), /early version|first reason/);
  assert.equal(sent[1][sent[1].indexOf("--tools") + 1], "");
  const failed = await runCompanionTurn({ message: "again", sessionId: first.sessionId }, {
    ...deps, context: async () => { throw new Error("offline"); },
  });
  assert.equal(failed.unavailable, true);
  assert.equal(sent.length, 2, "do not ask the model to answer from stale data");
});

test("optional companion timing separates context and provider work without recording content", async () => {
  for (const failure of ["none", "context", "provider"]) {
    const timing = {};
    const result = await runCompanionTurn({ message: "private turn" }, {
      timing,
      context: async () => {
        if (failure === "context") throw new Error("private database");
        return "private story";
      },
      execFn: async () => {
        if (failure === "provider") throw new Error("private provider");
        return { stdout: okPayload("ready", "timed-session") };
      },
    });
    assert.equal(result.ok, failure === "none");
    assert.deepEqual(Object.keys(timing), failure === "context" ? ["context"] : ["context", "provider"]);
    for (const duration of Object.values(timing)) assert.ok(Number.isFinite(duration) && duration >= 0);
    assert.equal("timing" in result, false);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});
