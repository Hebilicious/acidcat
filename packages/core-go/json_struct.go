package acidcat

import (
	"math"
	"reflect"
	"strings"
	"unicode/utf8"
)

type jsonShape struct {
	fields   []jsonField
	required int
}

type jsonField struct {
	name     string
	children *jsonShape
}

func jsonConverter[T any]() func(T) (any, error) {
	fields := jsonFields(reflect.TypeFor[T]())
	return func(v T) (any, error) {
		if fields != nil {
			if obj := jsonObject(reflect.ValueOf(v), fields); obj != nil {
				return obj, nil
			}
		}
		return toJSONValue(v)
	}
}

func jsonFields(t reflect.Type) *jsonShape {
	if t.Kind() != reflect.Struct || t.NumField() == 0 || reflect.PointerTo(t).NumMethod() != 0 {
		return nil
	}
	fields := make([]jsonField, t.NumField())
	required := len(fields)
	seen := make(map[string]bool, len(fields))
	for i := range fields {
		f := t.Field(i)
		name, opts, _ := strings.Cut(f.Tag.Get("json"), ",")
		if !f.IsExported() || f.Anonymous || !isTypeName(name) || seen[name] {
			return nil
		}
		seen[name] = true
		fields[i].name = name
		ft := f.Type
		if ft.Kind() == reflect.Pointer && opts == "omitempty" && ft.Elem().Kind() != reflect.Struct {
			required--
			ft = ft.Elem()
		} else if opts != "" {
			return nil
		}
		switch ft.Kind() {
		case reflect.Bool, reflect.String, reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64, reflect.Float64:
			if ft.PkgPath() != "" {
				return nil
			}
		case reflect.Struct:
			fields[i].children = jsonFields(ft)
			if fields[i].children == nil {
				return nil
			}
		default:
			return nil
		}
	}
	return &jsonShape{fields, required}
}

func jsonObject(v reflect.Value, shape *jsonShape) map[string]any {
	obj := make(map[string]any, shape.required)
	for i, f := range shape.fields {
		x := reflect.Indirect(v.Field(i))
		switch x.Kind() {
		case reflect.Invalid:
			continue
		case reflect.Struct:
			child := jsonObject(x, f.children)
			if child == nil {
				return nil
			}
			obj[f.name] = child
		case reflect.Bool:
			obj[f.name] = x.Bool()
		case reflect.String:
			if !utf8.ValidString(x.String()) {
				return nil
			}
			obj[f.name] = x.String()
		case reflect.Float64:
			if math.IsInf(x.Float(), 0) || math.IsNaN(x.Float()) {
				return nil
			}
			obj[f.name] = x.Float()
		default:
			obj[f.name] = float64(x.Int())
		}
	}
	return obj
}
