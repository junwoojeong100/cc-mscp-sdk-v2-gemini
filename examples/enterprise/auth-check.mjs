// Shows how the Copilot runtime authenticates in the environment this command runs in, and which
// Claude, GPT and Gemini models that account can use. Run it as the bridge's service user with the bridge's
// environment (COPILOT_HOME and the token variable), from the bridge directory:
//
//   cd /opt/copilot-bridge/app && node /path/to/auth-check.mjs
//
// BRIDGE_DIR overrides the bridge directory (default: the current directory). It never prints a token.
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.env.BRIDGE_DIR || process.cwd());
const load = (file) => import(pathToFileURL(path.join(root, "src", file)).href);
const { createCopilotClient } = await load("copilot-client.mjs");
const { resolveCopilotHome } = await load("copilot-home.mjs");

const client = createCopilotClient({ baseDirectory: resolveCopilotHome(process.env.COPILOT_HOME), logLevel: "error" });
try {
  await client.start();
  const auth = await client.getAuthStatus();
  console.log(JSON.stringify({ isAuthenticated: auth.isAuthenticated, authType: auth.authType ?? null, login: auth.login ?? null, host: auth.host ?? null }));
  if (!auth.isAuthenticated) process.exitCode = 1;
  else {
    const models = await client.listModels();
    console.log(`models: ${models.length}`);
    for (const family of ["claude", "gpt", "gemini"]) {
      console.log(`${family}: ${models.filter((model) => model.id.startsWith(`${family}-`)).map((model) => model.id).join(", ") || "(none)"}`);
    }
  }
} catch (error) {
  console.error(`${error?.name ?? "Error"}: ${String(error?.message ?? error).slice(0, 300)}`);
  process.exitCode = 1;
} finally {
  await client.stop().catch(() => {});
}
