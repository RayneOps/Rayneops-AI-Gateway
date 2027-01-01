
$ErrorActionPreference = "Stop"
function Invoke-GatewayExample($Path, $Body) {
    $headers = @{Authorization="Bearer $env:RAYNEOPS_AI_API_KEY"}
    (Invoke-WebRequest -Uri "$env:RAYNEOPS_AI_BASE_URL/$Path" -Method Post -Headers $headers -ContentType application/json -Body ($Body | ConvertTo-Json -Depth 8) -UseBasicParsing).Content
}
$chat = @{model=$env:RAYNEOPS_AI_CHAT_MODEL;messages=@(@{role="user";content="Return a JSON greeting"})}
Invoke-GatewayExample chat/completions $chat
Invoke-GatewayExample chat/completions ($chat + @{stream=$true})
Invoke-GatewayExample chat/completions ($chat + @{response_format=@{type="json_object"}})
Invoke-GatewayExample embeddings @{model=$env:RAYNEOPS_AI_EMBEDDING_MODEL;input="hello"}
$rank = if ($env:RAYNEOPS_AI_RERANK_MODEL) { $env:RAYNEOPS_AI_RERANK_MODEL } else { "rayneops-rerank" }
Invoke-GatewayExample rerank @{model=$rank;query="hello";documents=@("hello","other")}
