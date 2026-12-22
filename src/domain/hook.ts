import { Option, Schema } from "effect";

const TRACE_HOOK_MARKER = "trace-sync --hook";

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
type JsonObject = typeof JsonObject.Type;

const decodeObject = Schema.decodeUnknownOption(JsonObject);
const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));
const decodeCommands = Schema.decodeUnknownOption(
  Schema.Struct({ hooks: Schema.Array(Schema.Struct({ command: Schema.String })) }),
);

const isTraceHookGroup = (group: unknown): boolean =>
  Option.match(decodeCommands(group), {
    onNone: () => false,
    onSome: ({ hooks }) => hooks.some((hook) => hook.command.includes(TRACE_HOOK_MARKER)),
  });

interface StopHookInstall {
  readonly settings: JsonObject;
  readonly status: "installed" | "already-installed";
}

export const installStopHook = (settings: unknown, command: string): Option.Option<StopHookInstall> =>
  Option.gen(function* () {
    const root = yield* decodeObject(settings);
    const hooks = yield* decodeObject(root["hooks"] ?? {});
    const stop = yield* decodeList(hooks["Stop"] ?? []);
    if (stop.some(isTraceHookGroup)) return { settings: root, status: "already-installed" };
    const entry = { hooks: [{ type: "command", command }] };
    return { settings: { ...root, hooks: { ...hooks, Stop: [...stop, entry] } }, status: "installed" };
  });
