use super::{Codec, Field, Layout, RawReader, invalid};
use capnp::private::layout::{
    PointerBuilder, PointerReader, PrimitiveElement, StructBuilder, StructReader, StructSize,
};
use capnp::traits::{
    FromPointerBuilder, FromPointerReader, HasStructSize, IntoInternalStructReader, OwnedStruct,
    SetterInput,
};
use capnp::{Result, any_pointer_list, struct_list};
use serde_json::{Map, Value, json};

struct Element;
struct Item<'a>(StructReader<'a>);
struct Slot<'a>(StructBuilder<'a>);
impl capnp::introspect::Introspect for Element {
    fn introspect() -> capnp::introspect::Type {
        capnp::introspect::TypeVariant::AnyPointer.into()
    }
}
impl OwnedStruct for Element {
    type Reader<'a> = Item<'a>;
    type Builder<'a> = Slot<'a>;
}
impl<'a> From<StructReader<'a>> for Item<'a> {
    fn from(r: StructReader<'a>) -> Self {
        Self(r)
    }
}
impl<'a> From<StructBuilder<'a>> for Slot<'a> {
    fn from(b: StructBuilder<'a>) -> Self {
        Self(b)
    }
}
impl HasStructSize for Slot<'_> {
    // capnp's struct_list preserves the larger stride allocated from the generated layout.
    const STRUCT_SIZE: StructSize = StructSize {
        data: 0,
        pointers: 0,
    };
}
impl<'a> IntoInternalStructReader<'a> for Item<'a> {
    fn into_internal_struct_reader(self) -> StructReader<'a> {
        self.0
    }
}
impl SetterInput<Element> for Item<'_> {
    fn set_pointer_builder(mut b: PointerBuilder<'_>, r: Self, canonicalize: bool) -> Result<()> {
        b.set_struct(&r.0, canonicalize)
    }
}

fn list_of(ty: &str) -> Option<&str> {
    ty.strip_prefix("List(")?.strip_suffix(')')
}
fn integer(v: &Value) -> Result<i64> {
    if let Some(n) = v.as_i64() {
        return Ok(n);
    }
    let n = v.as_f64().ok_or_else(invalid)?;
    if n.fract() != 0.0 || n.abs() > 9_007_199_254_740_991.0 {
        return Err(invalid());
    }
    Ok(n as i64)
}
fn number(n: f64) -> Result<Value> {
    serde_json::Number::from_f64(n)
        .map(Value::Number)
        .ok_or_else(invalid)
}
fn tag<'a>(mode: &str, val: &'a Value) -> Option<&'a str> {
    match mode {
        "json" => Some(match val {
            Value::Null => "isNull",
            Value::Bool(_) => "boolean",
            Value::Number(_) => "number",
            Value::String(_) => "text",
            Value::Array(_) => "array",
            Value::Object(_) => "object",
        }),
        "optional" => Some(if val.is_null() { "none" } else { "some" }),
        "failure" => val["_tag"].as_str(),
        "filter" => val["field"].as_str(),
        _ => None,
    }
}

impl Codec {
    pub(super) fn layout(&self, name: &str) -> Result<&Layout> {
        self.types.get(name).ok_or_else(invalid)
    }
    pub(super) fn check_layouts(&self) -> Result<()> {
        for l in self.types.values() {
            let bits = usize::from(l.words) * 64;
            if l.tag.is_some_and(|t| t >= bits / 16) {
                return Err(invalid());
            }
            for f in &l.fields {
                let count = match f.ty.as_str() {
                    "Void" => continue,
                    "Bool" => bits,
                    "Int64" | "Float64" => bits / 64,
                    ty if self.enums.contains_key(ty) => bits / 16,
                    _ => usize::from(l.pointers),
                };
                if f.offset >= count || f.presence.is_some_and(|p| p >= bits) {
                    return Err(invalid());
                }
            }
        }
        Ok(())
    }
    fn enum_value(&self, ty: &str, i: u16) -> Result<Value> {
        self.enums[ty]
            .get(usize::from(i))
            .cloned()
            .map(Value::String)
            .ok_or_else(invalid)
    }
    fn enum_index(&self, ty: &str, v: &Value) -> Result<u16> {
        self.enums[ty]
            .iter()
            .position(|s| s == v)
            .and_then(|i| u16::try_from(i).ok())
            .ok_or_else(invalid)
    }
    pub(super) fn read_field(&self, f: &Field, s: StructReader<'_>) -> Result<Value> {
        let i = f.offset;
        match f.ty.as_str() {
            "Void" => Ok(Value::Null),
            "Bool" => Ok(s.get_bool_field(i).into()),
            "Int64" => Ok(s.get_data_field::<i64>(i).into()),
            "Float64" => number(s.get_data_field(i)),
            ty if self.enums.contains_key(ty) => self.enum_value(ty, s.get_data_field(i)),
            ty => self.read_pointer(ty, s.get_pointer_field(i)),
        }
    }
    pub(super) fn write_field(
        &self,
        f: &Field,
        s: &mut StructBuilder<'_>,
        v: &Value,
    ) -> Result<()> {
        let i = f.offset;
        match f.ty.as_str() {
            "Void" if v.is_null() => {}
            "Void" => return Err(invalid()),
            "Bool" => s.set_bool_field(i, v.as_bool().ok_or_else(invalid)?),
            "Int64" => s.set_data_field(i, integer(v)?),
            "Float64" => s.set_data_field(i, v.as_f64().ok_or_else(invalid)?),
            ty if self.enums.contains_key(ty) => s.set_data_field(i, self.enum_index(ty, v)?),
            ty => self.write_pointer(ty, s.reborrow().get_pointer_field(i), v)?,
        }
        Ok(())
    }
    pub(super) fn read_struct(&self, l: &Layout, src: StructReader<'_>) -> Result<Value> {
        let mode = l.mode.as_deref().unwrap_or_default();
        if l.tag.is_some() {
            let f = l.selected(src)?;
            let mut value = self.read_field(f, src)?;
            if mode == "failure" || mode == "filter" {
                let tag = if mode == "failure" { "_tag" } else { "field" };
                value
                    .as_object_mut()
                    .ok_or_else(invalid)?
                    .insert(tag.into(), f.key.clone().into());
            }
            return Ok(value);
        }
        if mode == "wrapper" {
            return self.read_field(l.fields.first().ok_or_else(invalid)?, src);
        }
        let mut obj = Map::new();
        for f in &l.fields {
            if f.optional || f.nullable {
                let present = match f.presence {
                    Some(bit) => src.get_bool_field(bit),
                    None => !src.get_pointer_field(f.offset).is_null(),
                };
                if !present {
                    if f.nullable && !f.optional {
                        obj.insert(f.key.clone(), Value::Null);
                    }
                    continue;
                }
            }
            let value = self.read_field(f, src)?;
            if mode == "map" {
                return if value.is_object() {
                    Ok(value)
                } else {
                    entries(value)
                };
            }
            if f.extra {
                let Value::Object(extra) = entries(value)? else {
                    return Err(invalid());
                };
                for (k, v) in extra {
                    if l.fields.iter().any(|field| !field.extra && field.key == k) {
                        return Err(invalid());
                    }
                    obj.insert(k, v);
                }
            } else {
                obj.insert(f.key.clone(), value);
            }
        }
        Ok(Value::Object(obj))
    }
    pub(super) fn write_struct(
        &self,
        l: &Layout,
        mut dst: StructBuilder<'_>,
        val: &Value,
    ) -> Result<()> {
        let mode = l.mode.as_deref().unwrap_or_default();
        if let Some(offset) = l.tag {
            for f in &l.fields {
                if let Some(key) = tag(mode, val) {
                    if key != f.key {
                        continue;
                    }
                } else if mode != "union" {
                    return Err(invalid());
                }
                dst.set_data_field(offset, f.arm.ok_or_else(invalid)?);
                if mode == "failure" || mode == "filter" {
                    let key = if mode == "failure" { "_tag" } else { "field" };
                    if !self
                        .types
                        .get(&f.ty)
                        .is_some_and(|l| l.fields.iter().any(|field| field.key == key))
                    {
                        let mut payload = val.as_object().ok_or_else(invalid)?.clone();
                        payload.remove(key);
                        return self.write_field(f, &mut dst, &Value::Object(payload));
                    }
                }
                let result = self.write_field(f, &mut dst, val);
                if result.is_ok() || mode != "union" {
                    return result;
                }
            }
            return Err(invalid());
        }
        if mode == "wrapper" {
            return self.write_field(l.fields.first().ok_or_else(invalid)?, &mut dst, val);
        }
        let obj = val.as_object().ok_or_else(invalid)?;
        if mode == "map" {
            return self.write_field(
                l.fields.first().ok_or_else(invalid)?,
                &mut dst,
                &pairs(val)?,
            );
        }
        let known = |key: &str| l.fields.iter().any(|f| !f.extra && f.key == key);
        if let Some(extra) = l.fields.iter().find(|f| f.extra) {
            let rest = Value::Object(
                obj.iter()
                    .filter(|(k, _)| !known(k))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect(),
            );
            self.write_field(extra, &mut dst, &pairs(&rest)?)?;
        } else if obj.keys().any(|k| !known(k)) {
            return Err(invalid());
        }
        for f in l.fields.iter().filter(|f| !f.extra) {
            let value = obj.get(&f.key);
            if value.is_none() && f.optional || value.is_some_and(Value::is_null) && f.nullable {
                continue;
            }
            if let Some(bit) = f.presence {
                dst.set_bool_field(bit, true)
            }
            self.write_field(f, &mut dst, value.ok_or_else(invalid)?)?;
        }
        Ok(())
    }
    pub(super) fn read_struct_list(
        &self,
        ty: &str,
        p: PointerReader<'_>,
        lengths: impl std::ops::RangeBounds<usize>,
    ) -> Result<Vec<Value>> {
        let list = struct_list::Reader::<Element>::get_from_pointer(&p, None)?;
        if !lengths.contains(&(list.len() as usize)) {
            return Err(invalid());
        }
        let layout = self.layout(ty)?;
        list.iter()
            .map(|item| self.read_struct(layout, item.0))
            .collect()
    }
    pub(super) fn read_pointer(&self, ty: &str, p: PointerReader<'_>) -> Result<Value> {
        if ty == "Text" {
            return Ok(p.get_text(None)?.to_str()?.into());
        }
        let Some(inner) = list_of(ty) else {
            if p.is_null() {
                return Err(invalid());
            }
            return self.read_struct(self.layout(ty)?, p.get_struct(None)?);
        };
        macro_rules! values {
            ($kind:ty,$convert:expr) => {{
                let list = p.get_list(<$kind>::element_size(), None)?;
                (0..list.len())
                    .map(|i| ($convert)(<$kind>::get(&list, i)))
                    .collect::<Result<Vec<Value>>>()?
            }};
        }
        let items = match inner {
            "Bool" => values!(bool, |x: bool| Ok(x.into())),
            "Float64" => values!(f64, number),
            "Int64" => values!(i64, |x: i64| Ok(x.into())),
            _ if self.enums.contains_key(inner) => values!(u16, |i| self.enum_value(inner, i)),
            _ if self.types.contains_key(inner) => self.read_struct_list(inner, p, ..)?,
            _ => {
                let list = any_pointer_list::Reader::get_from_pointer(&p, None)?;
                (0..list.len())
                    .map(|i| self.read_pointer(inner, list.get(i).get_as::<RawReader>()?.0))
                    .collect::<Result<Vec<_>>>()?
            }
        };
        if inner == "AcidCatJsonEntry" {
            entries(Value::Array(items))
        } else {
            Ok(Value::Array(items))
        }
    }
    pub(super) fn write_pointer(
        &self,
        ty: &str,
        mut p: PointerBuilder<'_>,
        v: &Value,
    ) -> Result<()> {
        if ty == "Text" {
            p.set_text(v.as_str().ok_or_else(invalid)?.into());
            return Ok(());
        }
        let Some(inner) = list_of(ty) else {
            let l = self.layout(ty)?;
            return self.write_struct(l, p.init_struct(l.size()), v);
        };
        let map;
        let v = if inner == "AcidCatJsonEntry" {
            map = pairs(v)?;
            &map
        } else {
            v
        };
        let items = v.as_array().ok_or_else(invalid)?;
        let count = u32::try_from(items.len()).map_err(|_| invalid())?;
        macro_rules! put {
            ($kind:ty,$convert:expr) => {{
                let list = p.init_list(<$kind>::element_size(), count);
                for (i, item) in items.iter().enumerate() {
                    <$kind>::set(&list, i as u32, ($convert)(item)?);
                }
            }};
        }
        match inner {
            "Bool" => put!(bool, |v: &Value| v.as_bool().ok_or_else(invalid)),
            "Float64" => put!(f64, |v: &Value| v.as_f64().ok_or_else(invalid)),
            "Int64" => put!(i64, integer),
            _ if self.enums.contains_key(inner) => put!(u16, |v| self.enum_index(inner, v)),
            _ if self.types.contains_key(inner) => {
                let l = self.layout(inner)?;
                p.reborrow().init_struct_list(count, l.size());
                let mut list = struct_list::Builder::<Element>::get_from_pointer(p, None)?;
                for (i, item) in items.iter().enumerate() {
                    self.write_struct(l, list.reborrow().get(i as u32).0, item)?;
                }
            }
            _ => {
                let mut list = p.init_list(capnp::private::layout::Pointer, count);
                for (i, item) in items.iter().enumerate() {
                    self.write_pointer(inner, list.reborrow().get_pointer_element(i as u32), item)?;
                }
            }
        }
        Ok(())
    }
}
fn entries(value: Value) -> Result<Value> {
    let Value::Array(items) = value else {
        return Err(invalid());
    };
    let mut map = Map::new();
    for mut item in items {
        let key = item["key"].as_str().ok_or_else(invalid)?.to_owned();
        if map.insert(key, item["value"].take()).is_some() {
            return Err(invalid());
        }
    }
    Ok(Value::Object(map))
}
fn pairs(value: &Value) -> Result<Value> {
    Ok(Value::Array(
        value
            .as_object()
            .ok_or_else(invalid)?
            .iter()
            .map(|(k, v)| json!({"key":k,"value":v}))
            .collect(),
    ))
}
