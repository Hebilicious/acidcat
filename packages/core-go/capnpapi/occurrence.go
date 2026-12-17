package capnpapi

import (
	"errors"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
)

type occurrenceLayout struct {
	words, pointers                                                     uint16
	bytes                                                               int
	eventIDPtr, namePtr, timestampPtr, dataPtr, cursorPtr               int
	truncatedBit, timestampMsOff, hasTimestampMsBit, cursorIsEventIDBit int
}

func (l *occurrenceLayout) size() capnp.ObjectSize {
	return capnp.ObjectSize{DataSize: capnp.Size(l.words) * 8, PointerCount: l.pointers}
}

func (m *boundMethod) bindOccurrence(src layout) error {
	l := occurrenceLayout{words: src.Words, pointers: src.Pointers, bytes: 8 * (int(src.Words) + int(src.Pointers)),
		eventIDPtr: -1, namePtr: -1, timestampPtr: -1, dataPtr: -1, cursorPtr: -1,
		truncatedBit: -1, timestampMsOff: -1, hasTimestampMsBit: -1, cursorIsEventIDBit: -1}
	for _, f := range src.Fields {
		i := int(f.Offset)
		switch f.Name {
		case "eventId":
			l.eventIDPtr = i
		case "name":
			l.namePtr = i
		case "timestamp":
			l.timestampPtr = i
		case "cursor":
			l.cursorPtr = i
		case "data":
			l.dataPtr = i
			m.data = f
		case "truncated":
			l.truncatedBit = i
		case "timestampMs":
			if f.Presence == nil || f.Offset >= uint32(l.words) {
				return errors.New("invalid timestampMs field")
			}
			l.timestampMsOff = i * 8
			l.hasTimestampMsBit = int(*f.Presence)
		case "cursorIsEventId":
			l.cursorIsEventIDBit = i
		}
	}
	if m.data.Type == "" || min(l.eventIDPtr, l.timestampPtr, l.dataPtr, l.cursorPtr, l.truncatedBit) < 0 ||
		max(l.eventIDPtr, l.namePtr, l.timestampPtr, l.dataPtr, l.cursorPtr) >= int(l.pointers) ||
		max(l.truncatedBit, l.hasTimestampMsBit, l.cursorIsEventIDBit) >= int(l.words)*64 {
		return errors.New("invalid occurrence layout")
	}
	m.occLayout = l
	return nil
}

type occurrenceText struct {
	index int
	value string
}

type occurrenceMetadata struct {
	text              [4]occurrenceText
	ms                int64
	hasMS, cursorIsID bool
}

func (l *occurrenceLayout) metadata(o *acidcat.Occurrence) occurrenceMetadata {
	var meta occurrenceMetadata
	meta.text[0] = occurrenceText{l.eventIDPtr, o.EventID}
	if l.namePtr >= 0 {
		meta.text[1] = occurrenceText{l.namePtr, o.Name}
	}
	if l.timestampMsOff >= 0 {
		meta.ms, meta.hasMS = timestampMs(o.Timestamp)
	}
	if !meta.hasMS {
		meta.text[2] = occurrenceText{l.timestampPtr, o.Timestamp}
	}
	meta.cursorIsID = l.cursorIsEventIDBit >= 0 && o.Cursor != "" && o.Cursor == o.EventID
	if !meta.cursorIsID {
		meta.text[3] = occurrenceText{l.cursorPtr, o.Cursor}
	}
	return meta
}

func (l *occurrenceLayout) textSize(o *acidcat.Occurrence) int {
	total := 0
	for _, field := range l.metadata(o).text {
		if n := len(field.value); n > 0 {
			if n >= (1<<29)-1 {
				return -1
			}
			total += alignedTextSize(n)
		}
	}
	return total
}

func (m *boundMethod) readMetadata(item *acidcat.Occurrence, block *listText, read func(int) ([]byte, bool, error), hasMS bool, ms int64, cursorIsID bool) (bool, error) {
	l := &m.occLayout
	id, fb, err := read(l.eventIDPtr)
	if fb || err != nil {
		return fb, err
	}
	item.EventID = block.copy(id)
	item.Name = m.ID
	if hasMS {
		item.Timestamp, err = block.timestamp(ms)
		if err != nil {
			return false, err
		}
	} else {
		text, fb, err := read(l.timestampPtr)
		if fb || err != nil {
			return fb, err
		}
		if len(text) == 0 {
			return false, errors.New("empty occurrence timestamp")
		}
		item.Timestamp = block.copy(text)
	}
	if cursorIsID {
		if item.EventID == "" {
			return false, errors.New("missing eventId for cursor")
		}
		item.Cursor = item.EventID
	} else {
		cursor, fb, err := read(l.cursorPtr)
		if fb || err != nil {
			return fb, err
		}
		item.Cursor = block.copy(cursor)
	}
	return false, nil
}
