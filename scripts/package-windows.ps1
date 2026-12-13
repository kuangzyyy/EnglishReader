[CmdletBinding()]
param([string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$version = (Get-Content -Raw -LiteralPath (Join-Path $project 'package.json') | ConvertFrom-Json).version
$target = Join-Path $project 'src-tauri/target/release'
$out = if ($OutputDirectory) {
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
} else {
    Join-Path $project "release/$version"
}
$prefix = "EnglishReader_$version"
$setup = Get-Item -LiteralPath (Join-Path $target "bundle/nsis/${prefix}_x64-setup.exe")
$runtime = Join-Path $target 'offline'
$demoSha = 'A3D2B0D197173A70B8CBA5962F5EDC231F43EA3765F08E96AE2AB7B0D09CC67B'

$include = @(
    'dictionary.sqlite3', 'speech/espeak-ng.exe', 'speech/espeak-ng-data/en_dict',
    'speech/espeak-ng-data/intonations', 'speech/espeak-ng-data/phondata',
    'speech/espeak-ng-data/phonindex', 'speech/espeak-ng-data/phontab',
    'speech/espeak-ng-data/lang/gmw/en', 'speech/espeak-ng-data/lang/gmw/en-US',
    'THIRD_PARTY_NOTICES.md', 'demo/The Arrow and the Song.pdf', 'demo/translation.json'
)
foreach ($folder in 'licenses', 'web-licenses', 'export-licenses', 'font-licenses') {
    $include += Get-ChildItem -LiteralPath (Join-Path $runtime $folder) -File |
        ForEach-Object { "$folder/$($_.Name)" }
}
if ((Get-FileHash -LiteralPath (Join-Path $runtime 'demo/The Arrow and the Song.pdf')).Hash -ne $demoSha) {
    throw 'The bundled demo differs from the supplied PDF.'
}

New-Item -ItemType Directory -Path $out -Force | Out-Null
$work = Join-Path $out ([guid]::NewGuid().ToString('N'))
$payload = Join-Path $work 'EnglishReader'
New-Item -ItemType Directory -Path $payload | Out-Null
try {
    Copy-Item -LiteralPath (Join-Path $target 'englishreader.exe') -Destination $payload
    Copy-Item -LiteralPath (Join-Path $project 'LICENSE') -Destination $payload
    Copy-Item -LiteralPath (Join-Path $project 'docs/USER_GUIDE.md') -Destination $payload
    foreach ($item in $include) {
        $destination = Join-Path $payload "offline/$item"
        New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $runtime $item) -Destination $destination
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zipName = "${prefix}_windows-x64.zip"
    $zip = Join-Path $work $zipName
    [IO.Compression.ZipFile]::CreateFromDirectory($work, (Join-Path $out ".$zipName.tmp"), 'Optimal', $false)
    Move-Item -LiteralPath (Join-Path $out ".$zipName.tmp") -Destination $zip
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $actual = @($archive.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
        $expected = @('EnglishReader/englishreader.exe', 'EnglishReader/LICENSE', 'EnglishReader/USER_GUIDE.md')
        $expected += $include | ForEach-Object { "EnglishReader/offline/$_" }
        if (Compare-Object ($actual | Sort-Object) ($expected | Sort-Object)) {
            throw 'Unexpected or missing entries in the portable package.'
        }
    } finally {
        $archive.Dispose()
    }
    Move-Item -LiteralPath $zip -Destination (Join-Path $out $zipName) -Force
    Copy-Item -LiteralPath $setup.FullName -Destination $out
    $checksums = foreach ($name in @($setup.Name, $zipName)) {
        $file = Get-Item -LiteralPath (Join-Path $out $name)
        $hash = (Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()
        "$hash  $name"
        Write-Host "$name $($file.Length) bytes $hash"
    }
    $checksums | Set-Content -LiteralPath (Join-Path $out 'SHA256SUMS.txt') -Encoding ascii
} finally {
    $verified = (Resolve-Path -LiteralPath $work).Path
    if ($verified -eq $work -and (Split-Path -Parent $verified) -eq $out) {
        Remove-Item -LiteralPath $verified -Recurse -Force
    }
}
