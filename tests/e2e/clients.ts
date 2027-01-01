import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHarness, adminHeaders, loginOwner, unique } from "../integration/harness.js";
const h = await createHarness();
try {
  const url = await h.app.listen({ host: "127.0.0.1", port: 0 });
  const headers = adminHeaders(await loginOwner(h.app));
  async function admin(path: string, payload?: object) {
    const response = await h.app.inject({
      method: payload ? "POST" : "GET",
      url: "/admin/api/v1/" + path,
      headers,
      payload,
    });
    if (response.statusCode >= 400) throw Error("Setup failed " + response.statusCode);
    return response.body ? response.json() : {};
  }
  const path =
    "applications/" +
    (await admin("applications", { name: "Client verification", slug: unique("clients") })).id;
  for (const model of (await admin("models")).data)
    if (
      model.provider === "mock" &&
      ["fixture-echo", "fixture-embedding", "fixture-rerank"].includes(model.alias)
    )
      await admin(path + "/models/" + model.id, {});
  const issued = await admin(path + "/keys", {
    name: "temporary",
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  });
  try {
    const env = {
      ...process.env,
      RAYNEOPS_AI_BASE_URL: url + "/v1",
      RAYNEOPS_AI_API_KEY: issued.key,
      RAYNEOPS_AI_CHAT_MODEL: "fixture-echo",
      RAYNEOPS_AI_EMBEDDING_MODEL: "fixture-embedding",
      RAYNEOPS_AI_RERANK_MODEL: "fixture-rerank",
    };
    const win = process.platform === "win32";
    const commands: [string, string[]][] = [
      [win ? "python" : "python3", ["examples/client.py"]],
      [process.execPath, ["--import", "tsx", "examples/client.ts"]],
      [win ? "C:/Program Files/Git/bin/bash.exe" : "sh", ["examples/client.sh"]],
      [win ? "powershell.exe" : "pwsh", ["-NoProfile", "-File", "examples/client.ps1"]],
    ];
    for (const [command, args] of commands) {
      const file = args.at(-1);
      try {
        const { stdout } = await promisify(execFile)(command, args, {
          env,
          timeout: 60000,
          windowsHide: true,
        });
        if (!["[DONE]", "embedding", "relevance_score", "echo"].every((part) => stdout.includes(part)))
          throw Error("Missing response");
        process.stdout.write(file + " passed\n");
      } catch {
        process.stderr.write(file + " failed\n");
        process.exitCode = 1;
      }
    }
  } finally {
    await admin("keys/" + issued.metadata.id + "/revoke", {});
  }
} finally {
  await h.close();
}
