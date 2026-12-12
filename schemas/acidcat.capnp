@0xadbec7df8e09991e;

# Canonical Layer 1 Cap'n Proto protocol schema for AcidCat (spec/surfaces/capnp.md).

enum CallFailureKind {
  cancelled @0;
  unknownCapability @1;
  unavailable @2;
  invalidInput @3;
  unauthenticated @4;
  forbidden @5;
  rateLimited @6;
  internal @7;
}

struct CallFailure {
  kind @0 :CallFailureKind;
  message @1 :Text;
  hasRetryAfterSeconds @2 :Bool;
  retryAfterSeconds @3 :UInt64;
}

struct Outcome {
  union {
    value @0 :Data;
    failure @1 :Data;
    callFailure @2 :CallFailure;
  }
}

struct Availability {
  available @0 :Bool;
  reason @1 :Text;
}

struct CapabilityInfo {
  id @0 :Text;
  availability @1 :Availability;
  hasState @2 :Bool;
  hasReadOnly @3 :Bool;
  readOnly @4 :Bool;
  hasDestructive @5 :Bool;
  destructive @6 :Bool;
  hasIdempotent @7 :Bool;
  idempotent @8 :Bool;
}

struct EventInfo {
  id @0 :Text;
}

struct Occurrence {
  eventId @0 :Text;
  name @1 :Text;
  timestamp @2 :Text;
  data @3 :Data;
  cursor @4 :Text;
  truncated @5 :Bool;
}

struct SubscriptionEnd {
  union {
    complete @0 :Void;
    callFailure @1 :CallFailure;
  }
}

interface EventSink {
  occurrence @0 (occurrence :Occurrence) -> stream;
  end @1 (result :SubscriptionEnd) -> ();
}

interface SubscriptionHandle {
  cancel @0 () -> ();
}

struct SubscribeResult {
  union {
    handle @0 :SubscriptionHandle;
    callFailure @1 :CallFailure;
  }
}

interface ActiveCall {
  wait @0 () -> (outcome :Outcome, negative :Bool);
  cancel @1 () -> ();
}

struct StateResult {
  union {
    value @0 :Data;
    callFailure @1 :CallFailure;
  }
}

struct StateUpdate {
  id @0 :Text;
  value @1 :Data;
}

struct CapabilityUpdate {
  union {
    availability @0 :List(CapabilityInfo);
    state @1 :StateUpdate;
  }
}

interface CapabilityWatchSink {
  update @0 (update :CapabilityUpdate) -> stream;
  end @1 (result :SubscriptionEnd) -> ();
}

struct AttachmentMeta {
  handle @0 :Text;
  name @1 :Text;
  mediaType @2 :Text;
  size @3 :UInt64;
  etag @4 :Text;
  sha256 @5 :Text;
}

struct AttachmentMetaResult {
  union {
    meta @0 :AttachmentMeta;
    callFailure @1 :CallFailure;
  }
}

interface AttachmentWriter {
  write @0 (chunk :Data) -> stream;
  finish @1 () -> (result :AttachmentMetaResult);
  abort @2 () -> ();
}

struct AttachmentWriteResult {
  union {
    writer @0 :AttachmentWriter;
    callFailure @1 :CallFailure;
  }
}

interface Attachment {
  meta @0 () -> (meta :AttachmentMeta);
  read @1 (maxBytes :UInt32) -> (chunk :Data, done :Bool);
}

struct AttachmentOpenResult {
  union {
    attachment @0 :Attachment;
    callFailure @1 :CallFailure;
  }
}

struct Header {
  name @0 :Text;
  value @1 :Text;
}

struct AuthRefusal {
  status @0 :UInt16;
  message @1 :Text;
}

struct JsonValue {
  union {
    isNull @0 :Void;
    boolean @1 :Bool;
    number @2 :Float64;
    text @3 :Text;
    array @4 :List(JsonValue);
    object @5 :List(JsonEntry);
  }
}

struct JsonEntry {
  key @0 :Text;
  value @1 :JsonValue;
}

interface Gate {
  authenticate @0 (bearerToken :Text, metadata :List(Header)) -> (
    session :Session,
    refused :Bool,
    refusal :AuthRefusal,
    cancellableInvokes :List(Text)
  );
}

interface Session {
  listCapabilities @0 () -> (capabilities :List(CapabilityInfo));
  listEvents @1 () -> (events :List(EventInfo));
  startCall @2 (id :Text, input :Data) -> (call :ActiveCall);
  subscribe @3 (
    id :Text,
    input :Data,
    cursor :Text,
    hasMaxAgeMs :Bool,
    maxAgeMs :Int64,
    sink :EventSink
  ) -> (result :SubscribeResult);
  getState @4 (id :Text) -> (result :StateResult);
  watchCapabilities @5 (sink :CapabilityWatchSink) -> (result :SubscribeResult);
  registerAttachment @6 (
    name :Text,
    mediaType :Text,
    sha256 :Text
  ) -> (result :AttachmentWriteResult);
  openAttachment @7 (handle :Text) -> (result :AttachmentOpenResult);
  releaseAttachment @8 (handle :Text) -> ();
  close @9 () -> ();
}
