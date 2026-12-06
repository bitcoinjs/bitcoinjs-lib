'use strict';
var __createBinding =
  (this && this.__createBinding) ||
  (Object.create
    ? function (o, m, k, k2) {
        if (k2 === undefined) k2 = k;
        var desc = Object.getOwnPropertyDescriptor(m, k);
        if (
          !desc ||
          ('get' in desc ? !m.__esModule : desc.writable || desc.configurable)
        ) {
          desc = {
            enumerable: true,
            get: function () {
              return m[k];
            },
          };
        }
        Object.defineProperty(o, k2, desc);
      }
    : function (o, m, k, k2) {
        if (k2 === undefined) k2 = k;
        o[k2] = m[k];
      });
var __setModuleDefault =
  (this && this.__setModuleDefault) ||
  (Object.create
    ? function (o, v) {
        Object.defineProperty(o, 'default', { enumerable: true, value: v });
      }
    : function (o, v) {
        o['default'] = v;
      });
var __importStar =
  (this && this.__importStar) ||
  function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null)
      for (var k in mod)
        if (k !== 'default' && Object.prototype.hasOwnProperty.call(mod, k))
          __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
  };
Object.defineProperty(exports, '__esModule', { value: true });
exports.p2mr = p2mr;
// Experimental BIP 360 0.12.1 (Draft).
// bitcoin/bips@8a959f1c18583398b56f5e727c26ce2d2619020e
const networks_js_1 = require('../networks.cjs');
const bscript = __importStar(require('../script.cjs'));
const types_js_1 = require('../types.cjs');
const bip341_js_1 = require('./bip341.cjs');
const lazy = __importStar(require('./lazy.cjs'));
const bech32_1 = require('bech32');
const address_js_1 = require('../address.cjs');
const tools = __importStar(require('uint8array-tools'));
const v = __importStar(require('valibot'));
const OPS = bscript.OPS;
const P2MR_WITNESS_VERSION = 0x02;
const ANNEX_PREFIX = 0x50;
const DEPTH_ZERO_WARNING =
  'WARNING: A depth-zero P2MR script tree is anyone-can-spend. ' +
  'BIP 360 skips script execution when the Merkle path is empty. ' +
  'End users MUST be warned carefully before sending to such an output. ' +
  'Use a tree with at least two leaves.';
/**
 * Creates a Pay-to-Merkle-Root (P2MR) payment object (BIP 360).
 *
 * P2MR is a SegWit version 2 output type that commits directly to the
 * Merkle root of a script tree without an internal public key.
 * It supports only script-path spending (no key-path spend).
 * This follows a pinned draft specification, not an activated output type.
 * Depth-zero trees are anyone-can-spend under that draft.
 *
 * @param a - The payment object containing the necessary data for P2MR.
 * @param opts - Optional payment options.
 * @returns The P2MR payment object.
 * @throws {TypeError} If the provided data is invalid or insufficient.
 */
function p2mr(a, opts) {
  if (a.pubkey !== undefined || a.internalPubkey !== undefined)
    throw new TypeError('P2MR does not support pubkey or internalPubkey');
  if (
    !a.address &&
    !a.output &&
    !a.hash &&
    !a.scriptTree &&
    !(a.witness && a.witness.length > 1)
  )
    throw new TypeError('Not enough data');
  opts = Object.assign({ validate: true }, opts || {});
  v.parse(
    v.partial(
      v.object({
        address: v.string(),
        input: (0, types_js_1.NBufferSchemaFactory)(0),
        network: v.object({}),
        output: (0, types_js_1.NBufferSchemaFactory)(34),
        hash: (0, types_js_1.NBufferSchemaFactory)(32),
        witness: v.array(types_js_1.BufferSchema),
        scriptTree: v.custom(
          types_js_1.isTaptree,
          'Taptree is not of type isTaptree',
        ),
        leafIndex: v.number(),
        redeem: v.partial(
          v.object({
            output: types_js_1.BufferSchema,
            redeemVersion: v.number(),
            witness: v.array(types_js_1.BufferSchema),
          }),
        ),
        redeemVersion: v.number(),
      }),
    ),
    a,
  );
  if (a.scriptTree && (0, types_js_1.isTapleaf)(a.scriptTree))
    console.warn(DEPTH_ZERO_WARNING);
  const _address = lazy.value(() => {
    return (0, address_js_1.fromBech32)(a.address);
  });
  const _witness = lazy.value(() => {
    if (!a.witness || !a.witness.length) return;
    const last = a.witness[a.witness.length - 1];
    if (a.witness.length === 2 && last.length > 0 && last[0] === ANNEX_PREFIX) {
      throw new TypeError(
        'Invalid P2MR witness: a two-element witness whose last element starts with 0x50',
      );
    }
    if (a.witness.length >= 3 && last.length > 0 && last[0] === ANNEX_PREFIX)
      return a.witness.slice(0, -1);
    return a.witness.slice();
  });
  const _hashTree = lazy.value(() => {
    if (a.scriptTree) return (0, bip341_js_1.toHashTree)(a.scriptTree);
    if (a.hash) return { hash: a.hash };
    return;
  });
  const network = a.network || networks_js_1.bitcoin;
  const o = { name: 'p2mr', network };
  lazy.prop(o, 'address', () => {
    if (!o.hash) return;
    const words = bech32_1.bech32m.toWords(o.hash);
    words.unshift(P2MR_WITNESS_VERSION);
    return bech32_1.bech32m.encode(network.bech32, words);
  });
  lazy.prop(o, 'hash', () => {
    const hashTree = _hashTree();
    if (hashTree) return hashTree.hash;
    if (a.output) return a.output.slice(2);
    if (a.address) return _address().data;
    const w = _witness();
    if (w && w.length > 1) {
      const controlBlock = w[w.length - 1];
      const leafVersion = controlBlock[0] & types_js_1.TAPLEAF_VERSION_MASK;
      const script = w[w.length - 2];
      const leafHash = (0, bip341_js_1.tapleafHash)({
        output: script,
        version: leafVersion,
      });
      return (0, bip341_js_1.rootHashFromP2MRPath)(controlBlock, leafHash);
    }
    return null;
  });
  lazy.prop(o, 'output', () => {
    if (!o.hash) return;
    return bscript.compile([OPS.OP_2, o.hash]);
  });
  lazy.prop(o, 'redeemVersion', () => {
    if (a.redeemVersion !== undefined && a.redeemVersion !== null)
      return a.redeemVersion;
    if (
      a.redeem &&
      a.redeem.redeemVersion !== undefined &&
      a.redeem.redeemVersion !== null
    )
      return a.redeem.redeemVersion;
    return bip341_js_1.LEAF_VERSION_TAPSCRIPT;
  });
  lazy.prop(o, 'redeem', () => {
    const witness = _witness();
    if (!witness || witness.length < 2) return;
    return {
      output: witness[witness.length - 2],
      witness: witness.slice(0, -2),
      redeemVersion:
        witness[witness.length - 1][0] & types_js_1.TAPLEAF_VERSION_MASK,
    };
  });
  lazy.prop(o, 'witness', () => {
    if (a.witness) return a.witness;
    if (!(a.scriptTree && a.redeem && a.redeem.output)) return;
    const version = assertLeafVersion(o.redeemVersion);
    const path = leafPath(a.scriptTree, a.redeem.output, version, a.leafIndex);
    if (!path) return;
    const controlBlock = tools.concat(
      [Uint8Array.from([version | 1])].concat(path),
    );
    return [a.redeem.output, controlBlock];
  });
  if (opts.validate) {
    const roots = [];
    if (a.address) {
      if (network && network.bech32 !== _address().prefix)
        throw new TypeError('Invalid prefix or Network mismatch');
      if (_address().version !== P2MR_WITNESS_VERSION)
        throw new TypeError('Invalid address version');
      if (_address().data.length !== 32)
        throw new TypeError('Invalid address data');
      roots.push(_address().data);
    }
    if (a.hash) roots.push(a.hash);
    if (a.output) {
      if (
        a.output.length !== 34 ||
        a.output[0] !== OPS.OP_2 ||
        a.output[1] !== 0x20
      )
        throw new TypeError('Output is invalid');
      roots.push(a.output.slice(2));
    }
    if (a.scriptTree)
      roots.push((0, bip341_js_1.toHashTree)(a.scriptTree).hash);
    if (
      a.redeemVersion !== undefined ||
      (a.redeem && a.redeem.redeemVersion !== undefined)
    )
      assertLeafVersion(o.redeemVersion);
    if (a.leafIndex !== undefined) {
      if (!Number.isInteger(a.leafIndex) || a.leafIndex < 0)
        throw new TypeError('Invalid leafIndex');
    }
    if (a.redeem && a.redeem.output && a.scriptTree) {
      const version = assertLeafVersion(o.redeemVersion);
      if (!leafPath(a.scriptTree, a.redeem.output, version, a.leafIndex))
        throw new TypeError(
          a.leafIndex !== undefined && a.leafIndex > 0
            ? 'leafIndex out of range'
            : 'Redeem script not in tree',
        );
    }
    const witness = _witness();
    if (a.redeem && o.redeem) {
      if (
        a.redeem.redeemVersion !== undefined &&
        a.redeem.redeemVersion !== null
      ) {
        if (a.redeem.redeemVersion !== o.redeem.redeemVersion)
          throw new TypeError('Redeem.redeemVersion and witness mismatch');
      }
      if (a.redeem.output) {
        if (bscript.decompile(a.redeem.output).length === 0)
          throw new TypeError('Redeem.output is invalid');
        if (
          o.redeem.output &&
          tools.compare(a.redeem.output, o.redeem.output) !== 0
        )
          throw new TypeError('Redeem.output and witness mismatch');
      }
      if (a.redeem.witness) {
        if (
          o.redeem.witness &&
          !(0, types_js_1.stacksEqual)(a.redeem.witness, o.redeem.witness)
        )
          throw new TypeError('Redeem.witness and witness mismatch');
      }
    }
    if (witness && witness.length) {
      if (witness.length < 2)
        throw new TypeError(
          'P2MR does not support key-path spending. Witness must have at least 2 elements.',
        );
      const controlBlock = witness[witness.length - 1];
      if (controlBlock.length < 1)
        throw new TypeError(
          `The control-block length is too small. Got ${controlBlock.length}, expected min 1.`,
        );
      if ((controlBlock.length - 1) % 32 !== 0)
        throw new TypeError(
          `The control-block length of ${controlBlock.length} is incorrect!`,
        );
      const m = (controlBlock.length - 1) / 32;
      if (m > 128)
        throw new TypeError(
          `The script path is too long. Got ${m}, expected max 128.`,
        );
      if ((controlBlock[0] & 1) !== 1)
        throw new TypeError('P2MR control block parity bit must be 1');
      const leafVersion = controlBlock[0] & types_js_1.TAPLEAF_VERSION_MASK;
      const script = witness[witness.length - 2];
      const leafHash = (0, bip341_js_1.tapleafHash)({
        output: script,
        version: leafVersion,
      });
      roots.push((0, bip341_js_1.rootHashFromP2MRPath)(controlBlock, leafHash));
    }
    for (let i = 1; i < roots.length; i++) {
      if (tools.compare(roots[0], roots[i]) !== 0)
        throw new TypeError('Hash mismatch');
    }
  }
  return Object.assign(o, a);
}
function assertLeafVersion(version) {
  if (!Number.isInteger(version) || version < 0 || version > 0xff)
    throw new TypeError('Invalid redeemVersion');
  if ((version & 1) !== 0) throw new TypeError('redeemVersion must be even');
  return version;
}
function leafPath(scriptTree, output, version, leafIndex) {
  if (!scriptTree) return;
  const index = leafIndex ?? 0;
  let seen = 0;
  for (const entry of (0, bip341_js_1.tapleafPaths)(scriptTree)) {
    const leafVersion =
      entry.leaf.version ?? bip341_js_1.LEAF_VERSION_TAPSCRIPT;
    if (leafVersion !== version) continue;
    if (tools.compare(entry.leaf.output, output) !== 0) continue;
    if (seen === index) return entry.path;
    seen++;
  }
  return;
}
