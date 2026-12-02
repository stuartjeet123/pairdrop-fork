$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$gitBashPaths = @()

foreach ($programFilesRoot in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, "$env:LOCALAPPDATA\Programs")) {
    if ($programFilesRoot) {
        $gitBashPaths += Join-Path $programFilesRoot "Git\bin\bash.exe"
    }
}

$gitBash = $gitBashPaths | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $gitBash) {
    throw "Git Bash was not found. Install Git for Windows and try again."
}
if ($args.Count -eq 0) {
    throw "Select one or more files or folders to send with PairDrop."
}

$argumentsFile = Join-Path $env:TEMP ("pairdrop-" + [Guid]::NewGuid().ToString("N") + ".txt")
$utf8WithoutBom = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
$encodedPaths = @($args | ForEach-Object {
    [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_))
})
$previousArgumentsFile = $env:PAIRDROP_ARGUMENTS_FILE
$exitCode = 1

try {
    [IO.File]::WriteAllLines($argumentsFile, $encodedPaths, $utf8WithoutBom)
    $env:PAIRDROP_ARGUMENTS_FILE = $argumentsFile
    & $gitBash --login "$scriptDir\send-with-pairdrop-windows.sh"
    $exitCode = $LASTEXITCODE
} finally {
    if ($null -eq $previousArgumentsFile) {
        Remove-Item Env:PAIRDROP_ARGUMENTS_FILE -ErrorAction SilentlyContinue
    } else {
        $env:PAIRDROP_ARGUMENTS_FILE = $previousArgumentsFile
    }
    Remove-Item -LiteralPath $argumentsFile -ErrorAction SilentlyContinue
}

exit $exitCode