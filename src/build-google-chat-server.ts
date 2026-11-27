// Server factory, separate from the stdio entry so tests can run it in-process.
import { McpServer } from "@modelcontextprotocol/server";
import { registerAddWebhookTool } from "./tools/add-webhook-tool.js";
import { registerListMessagesTool } from "./tools/list-messages-tool.js";
import { registerListTargetsTools } from "./tools/list-targets-tools.js";
import { registerLoginTool } from "./tools/login-tool.js";
import { registerSaveTargetTool } from "./tools/save-target-tool.js";
import { registerSearchMessagesTool } from "./tools/search-messages-tool.js";
import { registerSendMessageTool } from "./tools/send-message-tool.js";

export function buildGoogleChatServer(): McpServer {
  const server = new McpServer({ name: "google-chat-mcp-server", version: "1.0.0" });
  registerListTargetsTools(server);
  registerSendMessageTool(server);
  registerListMessagesTool(server);
  registerSearchMessagesTool(server);
  registerLoginTool(server);
  registerAddWebhookTool(server);
  registerSaveTargetTool(server);
  return server;
}
