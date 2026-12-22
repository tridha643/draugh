import { useState } from "react";
import { FIRST_GROUP_TOOLS, rememberGroupTool, type GroupMemory } from "../engine/toolGroups";
import type { Tool } from "../types";

export function useGroupMemory(tool: Tool): GroupMemory {
  const [memory, setMemory] = useState(() => rememberGroupTool(FIRST_GROUP_TOOLS, tool));
  const current = rememberGroupTool(memory, tool);
  if (current !== memory) setMemory(current);
  return current;
}
