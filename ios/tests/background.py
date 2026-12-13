"""Static checks. Does not emulate Bluetooth or claim an Apple build."""
from pathlib import Path
import plistlib
import re

base = Path(__file__).resolve().parents[1]
src = base / 'Iskra'
meta = plistlib.loads((src / 'Info.plist').read_bytes())
assert set(meta['UIBackgroundModes']) == {'bluetooth-central', 'bluetooth-peripheral'}
assert meta['NSBluetoothAlwaysUsageDescription']
project = (base / 'Iskra.xcodeproj' / 'project.pbxproj').read_text()
assert 'com.apple.BackgroundModes = { enabled = 1; };' in project
assert 'path = ../web; sourceTree = SOURCE_ROOT;' in project
for file in src.glob('*.swift'):
    assert project.count(f'/* {file.name} in Sources */') == 2, file

ble = (src / 'BleLink.swift').read_text()
for manager in ['CBCentralManager', 'CBPeripheralManager']:
    assert manager + 'OptionRestoreIdentifierKey' in ble
assert ble.count('willRestoreState dict:') == 2
assert 'scanForPeripherals(withServices: [serviceID]' in ble
android = (base.parent / 'android/src/org/iskra/direct/BleLink.java').read_text()
for uuid in re.findall(r'CBUUID\(string: "([a-f0-9-]+)"', ble):
    assert uuid in android, uuid

worker = (src / 'ProtocolVM.swift').read_text()
files = re.findall(r'"([a-z/]+\.js)"', worker)
assert files == ['runtime.js', 'vendor/nacl.js', 'protocol.js', 'mesh.js', 'worker.js']
for name in files:
    assert (base.parent / 'web' / name).is_file()
assert 'SecRandomCopyBytes' in worker and 'import WebKit' not in worker
host = (src / 'Courier.swift').read_text()
assert 'try persist(next, dirty: true)' in host
assert host.index('try persist(next, dirty: true)') < host.index('ble.send(frame[0], frame[1])')
assert 'waitingForAck' in host
assert 'Courier.shared.launch()' in (src / 'App.swift').read_text()
store = (src / 'CourierStore.swift').read_text()
assert 'kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly' in store
assert '.completeFileProtectionUntilFirstUserAuthentication' in store
print('PASS Xcode membership, background modes, restore hooks, host resources, protection policy')
