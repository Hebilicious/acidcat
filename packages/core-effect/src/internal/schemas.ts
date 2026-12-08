import { Schema } from "effect";

export const AnyObject = Schema.Record(Schema.String, Schema.Unknown);

// Schema.Struct({}) accepts an object with any members, so an event with no payload schema uses this.
export const NoMembers = Schema.Record(Schema.String, Schema.Never);
