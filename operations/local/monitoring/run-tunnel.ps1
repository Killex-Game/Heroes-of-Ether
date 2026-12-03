$ErrorActionPreference = 'Stop'
$keyDir = Join-Path $env:LOCALAPPDATA 'Killex/monitoring/tunnel'
$identity = Join-Path $keyDir 'monitor_ed25519'
$knownHosts = Join-Path $keyDir 'known_hosts'
foreach ($file in @($identity,$knownHosts)) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing monitoring tunnel file $file" }
}
$client = Join-Path $env:SystemRoot 'System32/OpenSSH/ssh.exe'
$sshArgs = @('-NT','-F','NUL','-o','BatchMode=yes','-o','IdentitiesOnly=yes',
    '-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3',
    '-o','ExitOnForwardFailure=yes','-o','StrictHostKeyChecking=yes','-o',"UserKnownHostsFile=$knownHosts",
    '-i',$identity,'-L','127.0.0.1:19319:127.0.0.1:9319',
    '-L','127.0.0.1:3308:127.0.0.1:13308','-R','127.0.0.1:19398:127.0.0.1:9098',
    'killex-monitor-link@195.208.123.221')
while ($true) {
    & $client @sshArgs
    Start-Sleep -Seconds 15
}
