param([switch]$Apply,[switch]$FreeVerified,[ValidatePattern('^[a-z0-9-]+$')][string]$Slug='forgemind',[string[]]$AuditIds)
$ErrorActionPreference='Stop'
$base='http://127.0.0.1:4100/admin/api/v1'
$session=New-Object Microsoft.PowerShell.Commands.WebRequestSession
$headers=@{}
function Invoke-OwnerApi($Path,$Body=$null) {
    $params=@{Uri=$base+$Path;WebSession=$session;Headers=$headers;MaximumRedirection=0;TimeoutSec=10;UseBasicParsing=$true}
    if ($null -ne $Body) {
        $params.Method='POST'
        $params.ContentType='application/json'
        $params.Body=[Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 6))
    }
    try { Invoke-RestMethod @params } catch { throw "Admin call failed at $Path. Check login, session and Gateway status." }
}
$credential=Get-Credential -Message 'Gateway owner email and password'
$auth=Invoke-OwnerApi '/auth/login' @{email=$credential.UserName;password=$credential.GetNetworkCredential().Password}
$headers['x-csrf-token']=$auth.csrfToken
$credential=$null
$offset=0
$apps=@()
do {
    $page=@((Invoke-OwnerApi "/applications?limit=100&offset=$offset").data)
    $apps+=@($page | Where-Object slug -CEQ $Slug)
    $offset+=100
} while ($page.Count -eq 100)
if ($apps.Count -ne 1 -or $apps[0].status -ne 'active') { throw 'Require a unique active application slug.' }
$path='/applications/'+$apps[0].id
$policy=Invoke-OwnerApi "$path/policy"
$ops=Invoke-OwnerApi '/operations'
$id='nvidia/nemotron-3-ultra-550b-a55b'
$alias='rayneops-engineer'
$model=(Invoke-OwnerApi '/models').data | Where-Object alias -CEQ $alias
$c=$model.capabilities
if ($model -and ($model.provider -cne 'nvidia' -or $model.providerModelId -cne $id -or !$model.enabled -or $true -ne ($c.chat -is [bool] -and $c.chat -and $c.json -is [bool] -and $c.json -and $c.free -is [bool] -and $c.free) -or $c.environment -ne 'development' -or $c.fallback -or ($null -ne $c.maxOutput -and $c.maxOutput -lt 4096))) { throw 'Alias conflict. Review existing binding manually.' }
$grant=(Invoke-OwnerApi "$path/models").data | Where-Object alias -CEQ $alias
$ready=$ops.engineerAllowed -and ($ops.providers | Where-Object id -EQ nvidia).configured -and !$ops.settings.paused -and 'nvidia' -notin $ops.settings.disabled -and $policy.external -and $policy.maxOutput -ge 4096 -and $policy.environment -eq 'development' -and $ops.environment -eq 'development'
[pscustomobject]@{Slug=$Slug;CreateModel=(!$model);Grant=(!$grant);ReadyForBinding=$ready;Allowlisted=$ops.engineerAllowed;External=$policy.external;TimeoutMs=$ops.timeoutMs;MaxOutput=$policy.maxOutput}
if ($AuditIds) {
    if (!$ready -or !$grant -or !$model) {throw 'Binding or policy unavailable.'}
    foreach ($rid in $AuditIds) {
        $row=@($ops.events | Where-Object { $_.requestId -ceq $rid -and $_.applicationId -eq $apps[0].id })
        if ($row.Count -ne 1 -or $row[0].provider -cne 'nvidia' -or $row[0].actualModel -cne $id -or $row[0].modelAlias -cne $alias -or $row[0].retries -ne 0) { throw 'Unmatched inference event.' }
        $row | Select-Object requestId,status,provider,modelAlias,actualModel,totalTokens,latencyMs,retries,errorCategory
    }
    return
}
if (!$Apply) { return }
if (!$FreeVerified -or !$ready) { throw 'Verify free eligibility and configure controls manually before Apply.' }
if (!$model) {
    $model=Invoke-OwnerApi '/models' @{alias=$alias;provider='nvidia';providerModelId=$id;displayName='Nemotron Ultra';enabled=$true;capabilities=@{chat=$true;json=$true;free=$true;environment='development';maxOutput=4096}}
    Write-Output "Created binding $($model.id)"
}
if (!$grant) {
    $null=Invoke-OwnerApi "$path/models/$($model.id)" @{}
    Write-Output "Granted $path/models/$($model.id)"
}
