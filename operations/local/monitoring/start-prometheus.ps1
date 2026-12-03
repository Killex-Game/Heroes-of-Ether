$ErrorActionPreference = 'Stop'
$state = Split-Path -Parent $PSScriptRoot
$binary = Join-Path $state 'prometheus-3.16.0/prometheus-3.16.0.windows-amd64/prometheus.exe'
$config = Join-Path $PSScriptRoot 'prometheus.yml'
$storage = Join-Path $state 'history'
$process = Start-Process -FilePath $binary -WorkingDirectory $state -WindowStyle Hidden -Wait -PassThru -ArgumentList @(
  "--config.file=`"$config`"",
  '--web.listen-address=127.0.0.1:9098',
  "--storage.tsdb.path=`"$storage`"",
  '--storage.tsdb.retention.time=14d',
  '--storage.tsdb.retention.size=2GB'
)
exit $process.ExitCode
