import type { JsonObject } from "@acid-cat/spec-ts";
import { Ajv2020 } from "ajv/dist/2020.js";
import { Schema, SchemaTransformation } from "effect";

import { withJsonSchema } from "./App.ts";

const validator = new Ajv2020({ strict: false, validateFormats: false, addUsedSchema: false });

/** Check the original JSON value, including constraints that Effect cannot represent. */
export function checked<A>(schema: Schema.Codec<A>, json: JsonObject) {
  const validate = validator.compile(json);
  const isType = Schema.is(schema);
  return withJsonSchema(Schema.declare(
    (value): value is A => isType(value) && validate(value) === true,
    { toCodecJson: () => Schema.link<A>()(schema, SchemaTransformation.passthrough()) },
  ), json);
}
