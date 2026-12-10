import assert from "node:assert/strict";
import { test } from "node:test";
import { Message, ObjectSize, utils } from "capnp-es";
import {
  Exception_Type,
  Message as RpcMessage,
  Message_Which,
  Return_Which,
} from "capnp-es/capnp/rpc";

import { decodeCapnpMessage, encodeCapnpFrame, memoryCapnpTransportPair, packCapnpFrame, PackedStreamFrameDecoder, StreamFrameDecoder, unpackCapnpFrame } from "../src/framing.ts";
import {
  initStructAtPtr,
  readRootStruct,
  RpcConnection,
  writeInterfaceField,
} from "../src/rpc.ts";
import type { RpcCapability } from "../src/rpc.ts";

test("StreamFrameDecoder rejects frames exceeding maxMessageBytes before allocating full payload", () => {
  const decoder = new StreamFrameDecoder(64);
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0, true);
  view.setUint32(4, 100, true);
  assert.throws(() => decoder.push(header), /exceeds 64 bytes/u);
});

test("PackedStreamFrameDecoder round-trips byte-by-byte chunks and rejects oversized packed frames before allocation", () => {
  const msg = new Message();
  const root = initStructAtPtr(msg.initRoot(RpcMessage), new ObjectSize(64, 1));
  utils.setText(0, "packed-stream-roundtrip-payload", root);
  const unpacked = encodeCapnpFrame(msg);
  const packed = packCapnpFrame(unpacked);
  assert.ok(packed.byteLength < unpacked.byteLength, "packed frame should shrink zero-heavy message");
  assert.deepEqual(unpackCapnpFrame(packed), unpacked);

  const decoder = new PackedStreamFrameDecoder();
  const combined = new Uint8Array(packed.byteLength * 2);
  combined.set(packed, 0);
  combined.set(packed, packed.byteLength);
  const decoded: Uint8Array[] = [];
  for (let i = 0; i < combined.byteLength; i++) {
    decoded.push(...decoder.push(combined.subarray(i, i + 1)));
  }
  assert.equal(decoded.length, 2);
  assert.deepEqual(decoded[0], unpacked);
  assert.deepEqual(decoded[1], unpacked);

  const bomb = new Uint8Array([0x10, 100, 0x00, 200]);
  const bounded = new PackedStreamFrameDecoder(64);
  assert.throws(() => bounded.push(bomb), /exceeds 64 bytes/u);
});

test("RpcConnection supports 1-RTT promise pipelining and releases exported capabilities cleanly", async () => {
  const IFACE_FACTORY = 0x1111222233334444n;
  const IFACE_WORKER = 0x5555666677778888n;
  let workerReleased = false;
  let releaseResolve: (() => void) | undefined;
  const releasedPromise = new Promise<void>((resolve) => {
    releaseResolve = resolve;
  });

  const workerCap: RpcCapability = {
    call: (ifaceId, methodId, params) => {
      assert.equal(ifaceId, IFACE_WORKER);
      assert.equal(methodId, 0);
      const text = utils.getText(0, readRootStruct(params));
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          utils.setText(0, `echo:${text}`, out);
        },
      };
    },
    onRelease: () => {
      workerReleased = true;
      releaseResolve?.();
    },
  };

  const factoryCap: RpcCapability = {
    call: (ifaceId, methodId) => {
      assert.equal(ifaceId, IFACE_FACTORY);
      assert.equal(methodId, 0);
      return {
        build: (root, exportCap) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          writeInterfaceField(out, 0, exportCap(workerCap));
        },
      };
    },
  };

  const [clientTransport, serverTransport] = memoryCapnpTransportPair();
  const server = new RpcConnection(serverTransport, { bootstrap: factoryCap });
  const client = new RpcConnection(clientTransport);

  try {
    const boot = client.bootstrap();
    const factoryCall = boot.call(IFACE_FACTORY, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });
    const pipelinedWorker = factoryCall.pipeline(0);
    const echoCall = pipelinedWorker.call(IFACE_WORKER, 0, (root) => {
      const p = initStructAtPtr(root, new ObjectSize(0, 1));
      utils.setText(0, "pipelined", p);
    });

    const echoRes = await echoCall.promise;
    assert.equal(utils.getText(0, readRootStruct(echoRes.content)), "echo:pipelined");
    const factoryRes = await factoryCall.promise;
    echoRes.release();
    pipelinedWorker.release();
    factoryRes.release();
    boot.release();

    await releasedPromise;
    assert.equal(workerReleased, true);
  } finally {
    client.close();
    server.close();
  }
});

test("RpcConnection resolves Resolve.cap senderPromise chains and releases every forwarded import", async () => {
  const IFACE_TARGET = 0x2222333344445555n;
  const [clientTransport, peerTransport] = memoryCapnpTransportPair();
  const releasedIds: number[] = [];
  let sawTargetCall = false;
  let resolveChainSent: (() => void) | undefined;
  const chainSent = new Promise<void>((resolve) => {
    resolveChainSent = resolve;
  });
  let resolveAllReleased: (() => void) | undefined;
  const allReleased = new Promise<void>((resolve) => {
    resolveAllReleased = resolve;
  });

  peerTransport.onFrame((frame) => {
    const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
    if (msg.which() === Message_Which.BOOTSTRAP) {
      const qid = msg.bootstrap.questionId;
      const retMsg = new Message();
      const ret = retMsg.initRoot(RpcMessage)._initReturn();
      ret.answerId = qid;
      const results = ret._initResults();
      results._initCapTable(1).at(0).senderPromise = 10;
      utils.setInterfacePointer(0, results.content);
      peerTransport.send(encodeCapnpFrame(retMsg));

      const res1 = new Message();
      const r1 = res1.initRoot(RpcMessage)._initResolve();
      r1.promiseId = 10;
      r1._initCap().senderPromise = 11;
      peerTransport.send(encodeCapnpFrame(res1));

      const res2 = new Message();
      const r2 = res2.initRoot(RpcMessage)._initResolve();
      r2.promiseId = 11;
      r2._initCap().senderHosted = 12;
      peerTransport.send(encodeCapnpFrame(res2));
      queueMicrotask(() => resolveChainSent?.());
      return;
    }
    if (msg.which() === Message_Which.CALL) {
      const call = msg.call;
      assert.equal(call.target.importedCap, 12);
      sawTargetCall = true;
      const retMsg = new Message();
      const ret = retMsg.initRoot(RpcMessage)._initReturn();
      ret.answerId = call.questionId;
      const out = initStructAtPtr(ret._initResults().content, new ObjectSize(0, 1));
      utils.setText(0, "resolved-chain", out);
      peerTransport.send(encodeCapnpFrame(retMsg));
      return;
    }
    if (msg.which() === Message_Which.RELEASE) {
      releasedIds.push(msg.release.id);
      if (releasedIds.length >= 3) resolveAllReleased?.();
    }
  });

  const client = new RpcConnection(clientTransport);
  try {
    const boot = client.bootstrap();
    await chainSent;
    const call = boot.call(IFACE_TARGET, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });
    const res = await call.promise;
    assert.equal(sawTargetCall, true);
    assert.equal(utils.getText(0, readRootStruct(res.content)), "resolved-chain");
    res.release();
    boot.release();
    await allReleased;
    assert.deepEqual([...releasedIds].sort((a, b) => a - b), [10, 11, 12]);
  } finally {
    client.close();
    peerTransport.close();
  }
});

test("RpcConnection resolves Resolve.cap receiverAnswer to local capability", async () => {
  const IFACE_FACTORY = 0x3333444455556666n;
  const IFACE_LOCAL = 0x4444555566667777n;
  let localCalls = 0;

  const localWorker: RpcCapability = {
    call: (ifaceId, methodId) => {
      assert.equal(ifaceId, IFACE_LOCAL);
      assert.equal(methodId, 0);
      localCalls += 1;
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          utils.setText(0, "from-receiver-answer", out);
        },
      };
    },
  };

  const localFactory: RpcCapability = {
    call: (ifaceId) => {
      assert.equal(ifaceId, IFACE_FACTORY);
      return {
        build: (root, exportCap) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          writeInterfaceField(out, 0, exportCap(localWorker));
        },
      };
    },
  };

  const [clientTransport, peerTransport] = memoryCapnpTransportPair();
  let peerBootstrapQid = 0;
  let sawLocalFactoryReturn = false;
  let resolveAnswerSent: (() => void) | undefined;
  const answerSent = new Promise<void>((resolve) => {
    resolveAnswerSent = resolve;
  });

  peerTransport.onFrame((frame) => {
    const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
    if (msg.which() === Message_Which.BOOTSTRAP) {
      peerBootstrapQid = msg.bootstrap.questionId;
      const bootReq = new Message();
      bootReq.initRoot(RpcMessage)._initBootstrap().questionId = 100;
      peerTransport.send(encodeCapnpFrame(bootReq));

      const facReq = new Message();
      const call = facReq.initRoot(RpcMessage)._initCall();
      call.questionId = 101;
      call.interfaceId = IFACE_FACTORY;
      call.methodId = 0;
      call._initTarget()._initPromisedAnswer().questionId = 100;
      call._initSendResultsTo().caller = true;
      initStructAtPtr(call._initParams().content, new ObjectSize(0, 0));
      peerTransport.send(encodeCapnpFrame(facReq));
      return;
    }
    if (msg.which() === Message_Which.RETURN && msg.return.answerId === 101 && !sawLocalFactoryReturn) {
      sawLocalFactoryReturn = true;
      const retMsg = new Message();
      const ret = retMsg.initRoot(RpcMessage)._initReturn();
      ret.answerId = peerBootstrapQid;
      const results = ret._initResults();
      results._initCapTable(1).at(0).senderPromise = 20;
      utils.setInterfacePointer(0, results.content);
      peerTransport.send(encodeCapnpFrame(retMsg));

      const resMsg = new Message();
      const res = resMsg.initRoot(RpcMessage)._initResolve();
      res.promiseId = 20;
      const ra = res._initCap()._initReceiverAnswer();
      ra.questionId = 101;
      ra._initTransform(1).at(0).getPointerField = 0;
      peerTransport.send(encodeCapnpFrame(resMsg));
      queueMicrotask(() => resolveAnswerSent?.());
    }
  });

  const client = new RpcConnection(clientTransport, { bootstrap: localFactory });
  try {
    const boot = client.bootstrap();
    await answerSent;
    const call = boot.call(IFACE_LOCAL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });
    const res = await call.promise;
    assert.equal(localCalls, 1);
    assert.equal(utils.getText(0, readRootStruct(res.content)), "from-receiver-answer");
    res.release();
    boot.release();
  } finally {
    client.close();
    peerTransport.close();
  }
});

test("RpcConnection rejects unsupported PromisedAnswer.Op transform discriminants with UNIMPLEMENTED", async () => {
  const [peerTransport, serverTransport] = memoryCapnpTransportPair();
  const server = new RpcConnection(serverTransport, {
    bootstrap: {
      call: () => ({ build: (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); } }),
    },
  });

  const returnPromise = new Promise<{ readonly which: Return_Which; readonly type?: Exception_Type; readonly reason?: string }>((resolve) => {
    peerTransport.onFrame((frame) => {
      const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
      if (msg.which() === Message_Which.RETURN && msg.return.answerId === 2) {
        const ret = msg.return;
        if (ret.which() === Return_Which.EXCEPTION) {
          resolve({ which: ret.which(), type: ret.exception.type, reason: ret.exception.reason });
        } else {
          resolve({ which: ret.which() });
        }
      }
    });
  });

  try {
    const bootReq = new Message();
    bootReq.initRoot(RpcMessage)._initBootstrap().questionId = 1;
    peerTransport.send(encodeCapnpFrame(bootReq));

    const badCall = new Message();
    const call = badCall.initRoot(RpcMessage)._initCall();
    call.questionId = 2;
    call.interfaceId = 0x9999n;
    call.methodId = 0;
    const pa = call._initTarget()._initPromisedAnswer();
    pa.questionId = 1;
    const ops = pa._initTransform(1);
    // Write an unknown union discriminant (7) into PromisedAnswer.Op.
    utils.setUint16(0, 7, ops.at(0));
    call._initSendResultsTo().caller = true;
    initStructAtPtr(call._initParams().content, new ObjectSize(0, 0));
    peerTransport.send(encodeCapnpFrame(badCall));

    const result = await returnPromise;
    assert.equal(result.which, Return_Which.EXCEPTION);
    assert.equal(result.type, Exception_Type.UNIMPLEMENTED);
    assert.match(result.reason ?? "", /Unsupported PromisedAnswer\.Op/u);
  } finally {
    peerTransport.close();
    server.close();
  }
});
