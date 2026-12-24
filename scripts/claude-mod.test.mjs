import { beforeEach, describe, expect, it, vi } from "vitest";

const answer = (reviews, cursors) => ({
  isError: false,
  content: [{ type: "text", text: JSON.stringify({ reviews, cursors }) }],
});

/** Loads a fresh copy of the mod against a stand-in for Claude Code, whose clock moves only through `pass`. */
const loadMod = async () => {
  vi.resetModules();
  const { register } = await import("../plugin/hooks/register.ts");
  const hooks = new Map();
  const on = (name, ...rest) => {
    const hook = rest.at(-1);
    hooks.set(name, { tool: rest.length === 2 ? rest[0].tool : /^/, hook });
  };
  register(on);

  let now = 0;
  let held = { value: undefined, version: 0 };
  let timer;
  const asked = [];
  const statuses = [];
  const host = {
    clock: { now: async () => now, every: (ms, run) => (timer = { ms, run }) },
    state: {
      get: vi.fn(async () => held),
      set: vi.fn(async (_ref, value, { ifVersion }) => {
        if (ifVersion !== held.version) return { isSet: false, version: held.version };
        held = { value, version: held.version + 1 };
        return { isSet: true, version: held.version };
      }),
    },
    session: { id: async () => "session-1" },
    mcp: { call: vi.fn(async () => answer([], {})) },
    prompt: {
      submit: vi.fn(async ({ text }) => ({ text })),
    },
    ui: { status: (text) => statuses.push(text), toast: vi.fn() },
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const askedOf = () => {
    asked.length = 0;
    for (const [server, tool, args, options] of host.mcp.call.mock.calls)
      asked.push({ server, tool, ...args, asApp: options?.asApp });
    return asked;
  };
  return {
    host,
    settle,
    statuses,
    asked: askedOf,
    held: () => held.value,
    start: () => hooks.get("session.start")?.hook(host, { cwd: "/" }, async () => ({ cwd: "/" })),
    call: async (event, ran = { result: {} }) => {
      const found = hooks.get("tool.call");
      const result = found?.tool.test(event.tool) ? await found.hook(host, event, async () => ran) : ran;
      await settle();
      return result;
    },
    pass: async (ms) => {
      const every = timer?.ms ?? ms;
      for (const end = now + ms; now < end;) {
        now += every;
        timer?.run();
        await settle();
      }
    },
    interrupt: (value) => {
      held = { value, version: held.version + 1 };
    },
  };
};

const write = { tool: "mcp__draugh__write_card", boardId: "plan" };
let mod;
beforeEach(async () => {
  mod = await loadMod();
  expect(await mod.start()).toEqual({ cwd: "/" });
});

describe("Claude Code mod", () => {
  it("submits each review of a board the session changed, once", async () => {
    mod.host.mcp.call.mockResolvedValueOnce(answer([], { plan: "4@a" }));
    mod.host.mcp.call.mockResolvedValueOnce(answer(["first", "second"], { plan: "6@a" }));
    mod.host.mcp.call.mockResolvedValue(answer([], { plan: "6@a" }));
    expect(await mod.call(write)).toEqual({ result: {} });
    expect(mod.asked()).toEqual([
      {
        server: "draugh",
        tool: "poll_reviews",
        cursors: { plan: null },
        session: "session-1",
        claims: ["plan"],
        asApp: true,
      },
    ]);
    await mod.pass(2_000);
    expect(mod.asked()[1]).toMatchObject({ cursors: { plan: "4@a" }, claims: [] });
    await mod.pass(4_000);
    expect(mod.host.prompt.submit.mock.calls).toEqual([[{ text: "first" }], [{ text: "second" }]]);
    expect(mod.host.ui.toast).not.toHaveBeenCalled();
    expect(mod.statuses.at(-1)).toBe("watching plan");
    expect(mod.host.state.set).toHaveBeenCalledTimes(3);
    for (const [ref, , options] of mod.host.state.set.mock.calls) {
      expect(ref).toEqual({ plugin: "draugh", key: "following" });
      expect(options.lasts).toBe("transcript");
    }
  });

  it("watches only boards the session changed, on a Draugh server", async () => {
    await mod.call({ tool: "mcp__draugh__read_card", boardId: "plan" });
    await mod.call({ tool: "mcp__other__write_card", boardId: "plan" });
    await mod.call({ tool: "mcp__draugh__write_card_later", boardId: "plan" });
    await mod.call({ tool: "x_mcp__draugh__write_card", boardId: "plan" });
    await mod.call(write, { deny: "no" });
    await mod.call(write, { isError: true });
    await mod.pass(4_000);
    expect(mod.asked()).toEqual([]);
    expect(mod.held()).toBeUndefined();
    expect(mod.statuses).toEqual([]);
  });

  it("adds boards, defaults to main, and starts over on another server", async () => {
    mod.host.mcp.call.mockResolvedValueOnce(answer([], { plan: "4@a" }));
    mod.host.mcp.call.mockResolvedValue(answer([], { plan: "4@a", main: "1@" }));
    await mod.call(write);
    await mod.call({ tool: "mcp__draugh__ack_mark" });
    expect(mod.asked()[1]?.cursors).toEqual({ plan: "4@a", main: null });
    expect(mod.statuses.at(-1)).toBe("watching plan, main");
    await mod.call(write);
    expect(mod.asked()[2]).toMatchObject({ cursors: { plan: "4@a", main: "1@" }, claims: ["plan"] });
    expect(mod.held()).toEqual({ server: "draugh", cursors: { plan: "4@a", main: "1@" } });
    mod.host.mcp.call.mockResolvedValue(answer([], { plan: "9@b" }));
    await mod.call({ ...write, tool: "mcp__plugin_draugh_draugh__write_card" });
    expect(mod.asked().at(-1)).toMatchObject({ server: "plugin_draugh_draugh", cursors: { plan: null } });
  });

  it("stops asking about boards that are gone", async () => {
    await mod.call(write);
    await mod.pass(4_000);
    expect(mod.asked()).toHaveLength(1);
    expect(mod.statuses).toEqual([undefined]);
  });

  it("pauses while Draugh is down, then catches up", async () => {
    mod.host.mcp.call.mockResolvedValue({ ...answer(["bad"], { plan: "1@a" }), isError: true });
    await mod.call(write);
    expect(mod.statuses).toEqual(["reviews paused, retrying"]);
    expect(mod.asked()[0]?.claims).toEqual(["plan"]);
    await mod.pass(28_000);
    expect(mod.asked()).toHaveLength(1);
    mod.host.mcp.call.mockResolvedValueOnce({ isError: false, content: [] });
    await mod.pass(2_000);
    expect(mod.asked()).toHaveLength(2);
    expect(mod.asked()[1]?.claims).toEqual(["plan"]);
    mod.host.mcp.call.mockResolvedValueOnce({ isError: false, content: [{ type: "image" }] });
    await mod.pass(30_000);
    expect(mod.asked()).toHaveLength(3);
    mod.host.mcp.call.mockResolvedValue(answer(["late"], { plan: "9@a" }));
    await mod.call(write);
    expect(mod.host.prompt.submit).toHaveBeenCalledExactlyOnceWith({ text: "late" });
  });

  it("asks once at a time, and drops an answer when the boards changed meanwhile", async () => {
    let reply = (_) => undefined;
    mod.host.mcp.call.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
    await mod.call(write);
    await mod.pass(4_000);
    expect(mod.asked()).toHaveLength(1);
    mod.interrupt({ server: "draugh", cursors: { plan: null, side: null } });
    reply(answer(["review"], { plan: "5@a" }));
    await mod.settle();
    mod.host.mcp.call.mockResolvedValue(answer(["review"], { plan: "5@a", side: "1@a" }));
    await mod.pass(2_000);
    expect(mod.asked()[1]?.cursors).toEqual({ plan: null, side: null });
    expect(mod.host.prompt.submit).toHaveBeenCalledTimes(1);
  });

  it("retries following when another write came first", async () => {
    mod.host.state.set.mockResolvedValueOnce({ isSet: false, version: 0 });
    await mod.call(write);
    expect(mod.asked()).toHaveLength(1);
    expect(mod.host.state.get).toHaveBeenCalledTimes(3);
  });

  it("tells the person when Claude Code refuses the prompt", async () => {
    mod.host.mcp.call.mockResolvedValue(answer(["review"], { plan: "5@a" }));
    mod.host.prompt.submit.mockResolvedValue({ drop: "stopped" });
    await mod.call(write);
    expect(mod.host.ui.toast).toHaveBeenCalledExactlyOnceWith("A Draugh review did not reach Claude: stopped");
  });
});
