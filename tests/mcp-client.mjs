// Pakai: MCP_TOKEN=... node tests/mcp-client.mjs create "Judul task"  |  get <id>
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const [cmd, arg] = process.argv.slice(2);
const c = new Client({ name: 'e2e', version: '0' });
await c.connect(new StreamableHTTPClientTransport(new URL(process.env.MCP_URL ?? 'http://localhost:4100/mcp'), { requestInit: { headers: { authorization: `Bearer ${process.env.MCP_TOKEN}` } } }));
const r = await c.callTool(cmd === 'create' ? { name: 'create_task', arguments: { title: arg } } : { name: 'get_task', arguments: { id: arg } });
console.log(r.content[0].text);
await c.close();
