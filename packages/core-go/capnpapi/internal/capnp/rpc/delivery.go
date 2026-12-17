package rpc

import (
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp/flowcontrol"
)

func (ic *importClient) SendDelivery(s capnp.Send, lim flowcontrol.FlowLimiter, done func(error)) bool {
	c := ic.c
	if _, ok := lim.(interface{ DeliveryWindow() }); !ok {
		return false
	}
	out, err := c.transport.NewMessage()
	if err != nil {
		done(err)
		return true
	}
	release := true
	defer func() {
		if release {
			out.Release()
		}
	}()
	err = withLockedConn1(c, func(l *lockedConn) error {
		if !l.startTask() {
			return ExcClosed
		}
		defer l.tasks.Done()
		ent := l.lk.imports[ic.id]
		if ent == nil || ic.generation != ent.generation {
			return ExcClosed
		}
		return l.newImportCallMessage(out.Message(), ic.id, 0, s)
	})
	if err != nil {
		done(err)
		return true
	}
	size, err := out.Message().Message().TotalSize()
	if err != nil {
		done(err)
		return true
	}
	free, err := lim.StartMessage(c.bgctx, size)
	if err != nil {
		done(err)
		return true
	}
	call, err := out.Message().Call()
	if err != nil {
		free()
		done(err)
		return true
	}
	c.withLocked(func(l *lockedConn) {
		if !l.startTask() {
			err = ExcClosed
			return
		}
		defer l.tasks.Done()
		q := &question{c: c, id: l.lk.questionID.next(), delivery: func(e error) { free(); done(e) }}
		call.SetQuestionId(uint32(q.id))
		l.track(q)
		release = false
		l.lk.sendTx.Send(asyncSend{send: out.Send, release: out.Release, onSent: func(e error) {
			if e == nil {
				return
			}
			var pending bool
			c.withLocked(func(l *lockedConn) {
				if l.lk.questions[q.id] != q {
					return
				}
				l.lk.questions[q.id] = nil
				l.lk.questionID.remove(q.id)
				pending = true
			})
			if pending {
				q.delivery(e)
			}
		}})
	})
	if err != nil {
		free()
		done(err)
	}
	return true
}
