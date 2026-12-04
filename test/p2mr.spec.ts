import * as assert from 'assert';
import BIP32Factory from 'bip32';
import { describe, it } from 'mocha';
import * as ecc from 'tiny-secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import { taggedHash } from 'bitcoinjs-lib/src/crypto';
import { tapBranchHash } from 'bitcoinjs-lib/src/payments/bip341';
import { tapTreeToList } from 'bitcoinjs-lib/src/psbt/bip371';
import * as tools from 'uint8array-tools';
import construction from './fixtures/bip360/p2mr_construction.json';
import pqcConstruction from './fixtures/bip360/p2mr_pqc_construction.json';

bitcoin.initEccLib(ecc);
const bip32 = BIP32Factory(ecc);

function leafHash(version: number, script: Uint8Array): Uint8Array {
  assert.ok(script.length < 253);
  return taggedHash(
    'TapLeaf',
    tools.concat([Uint8Array.from([version, script.length]), script]),
  );
}

function branch(a: Uint8Array, b: Uint8Array): Uint8Array {
  return tools.compare(a, b) < 0 ? tapBranchHash(a, b) : tapBranchHash(b, a);
}

function toTree(node: any): any {
  if (Array.isArray(node)) return [toTree(node[0]), toTree(node[1])];
  return {
    output: Uint8Array.from(Buffer.from(node.script, 'hex')),
    version: node.leafVersion,
  };
}

function flatten(node: any, acc: any[] = []): any[] {
  if (Array.isArray(node)) {
    flatten(node[0], acc);
    flatten(node[1], acc);
    return acc;
  }
  acc.push(node);
  return acc;
}

describe('P2MR BIP 360', () => {
  for (const file of [construction, pqcConstruction]) {
    for (const vector of (file as any).test_vectors) {
      if (!vector.expected.bip350Address) continue;
      const unsafe = vector.expected.scriptPathControlBlocks.some(
        (cb: string) => cb.length === 2,
      );
      it(
        (unsafe ? 'unsafe ' : '') + vector.id + ' matches the BIP vector',
        () => {
          const scriptTree = toTree(vector.given.scriptTree);
          const payment = bitcoin.payments.p2mr({ scriptTree });
          assert.strictEqual(payment.address, vector.expected.bip350Address);
          assert.strictEqual(
            payment.output && tools.toHex(payment.output),
            vector.expected.scriptPubKey,
          );
          assert.strictEqual(
            payment.hash && tools.toHex(payment.hash),
            vector.intermediary.merkleRoot,
          );

          const seen = new Map<string, number>();
          const leaves = flatten(vector.given.scriptTree);
          leaves.forEach((leaf, i) => {
            const key = leaf.script + ':' + leaf.leafVersion;
            const occurrence = seen.get(key) ?? 0;
            seen.set(key, occurrence + 1);
            const spent = bitcoin.payments.p2mr({
              scriptTree,
              redeem: {
                output: Uint8Array.from(Buffer.from(leaf.script, 'hex')),
                redeemVersion: leaf.leafVersion,
              },
              leafIndex: occurrence,
            });
            const control = spent.witness![spent.witness!.length - 1];
            assert.strictEqual(
              tools.toHex(control),
              vector.expected.scriptPathControlBlocks[i],
            );
          });
        },
      );
    }
  }

  it('hashes leaf version 0 as 0x00 and writes control byte 0x01', () => {
    const left = Uint8Array.from([0x51]);
    const right = Uint8Array.from([0x52]);
    const expected = branch(leafHash(0x00, left), leafHash(0xc0, right));
    const payment = bitcoin.payments.p2mr({
      scriptTree: [
        { output: left, version: 0x00 },
        { output: right, version: 0xc0 },
      ],
      redeem: { output: left, redeemVersion: 0 },
    });
    assert.strictEqual(tools.toHex(payment.hash!), tools.toHex(expected));
    const control = payment.witness![1];
    assert.strictEqual(control[0], 0x01);
    assert.strictEqual(control[0] & 0xfe, 0x00);
    const list = tapTreeToList(payment.scriptTree!);
    assert.strictEqual(list[0].leafVersion, 0x00);
  });

  it('warns when a depth-zero tree is built and does not warn for two leaves', () => {
    const seen: string[] = [];
    const orig = console.warn;
    console.warn = (msg?: unknown) => {
      seen.push(String(msg));
    };
    try {
      bitcoin.payments.p2mr({
        scriptTree: { output: Uint8Array.from([0x51]), version: 0xc0 },
      });
      bitcoin.payments.p2mr({
        scriptTree: [
          { output: Uint8Array.from([0x51]), version: 0xc0 },
          { output: Uint8Array.from([0x52]), version: 0xc0 },
        ],
      });
    } finally {
      console.warn = orig;
    }
    const depthZero = seen.filter(msg => msg.includes('anyone-can-spend'));
    assert.strictEqual(depthZero.length, 1);
  });

  it('rejects a two-element witness ending in 0x50 without calling it a key-path spend', () => {
    assert.throws(
      () => {
        bitcoin.payments.p2mr({
          hash: Buffer.alloc(32, 1),
          witness: [Uint8Array.from([0x51]), Uint8Array.from([0x50, 0x00])],
        });
      },
      (err: unknown) => {
        const message = (err as Error).message;
        assert.match(message, /0x50/);
        assert.doesNotMatch(message, /key-path/);
        return true;
      },
    );
  });

  it('rejects an even control byte, a bad control-block length, and m > 128', () => {
    const hash = Buffer.alloc(32, 2);
    const script = Uint8Array.from([0x51]);
    assert.throws(() => {
      bitcoin.payments.p2mr({
        hash,
        witness: [script, Uint8Array.from([0xc0])],
      });
    }, /parity bit must be 1/);

    assert.throws(() => {
      bitcoin.payments.p2mr({
        hash,
        witness: [script, Uint8Array.from([0xc1, 0xff])],
      });
    }, /control-block length of 2 is incorrect/);

    const deep = new Uint8Array(1 + 32 * 129);
    deep[0] = 0xc1;
    assert.throws(() => {
      bitcoin.payments.p2mr({
        hash,
        witness: [script, deep],
      });
    }, /script path is too long\. Got 129/);
  });

  it('does not apply the P2MR control-block rule to a Taproot input', () => {
    const script0 = Uint8Array.from([0x51]);
    const script1 = Uint8Array.from([0x52]);
    const h0 = leafHash(0xc0, script0);
    const h1 = leafHash(0xc0, script1);
    const root = branch(h0, h1);
    const control = tools.concat([Uint8Array.from([0xc1]), h1]);
    const leaf = {
      leafVersion: 0xc0,
      script: script0,
      controlBlock: control,
    };

    const key = bip32.fromSeed(Buffer.alloc(64, 1));
    const p2trScript = bitcoin.payments.p2tr({
      internalPubkey: key.publicKey.slice(1),
    }).output!;
    const p2mrScript = bitcoin.payments.p2mr({ hash: root }).output!;

    const taproot = new bitcoin.Psbt();
    assert.throws(() => {
      taproot.addInput({
        hash: Buffer.alloc(32, 3),
        index: 0,
        witnessUtxo: { value: 1000n, script: p2trScript },
        tapMerkleRoot: root,
        tapLeafScript: [leaf],
      });
    }, /Tapleaf not part of taptree/);

    const incomplete = new bitcoin.Psbt();
    assert.throws(() => {
      incomplete.addInput({
        hash: Buffer.alloc(32, 4),
        index: 0,
        tapMerkleRoot: root,
        tapLeafScript: [leaf],
      });
    }, /Tapleaf not part of taptree/);

    const p2mrPsbt = new bitcoin.Psbt();
    p2mrPsbt.addInput({
      hash: Buffer.alloc(32, 5),
      index: 0,
      witnessUtxo: { value: 1000n, script: p2mrScript },
      tapMerkleRoot: root,
      tapLeafScript: [leaf],
    });
    assert.strictEqual(p2mrPsbt.data.inputs[0].tapLeafScript!.length, 1);
  });
});
