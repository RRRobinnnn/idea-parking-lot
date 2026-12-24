"""Build an offline x64 installer from verified local redistribution artifacts.

Inputs: Electron 44.9.3 win32-x64.zip, python.org 3.14.10 embed-amd64.zip,
pip download --only-binary=:all: --platform win_amd64 --python-version 3.14
--implementation cp --abi cp314 --require-hashes -r speech-wheels.lock,
Systran/faster-whisper-tiny snapshot d90ca5fe, OpenAI Whisper LICENSE, NSIS 3.
The build-time Node dependency is resedit 1.7 (or use NODE_PATH).
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
PUBLIC = ('app.js', 'docx.js', 'docx-LICENSE.txt', 'features.js', 'icon.svg', 'index.html',
          'garage.css', 'garage.js', 'connections.js', 'compact.webp', 'coupe.webp', 'deck.webp', 'fleet.webp',
          'manifest.webmanifest', 'notebook-tools.js', 'notebook.css', 'notebook.js', 'qr.js',
          'QR-LICENSE.txt', 'style.css', 'controls.css', 'controls.js', 'sw.js')


def digest(path):
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def check(path, expected):
    if digest(path) != expected:
        raise ValueError(f'Unexpected checksum: {path.name}')


def stage(stage_dir, inputs):
    check(inputs.electron, '41a1ffa0541cb0f2c9b9fe920dd2cef1793ad0ea2ada1a9582958880f4d1b23c')
    check(inputs.python, '90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159')
    for name, expected in {
        'model.bin':'dcb76c6586fc06cbdac6dd21f14cfd129cc4cdd9dce19bf4ffa62e59cbe6e6d1',
        'config.json':'a73a28cdfe1c43ccc7202fa333d1f89c202477271407ae9a7f19afa52039cac8',
        'tokenizer.json':'fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab',
        'vocabulary.txt':'34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913',
    }.items():
        check(inputs.model/name, expected)
    check(inputs.license, 'b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d')
    stage_dir.mkdir()
    with ZipFile(inputs.electron) as archive:
        for member in archive.namelist():
            if member != 'resources/default_app.asar':
                archive.extract(member, stage_dir)
    stage_app(stage_dir)
    service = stage_dir/'resources/service'
    model = service/'speech-model'
    model.mkdir()
    for name in ('model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt'):
        shutil.copyfile(inputs.model/name, model/name)
    shutil.copyfile(inputs.license, model/'LICENSE.txt')

    runtime = service/'runtime'
    with ZipFile(inputs.python) as archive:
        archive.extractall(runtime)
    (runtime/'python314._pth').write_text('python314.zip\n.\n..\nLib/site-packages\n', encoding='ascii')
    packages = runtime/'Lib/site-packages'
    remaining = {row.split('sha256:')[1] for row in (HERE/'speech-wheels.lock').read_text().splitlines() if row.strip()}
    for wheel in sorted(inputs.wheels.glob('*.whl')):
        remaining.remove(digest(wheel))
        with ZipFile(wheel) as archive:
            for member in archive.infolist():
                parts = Path(member.filename).parts
                if member.is_dir():
                    continue
                if parts[0].endswith('.data'):
                    if len(parts) == 3 and parts[1] == 'data' and parts[-1].endswith('.dll'):
                        (runtime/parts[-1]).write_bytes(archive.read(member))
                else:
                    archive.extract(member, packages)
    if remaining:
        raise ValueError('Missing locked Windows wheel(s)')
    exe = stage_dir/'IdeaParkingLot.exe'
    (stage_dir/'electron.exe').rename(exe)
    subprocess.run(['node', str(HERE/'brand.cjs'), str(exe), str(HERE/'app.ico')], check=True)


def stage_app(stage_dir):
    app = stage_dir/'resources/app'
    app.mkdir(parents=True)
    for name in ('package.json', 'main.cjs'):
        shutil.copyfile(HERE/name, app/name)
    service = stage_dir/'resources/service'
    public = service/'public'
    public.mkdir(parents=True)
    # Git on Windows can check out symlinks as a file containing only the target path.
    aliases = {'notebook.js':'app.js', 'notebook.css':'style.css', 'notebook-tools.js':'features.js'}
    for name in PUBLIC:
        shutil.copyfile(ROOT/'public'/aliases.get(name, name), public/name)
    for name in ('server.py', 'local_models.py', 'api_providers.py', 'web_transcribe.py', 'managed_model.py'):
        shutil.copyfile(ROOT/name, service/name)
    (service/'cloud/migrations').mkdir(parents=True)
    shutil.copyfile(ROOT/'cloud/schema.sql', service/'cloud/schema.sql')
    shutil.copyfile(ROOT/'cloud/migrations/0001_trash.sql', service/'cloud/migrations/0001_trash.sql')
    shutil.copyfile(HERE/'desktop.py', service/'desktop.py')
    shutil.copyfile(HERE/'app.ico', service/'app.ico')


def package(stage_dir, compiler):
    # NSIS deletes only files owned by this build. User data is outside this tree.
    manifest = stage_dir.with_suffix('.uninstall.nsh')
    commands = []
    for item in sorted(stage_dir.rglob('*'), key=lambda p: (-len(p.parts), p)):
        relative = str(item.relative_to(stage_dir)).replace('/', '\\').replace('$', '$$')
        commands.append(f'{"RMDir" if item.is_dir() else "Delete"} "$INSTDIR\\{relative}"')
    manifest.write_text('\n'.join(commands), encoding='utf-8-sig')
    version = json.loads((HERE/'package.json').read_text(encoding='utf-8'))['version']
    out = ROOT/'dist'/version/'Idea-Parking-Lot-Windows-x64-Setup.exe'
    out.parent.mkdir(parents=True, exist_ok=True)
    temp = stage_dir.parent/'ParkingSetup.exe'
    nsis_root = compiler.parent.parent if compiler.parent.name in ('mac','linux','Bin') else compiler.parent
    subprocess.run([str(compiler), '-V2', f'-DAPP_VERSION={version}', f'-DOUTPUT={temp}', f'-DSTAGE={stage_dir}',
                    f'-DAPP_ICON={HERE/"app.ico"}', f'-DUNINSTALL_FILES={manifest}', str(HERE/'installer.nsi')],
                   check=True, env={**os.environ, 'NSISDIR':str(nsis_root)})
    pending = out.with_suffix('.partial')
    shutil.copyfile(temp, pending)
    pending.replace(out)
    print(out)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('electron','python','wheels','model','license','stage','makensis'):
        parser.add_argument('--'+name, required=True, type=Path)
    inputs = parser.parse_args()
    stage_dir = inputs.stage.resolve()
    stage(stage_dir, inputs)
    package(stage_dir, inputs.makensis.resolve())
