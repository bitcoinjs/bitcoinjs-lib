"""Regenerate p2mr_sighash.json using only the Python standard library.

References: BIP341 Common Signature Message, BIP342 signature extension,
and BIP360 0.12.1 at bitcoin/bips@8a959f1c18583398b56f5e727c26ce2d2619020e.
No bitcoinjs-lib code, hashes, transaction serializers or signatures are used.
"""

import hashlib
import json
from pathlib import Path


def sha(data):
    return hashlib.sha256(data).digest()


def tagged(tag, data):
    prefix = sha(tag.encode())
    return sha(prefix + prefix + data)


def compact(size):
    if size < 253:
        return bytes([size])
    if size <= 0xffff:
        return b'\xfd' + size.to_bytes(2, 'little')
    if size <= 0xffffffff:
        return b'\xfe' + size.to_bytes(4, 'little')
    return b'\xff' + size.to_bytes(8, 'little')


def varbytes(data):
    return compact(len(data)) + data


public_key = bytes.fromhex(
    '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
)
leaf_script = b'\x20' + public_key[1:] + b'\xac'
leaf_hash = tagged('TapLeaf', b'\xc0' + varbytes(leaf_script))
sibling_hash = tagged('TapLeaf', b'\xc0' + varbytes(b'\x51'))
root = tagged('TapBranch', min(leaf_hash, sibling_hash) + max(leaf_hash, sibling_hash))
program = b'\x52\x20' + root
inputs = [
    (bytes.fromhex('11' * 32), 1, 0xfffffffd),
    (bytes.fromhex('22' * 32), 2, 0xfffffffc),
]
values = [10000, 20000]
scripts = [program, program]
outputs = [(9000, b'\x00\x14' + bytes.fromhex('33' * 20)), (19000, program)]
version = (2).to_bytes(4, 'little')
locktime = (500).to_bytes(4, 'little')


def outpoint(i):
    return inputs[i][0] + inputs[i][1].to_bytes(4, 'little')


def txout(output):
    return output[0].to_bytes(8, 'little') + varbytes(output[1])


def sighash(index, hash_type, annex):
    anyonecanpay = bool(hash_type & 0x80)
    output_type = 1 if hash_type == 0 else hash_type & 3
    msg = bytes([hash_type]) + version + locktime
    if not anyonecanpay:
        msg += sha(b''.join(outpoint(i) for i in range(len(inputs))))
        msg += sha(b''.join(v.to_bytes(8, 'little') for v in values))
        msg += sha(b''.join(varbytes(s) for s in scripts))
        msg += sha(b''.join(i[2].to_bytes(4, 'little') for i in inputs))
    if output_type not in (2, 3):
        msg += sha(b''.join(txout(o) for o in outputs))
    msg += bytes([2 + bool(annex)])  # ext_flag=1, script-path extension
    if anyonecanpay:
        msg += outpoint(index) + values[index].to_bytes(8, 'little')
        msg += varbytes(scripts[index]) + inputs[index][2].to_bytes(4, 'little')
    else:
        msg += index.to_bytes(4, 'little')
    if annex:
        msg += sha(varbytes(annex))
    if output_type == 3:
        msg += sha(txout(outputs[index]))
    msg += leaf_hash + b'\x00' + b'\xff' * 4  # key_version, codesep_pos
    return tagged('TapSighash', b'\x00' + msg).hex()


unsigned_tx = version + compact(len(inputs))
for i, item in enumerate(inputs):
    unsigned_tx += outpoint(i) + b'\x00' + item[2].to_bytes(4, 'little')
unsigned_tx += compact(len(outputs)) + b''.join(txout(o) for o in outputs) + locktime
cases = [
    ('DEFAULT', 0, 0x00, b''),
    ('ALL', 1, 0x01, b''),
    ('NONE', 0, 0x02, b''),
    ('SINGLE', 1, 0x03, b''),
    ('ALL_ANYONECANPAY_ANNEX', 1, 0x81, bytes.fromhex('50010203')),
]
fixture = {
    'reference': 'BIP341/BIP342; BIP360 0.12.1 at bitcoin/bips@8a959f1c18583398b56f5e727c26ce2d2619020e',
    'unsignedTx': unsigned_tx.hex(),
    'prevouts': [{'value': str(v), 'script': s.hex()} for v, s in zip(values, scripts)],
    'publicKey': public_key.hex(),
    'leafScript': leaf_script.hex(),
    'leafHash': leaf_hash.hex(),
    'merkleRoot': root.hex(),
    'controlBlock': (b'\xc1' + sibling_hash).hex(),
    'vectors': [
        {'name': name, 'inputIndex': i, 'hashType': h, 'annex': a.hex(), 'digest': sighash(i, h, a)}
        for name, i, h, a in cases
    ],
}
Path(__file__).with_name('p2mr_sighash.json').write_text(json.dumps(fixture, indent=2) + '\n')
