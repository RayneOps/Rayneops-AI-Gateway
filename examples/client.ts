import { stdout } from "node:process";
const env = process.env;
export async function request(path: string, payload: object) {
  const res = await fetch(env.RAYNEOPS_AI_BASE_URL + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RAYNEOPS_AI_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw Error((await res.json()).error.code);
  if (res.headers.get("content-type")?.includes("event-stream")) {
    for await (const bytes of res.body!) stdout.write(bytes);
  } else stdout.write(JSON.stringify(await res.json()) + "\n");
}
const chat = {
  model: env.RAYNEOPS_AI_CHAT_MODEL,
  messages: [{ role: "user", content: "Return JSON with a greeting" }],
};
await request("/chat/completions", chat);
await request("/chat/completions", { ...chat, stream: true });
await request("/chat/completions", { ...chat, response_format: { type: "json_object" } });
await request("/embeddings", { model: env.RAYNEOPS_AI_EMBEDDING_MODEL, input: "hello" });
await request("/rerank", {
  model: env.RAYNEOPS_AI_RERANK_MODEL || "rayneops-rerank",
  query: "hello",
  documents: ["hello", "other"],
});
