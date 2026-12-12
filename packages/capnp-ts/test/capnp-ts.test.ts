import assert from "node:assert/strict";
import { test } from "node:test";
import { ObjectSize, utils } from "capnp-es";

import { memoryCapnpTransportPair, StreamFrameDecoder } from "../src/framing.ts";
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
