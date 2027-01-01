#!/bin/sh
set -eu
call() {
 printf 'Authorization: Bearer %s\n' "$RAYNEOPS_AI_API_KEY" | curl -sS -N --fail-with-body -H @- -H 'Content-Type: application/json' -d "$2" "$RAYNEOPS_AI_BASE_URL/$1"
 printf '\n'
}
chat='"model":"'"$RAYNEOPS_AI_CHAT_MODEL"'","messages":[{"role":"user","content":"Return JSON with a greeting"}]'
call chat/completions "{$chat}"
call chat/completions "{$chat,\"stream\":true}"
call chat/completions "{$chat,\"response_format\":{\"type\":\"json_object\"}}"
call embeddings "{\"model\":\"$RAYNEOPS_AI_EMBEDDING_MODEL\",\"input\":\"hello\"}"
rank=${RAYNEOPS_AI_RERANK_MODEL:-rayneops-rerank}
call rerank '{"model":"'"$rank"'","query":"hello","documents":["hello","other"]}'
