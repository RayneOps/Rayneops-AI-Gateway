import json
import os
import urllib.request
import urllib.error

env = os.environ

def call(path, **payload):
    request = urllib.request.Request(env["RAYNEOPS_AI_BASE_URL"] + path,
        data=json.dumps(payload).encode(),
        headers={"Authorization": "Bearer " + env["RAYNEOPS_AI_API_KEY"],
                 "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            if payload.get("stream"):
                for line in response:
                    if line.startswith(b"data: "):
                        print(line.decode().strip())
            else:
                print(json.load(response))
    except urllib.error.HTTPError as error:
        raise RuntimeError(json.load(error)["error"]["code"]) from None

chat = dict(model=env["RAYNEOPS_AI_CHAT_MODEL"],
            messages=[dict(role="user", content="Return a JSON greeting")])
call("/chat/completions", **chat)
call("/chat/completions", **chat, stream=True)
call("/chat/completions", **chat, response_format={"type": "json_object"})
call("/embeddings", model=env["RAYNEOPS_AI_EMBEDDING_MODEL"], input="hello")
call("/rerank", model=env.get("RAYNEOPS_AI_RERANK_MODEL", "rayneops-rerank"), query="hello", documents=["hello", "other"])
