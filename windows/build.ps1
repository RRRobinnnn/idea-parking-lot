# Build the same offline Windows x64 installer on a Windows workstation or runner.
param([string]$NsisPath = "${env:ProgramFiles(x86)}\NSIS\makensis.exe")
$ErrorActionPreference = 'Stop'
$sources = $PSScriptRoot
$work = Join-Path ([IO.Path]::GetTempPath()) ('parking-build-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
if (!(Test-Path -LiteralPath $NsisPath)) { throw 'Install NSIS 3 or pass -NsisPath to makensis.exe.' }
foreach ($tool in 'python','node','npm.cmd','curl.exe') { Get-Command $tool -ErrorAction Stop | Out-Null }

function Download([string]$url, [string]$file) {
    & curl.exe --fail --location --retry 3 --output $file $url
    if ($LASTEXITCODE) { throw "Download failed: $url" }
}
$electron = "$work\electron.zip"
$python = "$work\python.zip"
$model = "$work\speech-model"
$wheels = "$work\wheels"
New-Item -ItemType Directory -Path $model, $wheels | Out-Null
Download 'https://github.com/electron/electron/releases/download/v44.9.3/electron-v44.9.3-win32-x64.zip' $electron
Download 'https://www.python.org/ftp/python/3.14.10/python-3.14.10-embed-amd64.zip' $python
foreach ($file in 'model.bin','config.json','vocabulary.txt','tokenizer.json') {
    Download "https://huggingface.co/Systran/faster-whisper-tiny/resolve/d90ca5fe260221311c53c58e660288d3deb8d356/$file" "$model\$file"
}
Download 'https://raw.githubusercontent.com/openai/whisper/v20250625/LICENSE' "$model\LICENSE.txt"
& python -m pip --isolated download --index-url https://pypi.org/simple --disable-pip-version-check `
    --only-binary=:all: --platform win_amd64 --python-version 3.14 --implementation cp --abi cp314 `
    --require-hashes --no-deps --dest $wheels -r "$sources\speech-wheels.lock"
if ($LASTEXITCODE) { throw 'Speech wheel download failed.' }
& npm.cmd install --prefix $work --no-fund --no-audit --ignore-scripts resedit@1.7.2 pe-library@0.4.1
if ($LASTEXITCODE) { throw 'resedit installation failed.' }
$oldModules = $env:NODE_PATH
try {
    $env:NODE_PATH = "$work\node_modules"
    & python "$sources\build.py" --electron $electron --python $python --wheels $wheels --model $model `
        --license "$model\LICENSE.txt" --stage "$work\stage" --makensis $NsisPath
    if ($LASTEXITCODE) { throw 'Windows installer build failed.' }
} finally { $env:NODE_PATH = $oldModules }
$embedded = "$work\stage\resources\service\runtime\python.exe"
$oldService = $env:PARKING_TEST_SERVICE
try {
    $env:PARKING_TEST_SERVICE = "$work\stage\resources\service"
    & $embedded -B "$sources\test_desktop.py"
    if ($LASTEXITCODE) { throw 'Packaged backend smoke test failed.' }
    & $embedded -B -c "import sys, av, certifi; from faster_whisper import WhisperModel; from faster_whisper.vad import get_vad_model; WhisperModel(sys.argv[1], device='cpu',compute_type='int8',local_files_only=True); get_vad_model(); print('Offline Windows speech runtime loaded')" "$work\stage\resources\service\speech-model"
    if ($LASTEXITCODE) { throw 'Packaged speech engine failed to load.' }
} finally { $env:PARKING_TEST_SERVICE = $oldService }
Write-Host "Build inputs and staging directory: $work"
