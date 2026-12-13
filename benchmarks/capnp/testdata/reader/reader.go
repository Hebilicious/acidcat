package capnp

import "errors"

func (p Struct) ReadTextBytes(i uint16) ([]byte, error) {
	if p.seg == nil || i >= p.size.PointerCount {
		return nil, nil
	}
	addr := p.pointerAddress(i)
	val := p.seg.readRawPointer(addr)
	if p.depthLimit > 0 && val.pointerType() == listPointer && val.listType() == byte1List {
		n := Size(val.numListElements())
		if base, ok := addr.addSize(wordSize); ok {
			if start, ok := val.offset().resolve(base); ok && p.seg.regionInBounds(start, n) {
				if !p.seg.Message().canRead(n) {
					return nil, errors.New("read pointer: read traversal limit reached")
				}
				buf := p.seg.slice(start, n)
				if n == 0 || buf[n-1] != 0 {
					return nil, nil
				}
				return buf[: n-1 : n], nil
			}
		}
	}
	ptr, err := p.Ptr(i)
	return ptr.TextBytes(), err
}

func (p Struct) ReadStruct(i uint16) (Struct, error) {
	if p.seg == nil || i >= p.size.PointerCount {
		return Struct{}, nil
	}
	addr := p.pointerAddress(i)
	val := p.seg.readRawPointer(addr)
	if p.depthLimit > 0 && val != 0 && val.pointerType() == structPointer {
		if base, ok := addr.addSize(wordSize); ok {
			if child, err := p.seg.readStructPtr(base, val); err == nil {
				if !p.seg.Message().canRead(child.readSize()) {
					return Struct{}, errors.New("read pointer: read traversal limit reached")
				}
				child.depthLimit = p.depthLimit - 1
				return child, nil
			}
		}
	}
	ptr, err := p.Ptr(i)
	return ptr.Struct(), err
}
