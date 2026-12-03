param([switch]$ShowPassword)
$ErrorActionPreference = 'Stop'
if ($ShowPassword) {
  $state = Split-Path -Parent $PSScriptRoot
  $credential = Import-Clixml -LiteralPath (Join-Path $state 'private/grafana-owner.xml')
  Write-Host $credential.GetNetworkCredential().Password
}
Start-Process 'http://127.0.0.1:3308/d/killex-overview/'
