import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ATTACHMENT_DEFAULT_MEDIA_TYPE,
  ATTACHMENT_DEFAULT_NAME,
  ATTACHMENT_FORMAT,
  attachmentContentDisposition,
  attachmentMediaTypeForPath,
  attachmentUri,
  cliUsage,
  isAttachmentArraySchema,
  isAttachmentHandle,
  isAttachmentSchema,
  isSha256Hex,
  isTextAttachmentMediaType,
  normalizeAttachmentMediaType,
  parseAttachmentUri,
  parseContentDispositionFilename,
  sanitizeAttachmentName,
} from "../src/index.ts";

test("isAttachmentSchema detects attachment strings and refs, ignoring enums", () => {
  const defs = {
    Frame: { type: "string", minLength: 1, maxLength: 128, format: ATTACHMENT_FORMAT },
    Kind: { type: "string", enum: ["a", "b"], format: ATTACHMENT_FORMAT },
  };
  assert.equal(isAttachmentSchema({ type: "string", format: ATTACHMENT_FORMAT }), true);
  assert.equal(isAttachmentSchema({ $ref: "#/$defs/Frame" }, defs), true);
  assert.equal(isAttachmentSchema({ $ref: "#/$defs/Kind" }, defs), false);
  assert.equal(isAttachmentSchema({ type: "string" }), false);
  assert.equal(isAttachmentArraySchema({ type: "array", items: { $ref: "#/$defs/Frame" } }, defs), true);
  assert.equal(isAttachmentArraySchema({ type: "array", items: { type: "string" } }, defs), false);
});

test("cliUsage formats attachment flags as <file> and repeated attachment arrays as <file>...", () => {
  const schema = {
    type: "object",
    required: ["frame"],
    properties: {
      frame: { type: "string", minLength: 1, maxLength: 128, format: ATTACHMENT_FORMAT },
      extras: { type: "array", items: { type: "string", minLength: 1, maxLength: 128, format: ATTACHMENT_FORMAT } },
      note: { type: "string" },
    },
  };
  assert.equal(cliUsage("obs", "frame.upload", schema), "obs frame upload --frame <file> [--extras <file>...] [--note <string>]");
});

test("attachment handle, URI, header, and media type helpers", () => {
  assert.equal(isAttachmentHandle("abc-123"), true);
  assert.equal(isAttachmentHandle(""), false);
  assert.equal(isAttachmentHandle("x".repeat(129)), false);

  assert.equal(attachmentUri("h1"), "attachment://h1");
  assert.equal(parseAttachmentUri("attachment://h1"), "h1");
  assert.equal(parseAttachmentUri("attachment://a/b"), undefined);
  assert.equal(parseAttachmentUri("skill://a/SKILL.md"), undefined);

  assert.equal(isSha256Hex("a".repeat(64)), true);
  assert.equal(isSha256Hex("g".repeat(64)), false);
  assert.equal(isSha256Hex("a".repeat(63)), false);

  assert.equal(normalizeAttachmentMediaType("Application/FITS; charset=binary"), "application/fits");
  assert.equal(normalizeAttachmentMediaType(null), ATTACHMENT_DEFAULT_MEDIA_TYPE);

  assert.equal(sanitizeAttachmentName('/tmp/dir/"bad\r\nfile".fits'), "badfile.fits");
  assert.equal(sanitizeAttachmentName(".."), ATTACHMENT_DEFAULT_NAME);
  assert.equal(parseContentDispositionFilename('attachment; filename="frame.fits"'), "frame.fits");
  assert.equal(attachmentContentDisposition("frame.fits"), 'attachment; filename="frame.fits"');

  assert.equal(isTextAttachmentMediaType("text/plain; charset=utf-8"), true);
  assert.equal(isTextAttachmentMediaType("application/json"), true);
  assert.equal(isTextAttachmentMediaType("application/fits"), false);

  assert.equal(attachmentMediaTypeForPath("/data/m31.fits"), "application/fits");
  assert.equal(attachmentMediaTypeForPath("photo.PNG"), "image/png");
  assert.equal(attachmentMediaTypeForPath("raw.unknown"), ATTACHMENT_DEFAULT_MEDIA_TYPE);
});
