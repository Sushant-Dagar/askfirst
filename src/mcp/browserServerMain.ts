// Run the browser MCP server over stdio, so any MCP client (this agent, Claude Desktop, etc.) can use it.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createBrowserServer } from "./browserServer.js";

const allowed = process.env.ALLOWED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean);
const { server, close } = createBrowserServer({ allowedOrigins: allowed });
await server.connect(new StdioServerTransport());

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await close();
    process.exit(0);
  });
}
