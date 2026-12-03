use std::borrow::Cow;

use schemars::{JsonSchema, Schema, SchemaGenerator, json_schema};
use serde::{Deserialize, Serialize};

/// The `op` of a filter of the filters convention (spec/extensions/filters.md). Its schema is the `op` of the canonical
/// filter schema: `{ "enum": ["=", "!="] }`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum FilterOp {
    /// `"="`: the item matches when its field has one of the values.
    #[serde(rename = "=")]
    OneOf,
    /// `"!="`: the item matches when its field has none of the values.
    #[serde(rename = "!=")]
    NoneOf,
}

impl FilterOp {
    /// Whether the filter keeps an item whose field has `value`.
    ///
    /// ```
    /// use acid_cat_core::FilterOp;
    /// assert!(FilterOp::OneOf.keeps(&[3, 5], &5));
    /// assert!(!FilterOp::NoneOf.keeps(&[3, 5], &5));
    /// ```
    pub fn keeps<T: PartialEq>(self, values: &[T], value: &T) -> bool {
        values.contains(value) == (self == FilterOp::OneOf)
    }
}

impl JsonSchema for FilterOp {
    fn schema_name() -> Cow<'static, str> {
        "FilterOp".into()
    }

    fn inline_schema() -> bool {
        true
    }

    fn json_schema(_: &mut SchemaGenerator) -> Schema {
        json_schema!({ "enum": ["=", "!="] })
    }
}
