import { ComposerBubble, ComposerMeta } from "./composer-db-reader";
import { ContentBlock, Conversation, TurnRole } from "../models";
import { extractProjectNameFromPath } from "../utils/workspace-resolver";

export function metaToConversation(meta: ComposerMeta, bubbles: ComposerBubble[]): Conversation {
  const turns = bubbles
    .filter((b) => (b.type === 1 || b.type === 2) && (b.text.trim().length > 0 || Boolean(b.thinking?.trim())))
    .map((b) => {
      const blocks: ContentBlock[] = [];
      if (b.thinking) {
        const body = b.text ? `\n\n${b.text}` : "";
        blocks.push({
          type: "text",
          text: `<details>\n<summary>Thinking</summary>\n\n${b.thinking}\n\n</details>${body}`,
        });
      } else {
        blocks.push({ type: "text", text: b.text });
      }
      return {
        role: (b.type === 1 ? "user" : "assistant") as TurnRole,
        blocks,
      };
    });

  const projectName = extractProjectNameFromPath(meta.workspacePath) ?? "general";

  return {
    id: meta.composerId,
    projectName,
    title: meta.name || "Untitled",
    createdAt: new Date(meta.createdAt || meta.lastUpdatedAt || Date.now()),
    turns,
    sourcePath: "",
    subagentPaths: [],
  };
}
