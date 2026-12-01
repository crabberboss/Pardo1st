# -*- mode: python ; coding: utf-8 -*-

from pathlib import Path
import sys

runtime_bin = Path(sys.prefix) / 'Library' / 'bin'
runtime_dlls = ('ffi.dll', 'ffi-8.dll', 'ffi-7.dll', 'libssl-3-x64.dll',
                'libcrypto-3-x64.dll', 'libbz2.dll', 'liblzma.dll',
                'libexpat.dll', 'libmpdec-4.dll')


a = Analysis(
    ['desktop.py'],
    pathex=[],
    binaries=[(str(runtime_bin / name), '.') for name in runtime_dlls if (runtime_bin / name).is_file()],
    datas=[('index.html', '.'), ('app.js', '.'), ('styles.css', '.'), ('pardo-theme.css', '.'), ('pardo.jpg', '.')],
    hiddenimports=[],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='PardoAgent',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=['pardo.jpg'],
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name='PardoAgent',
)
