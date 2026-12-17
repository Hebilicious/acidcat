package capnpapi

import (
	"errors"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

const (
	dayMs    = 86_400_000
	eraDays  = 146_097
	epochDay = 719_468 + eraDays
)

func timestampMs(s string) (int64, bool) {
	if len(s) != 24 || s[4] != '-' || s[7] != '-' || s[10] != 'T' || s[13] != ':' || s[16] != ':' || s[19] != '.' || s[23] != 'Z' {
		return 0, false
	}
	pair := func(i int) int {
		if s[i]-'0' > 9 || s[i+1]-'0' > 9 {
			return 10000
		}
		return int(s[i]-'0')*10 + int(s[i+1]-'0')
	}
	y, m, d := pair(0)*100+pair(2), pair(5), pair(8)
	h, min, sec, ms := pair(11), pair(14), pair(17), pair(20)*10+int(s[22]-'0')
	if y > 9999 || m < 1 || m > 12 || d < 1 || h > 23 || min > 59 || sec > 59 || ms > 999 || s[22]-'0' > 9 {
		return 0, false
	}
	last := [...]int{0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31}[m]
	if m == 2 && y%4 == 0 && (y%100 != 0 || y%400 == 0) {
		last++
	}
	if d > last {
		return 0, false
	}
	if m <= 2 {
		y--
		m += 12
	}
	y += 400
	days := 365*y + y/4 - y/100 + y/400 + (153*(m-3)+2)/5 + d - 1 - epochDay
	return int64(days)*dayMs + int64(((h*60+min)*60+sec)*1000+ms), true
}

func (b *listText) timestamp(ms int64) (string, error) {
	if ms < facts.CapnpMinTimestampMs || ms > facts.CapnpMaxTimestampMs {
		return "", errors.New("timestampMs out of range")
	}
	shifted := ms + epochDay*int64(dayMs)
	days, clock := int(shifted/dayMs), int(shifted%dayMs)
	era, day := days/eraDays, days%eraDays
	year := (day - day/1460 + day/36524 - day/146096) / 365
	day -= 365*year + year/4 - year/100
	month := (5*day + 2) / 153
	day -= (153*month + 2) / 5
	year += (era - 1) * 400
	month += 3
	if month > 12 {
		year++
		month -= 12
	}
	var text [24]byte
	copy(text[:], "0000-00-00T00:00:00.000Z")
	pair := func(i, v int) { text[i], text[i+1] = '0'+byte(v/10), '0'+byte(v%10) }
	pair(0, year/100)
	pair(2, year%100)
	pair(5, month)
	pair(8, day+1)
	pair(11, clock/3600000)
	pair(14, clock/60000%60)
	pair(17, clock/1000%60)
	pair(20, clock/10%100)
	text[22] = '0' + byte(clock%10)
	return b.copy(text[:]), nil
}
